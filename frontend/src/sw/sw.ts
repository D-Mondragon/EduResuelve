// Service worker de EduResuelve (PWA).
//   - Guarda la app (HTML, JS, CSS, íconos) para que abra sin internet. Solo archivos de la app:
//     nunca datos de incidencias ni respuestas de la API.
//   - Las actualizaciones esperan a que el usuario pulse "Actualizar" (aviso en la app).
//   - Sube en segundo plano las evidencias guardadas sin conexión (Background Sync: Chrome/Edge en
//     Android y escritorio; en iPhone se suben al volver a abrir la app).
// Lo compila el plugin "eduresuelve-sw" de vite.config.ts, que antepone la versión y la lista de archivos.
import { processPending, SYNC_TAG, syncSessions } from '../lib/offlineQueue'
import { uploadWithFetch } from '../lib/evidenceUpload'

interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void
}
interface FetchEvent extends ExtendableEvent {
  request: Request
  respondWith(response: Promise<Response> | Response): void
}
interface SyncEvent extends ExtendableEvent {
  tag: string
}
interface WindowClient {
  postMessage(message: unknown): void
}
interface ServiceWorkerScope {
  __VERSION?: string
  __PRECACHE?: string[]
  location: Location
  skipWaiting(): Promise<void>
  clients: {
    claim(): Promise<void>
    matchAll(options?: { type?: string; includeUncontrolled?: boolean }): Promise<WindowClient[]>
  }
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void
  addEventListener(type: 'sync', listener: (event: SyncEvent) => void): void
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

const sw = self as unknown as ServiceWorkerScope
const VERSION = sw.__VERSION ?? 'dev'
const PRECACHE = sw.__PRECACHE ?? []
const CACHE_PREFIX = 'eduresuelve-app-'
const CACHE = `${CACHE_PREFIX}${VERSION}`
const NAVIGATION_TIMEOUT_MS = 5000

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))),
  )
})

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(CACHE_PREFIX) && name !== CACHE) await caches.delete(name)
      }
      await sw.clients.claim()
    })(),
  )
})

sw.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void sw.skipWaiting()
})

/** Páginas: primero la red (versión más reciente); sin conexión, la app guardada. */
async function navigation(request: Request): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS)
  try {
    return await fetch(request, { signal: controller.signal })
  } catch {
    const cached = await caches.match('/index.html', { cacheName: CACHE, ignoreVary: true })
    if (cached) return cached
    return new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  } finally {
    clearTimeout(timer)
  }
}

/** Archivos de la app (con huella en el nombre): primero lo guardado. */
async function appFile(request: Request): Promise<Response> {
  const cached = await caches.match(request, { cacheName: CACHE, ignoreVary: true }) // el script de módulo envía Origin; la copia guardada no
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok && new URL(request.url).pathname.startsWith('/assets/')) {
    const cache = await caches.open(CACHE)
    await cache.put(request, response.clone())
  }
  return response
}

sw.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  // Solo el propio sitio; la API de Supabase y el servicio de evidencias van siempre por la red
  if (url.origin !== sw.location.origin || url.pathname.startsWith('/api/')) return
  if (request.mode === 'navigate') {
    event.respondWith(navigation(request))
    return
  }
  if (url.pathname.startsWith('/assets/') || PRECACHE.includes(url.pathname)) {
    event.respondWith(appFile(request))
  }
})

/** Sube las evidencias pendientes de cada sesión guardada en este dispositivo. */
async function syncPending() {
  let offline = false
  let uploaded = 0
  for (const session of await syncSessions()) {
    const result = await processPending(session.userId, (data) => uploadWithFetch(session.config, session.token, data))
    offline ||= result.offline
    uploaded += result.uploaded
  }
  if (uploaded > 0) {
    for (const client of await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      client.postMessage({ type: 'evidencias-sincronizadas', uploaded })
    }
  }
  // Si sigue sin conexión, el navegador vuelve a intentar más tarde
  if (offline) throw new Error('Sin conexión')
}

sw.addEventListener('sync', (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(syncPending())
})

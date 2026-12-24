// Registro del service worker (PWA), aviso de nueva versión y subida en segundo plano.
import { getToken } from './api'
import { uploadConfig } from './evidenceStorage'
import { PENDING_EVENT, rememberSyncSession, SYNC_TAG } from './offlineQueue'

/** Se emite cuando hay una nueva versión lista para instalarse. */
export const UPDATE_EVENT = 'eduresuelve:nueva-version'
const UPDATE_CHECK_MS = 30 * 60 * 1000

let waiting: ServiceWorker | null = null

function announce(worker: ServiceWorker) {
  waiting = worker
  window.dispatchEvent(new CustomEvent(UPDATE_EVENT))
}

export function updateAvailable(): boolean {
  return waiting !== null
}

/** Instala la nueva versión y recarga la página una sola vez. */
export function applyUpdate() {
  if (!waiting) return
  let reloaded = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return
    reloaded = true
    window.location.reload()
  })
  waiting.postMessage({ type: 'SKIP_WAITING' })
}

function track(registration: ServiceWorkerRegistration) {
  // Ya había una versión nueva esperando (p. ej., de una visita anterior)
  if (registration.waiting && navigator.serviceWorker.controller) announce(registration.waiting)
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing
    worker?.addEventListener('statechange', () => {
      // Con controller: es una actualización (sin él, es la primera instalación y no hace falta avisar)
      if (worker.state === 'installed' && navigator.serviceWorker.controller) announce(worker)
    })
  })
}

/** Registra el service worker (solo en el build de producción; en desarrollo no se usa). */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const register = async () => {
    try {
      const registration = await navigator.serviceWorker.register('/sw.js')
      track(registration)
      const check = () => void registration.update().catch(() => undefined)
      window.setInterval(check, UPDATE_CHECK_MS)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check()
      })
    } catch {
      // Sin service worker la app funciona igual, solo que necesita conexión para abrir
    }
  }
  // Mensajes del service worker: evidencias subidas en segundo plano → actualizar las listas
  navigator.serviceWorker.addEventListener('message', (event) => {
    if ((event.data as { type?: string } | null)?.type === 'evidencias-sincronizadas') {
      window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail: { synced: true } }))
    }
  })
  if (document.readyState === 'complete') void register()
  else window.addEventListener('load', () => void register(), { once: true })
}

/** Pide al navegador no borrar el almacenamiento de la app cuando falte espacio. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}

/**
 * Prepara la subida en segundo plano de las evidencias guardadas sin conexión: guarda la sesión
 * para el service worker y le pide al navegador que lo despierte cuando vuelva la señal.
 * (Background Sync existe en Chrome y Edge; en iPhone las pendientes se suben al abrir la app.)
 */
export async function scheduleBackgroundUpload(userId: string) {
  try {
    await rememberSyncSession(userId, getToken() ?? '', uploadConfig())
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined
    const sync = (registration as (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined)?.sync
    await sync?.register(SYNC_TAG)
  } catch {
    // Sin Background Sync: la app sube las pendientes al abrirse o al volver la señal
  }
}

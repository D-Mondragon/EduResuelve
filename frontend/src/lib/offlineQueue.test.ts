import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import type { EvidenceUpload } from './evidenceStorage'
import {
  enqueuePending,
  listPending,
  OFFLINE_MAX_ITEMS,
  OFFLINE_TTL_MS,
  OfflineQueueError,
  processPending,
  purgePending,
  rememberSyncSession,
  removePending,
  syncSessions,
} from './offlineQueue'

const upload = (name = 'foto.jpg', bytes = [1, 2, 3, 4]): EvidenceUpload => ({
  incidentCode: 'ER-2026-0003',
  blob: new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }),
  fileName: name,
  mimeType: 'image/jpeg',
  originalSize: bytes.length,
  compressed: false,
  evidenceType: 'Imagen',
  description: 'Foto del patio',
})

async function rawItems(): Promise<Array<{ data: ArrayBuffer }>> {
  return new Promise((resolve) => {
    const req = indexedDB.open('eduresuelve-pendientes')
    req.onsuccess = () => {
      const get = req.result.transaction('evidencias').objectStore('evidencias').getAll()
      get.onsuccess = () => {
        req.result.close()
        resolve(get.result)
      }
    }
  })
}

describe('Evidencias sin conexión (IndexedDB cifrado)', () => {
  beforeEach(async () => {
    await purgePending('u1')
    await purgePending('u2')
    vi.useRealTimers()
  })

  it('CP-OFF-01: guarda cifrado y, al volver la conexión, sube y borra del dispositivo', async () => {
    await enqueuePending('u1', upload('foto.jpg', [10, 20, 30, 40, 50]))
    const [stored] = await rawItems()
    // Lo guardado no es el archivo original: está cifrado (AES-GCM agrega 16 bytes de autenticación)
    expect(stored.data.byteLength).toBe(5 + 16)
    expect(Array.from(new Uint8Array(stored.data)).slice(0, 5)).not.toEqual([10, 20, 30, 40, 50])

    const sent: number[][] = []
    const result = await processPending('u1', async (data) => {
      sent.push(Array.from(new Uint8Array(await data.blob.arrayBuffer())))
    })
    expect(result).toEqual({ uploaded: 1, failed: 0, offline: false })
    expect(sent).toEqual([[10, 20, 30, 40, 50]])
    expect(await listPending('u1')).toEqual([])
  })

  it('CP-OFF-02: sin conexión se detiene y conserva; si el servidor la rechaza, guarda el motivo', async () => {
    await enqueuePending('u1', upload('a.jpg'))
    const offline = await processPending('u1', async () => {
      throw new ApiError('Sin conexión', 0, 'NETWORK')
    })
    expect(offline.offline).toBe(true)
    expect((await listPending('u1'))[0].lastError).toBeNull()

    await processPending('u1', async () => {
      throw new ApiError('No se pueden agregar evidencias a incidencias cerradas.', 403, 'PT403')
    })
    expect((await listPending('u1'))[0].lastError).toContain('cerradas')
    // Una rechazada no se reintenta sola
    const again = await processPending('u1', async () => undefined)
    expect(again.uploaded).toBe(0)
  })

  it('CP-OFF-03: cada usuario solo ve y sube lo suyo; cerrar sesión lo borra', async () => {
    await enqueuePending('u1', upload('de-u1.jpg'))
    await enqueuePending('u2', upload('de-u2.jpg'))
    expect((await listPending('u1')).map((i) => i.fileName)).toEqual(['de-u1.jpg'])
    await purgePending('u1')
    expect(await listPending('u1')).toEqual([])
    expect(await listPending('u2')).toHaveLength(1)
  })

  it('CP-OFF-04: caduca a las 72 horas y respeta el máximo de archivos', async () => {
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    await enqueuePending('u1', upload('vieja.jpg'))
    vi.setSystemTime(now + OFFLINE_TTL_MS + 1000)
    expect(await listPending('u1')).toEqual([])
    vi.useRealTimers()

    for (let i = 0; i < OFFLINE_MAX_ITEMS; i++) await enqueuePending('u1', upload(`f${i}.jpg`))
    await expect(enqueuePending('u1', upload('una-mas.jpg'))).rejects.toBeInstanceOf(OfflineQueueError)
    const [first] = await listPending('u1')
    await removePending(first.id)
    expect(await listPending('u1')).toHaveLength(OFFLINE_MAX_ITEMS - 1)
  })

  it('CP-OFF-05: guarda la sesión para la subida en segundo plano y la borra al cerrar sesión', async () => {
    const config = { supabaseUrl: 'https://api.test', anonKey: 'clave-publica', storageBase: '' }
    await rememberSyncSession('u1', 'token-1', config)
    await rememberSyncSession('u1', 'token-2', config) // al volver a entrar se reemplaza
    await rememberSyncSession('u2', '', config) // sin sesión no se guarda nada
    expect((await syncSessions()).map((s) => [s.userId, s.token])).toEqual([['u1', 'token-2']])
    await purgePending('u1')
    expect(await syncSessions()).toEqual([])
  })
})

// Evidencias pendientes de subir (modo sin conexión).
// Si no hay señal, la evidencia se guarda en este dispositivo hasta que vuelva la conexión, con estas
// medidas (Ley 29733 y su reglamento, DS 016-2024-JUS: minimización, plazo y seguridad):
//   - cifrada con AES-GCM de 256 bits; la clave se crea en el navegador como NO extraíble
//     (no se puede leer ni copiar, solo usar aquí) y es distinta para cada usuario;
//   - dentro del almacenamiento privado del navegador (IndexedDB), nunca en la galería ni en carpetas;
//   - se borra apenas el servidor confirma la subida, al cerrar sesión y, como máximo, a las 72 horas;
//   - máximo 10 archivos o 50 MB por dispositivo.
// Sin window ni localStorage: lo usan la página y el service worker (subida en segundo plano).
import type { EvidenceType } from '../types/incident'
import { ApiError, isNetworkError } from './apiError'
import type { EvidenceUpload, UploadConfig } from './evidenceUpload'

export const OFFLINE_MAX_ITEMS = 10
export const OFFLINE_MAX_BYTES = 50 * 1024 * 1024
export const OFFLINE_TTL_MS = 72 * 60 * 60 * 1000
/** Se emite cuando cambia la lista de pendientes (detail: { uploaded?: string } con el código de la incidencia). */
export const PENDING_EVENT = 'eduresuelve:evidencias-pendientes'

const DB_NAME = 'eduresuelve-pendientes'
const KEYS = 'claves'
const ITEMS = 'evidencias'
/** Sesión con la que el service worker sube en segundo plano (Android/Chrome: Background Sync). */
const SESSIONS = 'sesion'
/** Etiqueta de la sincronización en segundo plano. */
export const SYNC_TAG = 'evidencias-pendientes'

export interface PendingEvidence {
  id: string
  userId: string
  incidentCode: string
  fileName: string
  mimeType: string
  originalSize: number
  compressed: boolean
  evidenceType: EvidenceType
  description: string
  size: number
  createdAt: number
  /** Motivo por el que el servidor rechazó la subida (p. ej., la incidencia se cerró); null si solo falta conexión. */
  lastError: string | null
}

interface StoredEvidence extends PendingEvidence {
  iv: Uint8Array<ArrayBuffer>
  data: ArrayBuffer
}

interface StoredKey {
  userId: string
  key: CryptoKey
}

export interface SyncSession {
  userId: string
  token: string
  config: UploadConfig
  savedAt: number
}

export class OfflineQueueError extends Error {}

export function offlineSupported(): boolean {
  return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && !!crypto.subtle
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS, { keyPath: 'userId' })
      if (!db.objectStoreNames.contains(ITEMS)) {
        db.createObjectStore(ITEMS, { keyPath: 'id' }).createIndex('userId', 'userId')
      }
      if (!db.objectStoreNames.contains(SESSIONS)) db.createObjectStore(SESSIONS, { keyPath: 'userId' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDb()
  try {
    return await run(db)
  } finally {
    db.close()
  }
}

async function userKey(db: IDBDatabase, userId: string): Promise<CryptoKey> {
  const stored = await request<StoredKey | undefined>(db.transaction(KEYS).objectStore(KEYS).get(userId))
  if (stored) return stored.key
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const tx = db.transaction(KEYS, 'readwrite')
  tx.objectStore(KEYS).put({ userId, key } satisfies StoredKey)
  await done(tx)
  return key
}

function notify(detail: { uploaded?: string } = {}) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail }))
  }
}

function publicItem(stored: StoredEvidence): PendingEvidence {
  const item: Partial<StoredEvidence> = { ...stored }
  delete item.iv
  delete item.data
  return item as PendingEvidence
}

async function allItems(db: IDBDatabase): Promise<StoredEvidence[]> {
  return request<StoredEvidence[]>(db.transaction(ITEMS).objectStore(ITEMS).getAll())
}

async function deleteItems(db: IDBDatabase, ids: string[]) {
  if (ids.length === 0) return
  const tx = db.transaction(ITEMS, 'readwrite')
  for (const id of ids) tx.objectStore(ITEMS).delete(id)
  await done(tx)
}

/** Borra lo que superó las 72 horas (de cualquier usuario del dispositivo). */
async function purgeExpired(db: IDBDatabase, now = Date.now()): Promise<StoredEvidence[]> {
  const items = await allItems(db)
  const expired = items.filter((item) => now - item.createdAt > OFFLINE_TTL_MS)
  await deleteItems(db, expired.map((item) => item.id))
  return items.filter((item) => !expired.includes(item))
}

/** Guarda la evidencia cifrada para subirla cuando vuelva la conexión. */
export async function enqueuePending(userId: string, upload: EvidenceUpload): Promise<PendingEvidence> {
  if (!offlineSupported()) {
    throw new OfflineQueueError('Este navegador no permite guardar evidencias sin conexión. Intenta cuando tengas señal.')
  }
  const item = await withDb(async (db) => {
    const items = await purgeExpired(db)
    const total = items.reduce((sum, current) => sum + current.size, 0)
    if (items.length >= OFFLINE_MAX_ITEMS) {
      throw new OfflineQueueError(`Ya hay ${OFFLINE_MAX_ITEMS} evidencias esperando conexión en este dispositivo. Súbelas antes de agregar otra.`)
    }
    if (total + upload.blob.size > OFFLINE_MAX_BYTES) {
      throw new OfflineQueueError('No hay más espacio para evidencias sin conexión en este dispositivo (máximo 50 MB). Súbelas antes de agregar otra.')
    }
    const key = await userKey(db, userId)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await upload.blob.arrayBuffer())
    const stored: StoredEvidence = {
      id: crypto.randomUUID(),
      userId,
      incidentCode: upload.incidentCode,
      fileName: upload.fileName,
      mimeType: upload.mimeType,
      originalSize: upload.originalSize,
      compressed: upload.compressed,
      evidenceType: upload.evidenceType,
      description: upload.description,
      size: upload.blob.size,
      createdAt: Date.now(),
      lastError: null,
      iv,
      data,
    }
    const tx = db.transaction(ITEMS, 'readwrite')
    tx.objectStore(ITEMS).put(stored)
    await done(tx)
    return publicItem(stored)
  })
  notify()
  return item
}

/** Evidencias pendientes del usuario (sin descifrar), de la más antigua a la más reciente. */
export async function listPending(userId: string): Promise<PendingEvidence[]> {
  if (!offlineSupported()) return []
  const items = await withDb((db) => purgeExpired(db))
  return items
    .filter((item) => item.userId === userId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicItem)
}

export async function removePending(id: string) {
  if (!offlineSupported()) return
  await withDb((db) => deleteItems(db, [id]))
  notify()
}

/** Borra las pendientes del usuario, su clave y su sesión guardada (al cerrar sesión). */
export async function purgePending(userId: string) {
  if (!offlineSupported()) return
  await withDb(async (db) => {
    const items = await allItems(db)
    await deleteItems(db, items.filter((item) => item.userId === userId).map((item) => item.id))
    const tx = db.transaction([KEYS, SESSIONS], 'readwrite')
    tx.objectStore(KEYS).delete(userId)
    tx.objectStore(SESSIONS).delete(userId)
    await done(tx)
  })
  notify()
}

/**
 * Guarda la sesión para que el service worker pueda subir las pendientes aunque la app esté cerrada.
 * Es el mismo token que ya guarda el navegador; se borra al cerrar sesión y deja de servir si la
 * sesión vence (el servidor responde 401 y la subida espera a que se vuelva a entrar).
 */
export async function rememberSyncSession(userId: string, token: string, config: UploadConfig) {
  if (!offlineSupported() || !token) return
  await withDb(async (db) => {
    const tx = db.transaction(SESSIONS, 'readwrite')
    tx.objectStore(SESSIONS).put({ userId, token, config, savedAt: Date.now() } satisfies SyncSession)
    await done(tx)
  })
}

export async function syncSessions(): Promise<SyncSession[]> {
  if (!offlineSupported()) return []
  return withDb((db) => request<SyncSession[]>(db.transaction(SESSIONS).objectStore(SESSIONS).getAll()))
}

/** Exclusión entre la página y el service worker: una sola subida de pendientes a la vez. */
async function exclusive<T>(run: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks
  if (locks?.request) return locks.request('eduresuelve-evidencias-pendientes', run) as Promise<T>
  return run()
}

async function readItem(db: IDBDatabase, item: StoredEvidence): Promise<EvidenceUpload> {
  const key = await userKey(db, item.userId)
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv }, key, item.data)
  return {
    incidentCode: item.incidentCode,
    blob: new Blob([bytes], { type: item.mimeType }),
    fileName: item.fileName,
    mimeType: item.mimeType,
    originalSize: item.originalSize,
    compressed: item.compressed,
    evidenceType: item.evidenceType,
    description: item.description,
  }
}

async function setError(db: IDBDatabase, item: StoredEvidence, message: string) {
  const tx = db.transaction(ITEMS, 'readwrite')
  tx.objectStore(ITEMS).put({ ...item, lastError: message })
  await done(tx)
}

let running: Promise<ProcessResult> | null = null

export interface ProcessResult {
  uploaded: number
  failed: number
  /** true si se detuvo porque sigue sin conexión */
  offline: boolean
}

/**
 * Sube las pendientes del usuario, una por una. Se detiene si no hay conexión.
 * Si el servidor rechaza una (incidencia cerrada, límite de evidencias…), queda con el motivo
 * para que el usuario decida descartarla; no se reintenta sola.
 */
export function processPending(
  userId: string,
  upload: (data: EvidenceUpload) => Promise<unknown>,
): Promise<ProcessResult> {
  if (!offlineSupported()) return Promise.resolve({ uploaded: 0, failed: 0, offline: false })
  if (running) return running
  running = exclusive(() => withDb(async (db) => {
    const result: ProcessResult = { uploaded: 0, failed: 0, offline: false }
    const items = (await purgeExpired(db))
      .filter((item) => item.userId === userId && item.lastError === null)
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const item of items) {
      try {
        await upload(await readItem(db, item))
        await deleteItems(db, [item.id])
        result.uploaded++
        notify({ uploaded: item.incidentCode })
      } catch (error) {
        if (isNetworkError(error)) {
          result.offline = true
          break
        }
        // Sesión vencida: se reintenta tras volver a iniciar sesión
        if (error instanceof ApiError && error.status === 401) break
        await setError(db, item, error instanceof Error ? error.message : 'No se pudo subir la evidencia.')
        result.failed++
        notify()
      }
    }
    return result
  })).finally(() => {
    running = null
  })
  return running
}

/** Permite volver a intentar una pendiente que el servidor rechazó. */
export async function retryPending(id: string) {
  if (!offlineSupported()) return
  await withDb(async (db) => {
    const item = await request<StoredEvidence | undefined>(db.transaction(ITEMS).objectStore(ITEMS).get(id))
    if (!item) return
    const tx = db.transaction(ITEMS, 'readwrite')
    tx.objectStore(ITEMS).put({ ...item, lastError: null })
    await done(tx)
  })
  notify()
}

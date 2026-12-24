// Subida de evidencias sin depender de window ni de localStorage: la usan la página y también
// el service worker (subida en segundo plano), que recibe la sesión y la configuración explícitas.
import type { EvidenceType } from '../types/incident'
import { ApiError, NETWORK_MESSAGE } from './apiError'

export interface EvidenceUpload {
  incidentCode: string
  blob: Blob
  fileName: string
  mimeType: string
  originalSize: number
  compressed: boolean
  evidenceType: EvidenceType
  description: string
}

/** Datos públicos para llegar a la API (los mismos que ya lleva la app publicada). */
export interface UploadConfig {
  supabaseUrl: string
  anonKey: string
  /** Origen del servicio de evidencias ('' = el mismo de la app). */
  storageBase: string
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function evidenceUrlFor(storageBase: string, id: number): string {
  return `${storageBase.replace(/\/$/, '')}/api/evidencias/${id}`
}

/** Convierte una respuesta de error ({ code, message }) en ApiError. */
export function errorFromResponse(status: number, text: string): ApiError {
  let body: { code?: string; message?: string } = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    // respuesta no JSON (p. ej., una página de error del proxy)
  }
  return new ApiError(body.message ?? 'No se pudo procesar el archivo. Intenta nuevamente.', status, body.code ?? String(status))
}

async function send(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch {
    throw new ApiError(NETWORK_MESSAGE, 0, 'NETWORK')
  }
}

/** Registra la evidencia (evidence_begin) con la huella del archivo y devuelve su id. */
export async function beginEvidence(config: UploadConfig, token: string, upload: EvidenceUpload, sha256: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: config.anonKey }
  if (config.anonKey.startsWith('eyJ')) headers.Authorization = `Bearer ${config.anonKey}`
  const response = await send(`${config.supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/evidence_begin`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      p_token: token,
      p_code: upload.incidentCode,
      p_meta: {
        fileName: upload.fileName,
        mimeType: upload.mimeType,
        sizeBytes: upload.blob.size,
        originalSizeBytes: upload.originalSize,
        compressed: upload.compressed,
        evidenceType: upload.evidenceType,
        description: upload.description,
        sha256,
      },
    }),
  })
  const text = await response.text()
  if (!response.ok) throw errorFromResponse(response.status, text)
  return (JSON.parse(text) as { id: number }).id
}

/** Registro + envío del archivo con fetch (sin barra de avance): para el service worker. */
export async function uploadWithFetch(config: UploadConfig, token: string, upload: EvidenceUpload) {
  const sha256 = await sha256Hex(await upload.blob.arrayBuffer())
  const id = await beginEvidence(config, token, upload, sha256)
  const response = await send(evidenceUrlFor(config.storageBase, id), {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': upload.mimeType },
    body: upload.blob,
  })
  if (!response.ok) throw errorFromResponse(response.status, await response.text())
  return { id, sha256 }
}

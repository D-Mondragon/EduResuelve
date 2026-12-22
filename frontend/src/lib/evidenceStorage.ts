// Subida y descarga de evidencias a través del Worker (/api/evidencias/:id), que las guarda en
// el bucket privado de Cloudflare R2. Antes de subir, la base de datos registra la evidencia con
// su huella SHA-256; R2 rechaza el archivo si el contenido que llega no coincide con esa huella.
import type { EvidenceType } from '../types/incident'
import { api, ApiError, getToken, recordTiming, setToken, UNAUTHORIZED_EVENT } from './api'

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

/** Origen del servicio de evidencias: el mismo de la app en producción; el emulador local en desarrollo. */
function storageBase(): string {
  const configured = import.meta.env.VITE_STORAGE_URL as string | undefined
  return (configured ?? '').replace(/\/$/, '')
}

export function evidenceUrl(id: number): string {
  return `${storageBase()}/api/evidencias/${id}`
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function isNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NETWORK'
}

const NETWORK_MESSAGE = 'No se pudo conectar con el servidor. Revisa tu conexión a internet.'

function apiErrorFrom(status: number, text: string, token: string): ApiError {
  let body: { code?: string; message?: string } = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    // respuesta no JSON (p. ej., una página de error del proxy)
  }
  const error = new ApiError(body.message ?? 'No se pudo procesar el archivo. Intenta nuevamente.', status, body.code ?? String(status))
  if (status === 401 && token !== '' && token === getToken()) {
    setToken(null)
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: error.message }))
  }
  return error
}

/** Envía el archivo con XMLHttpRequest para poder mostrar el avance de la subida. */
function putFile(id: number, blob: Blob, mimeType: string, onProgress?: (percent: number) => void): Promise<void> {
  const token = getToken() ?? ''
  const startedAt = performance.now()
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', evidenceUrl(id))
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('Content-Type', mimeType)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100))
    }
    xhr.onload = () => {
      recordTiming('evidence_upload', startedAt, xhr.status >= 200 && xhr.status < 300)
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(apiErrorFrom(xhr.status, xhr.responseText, token))
    }
    xhr.onerror = () => {
      recordTiming('evidence_upload', startedAt, false)
      reject(new ApiError(NETWORK_MESSAGE, 0, 'NETWORK'))
    }
    xhr.send(blob)
  })
}

/** Registra la evidencia y sube el archivo. Lanza ApiError con code 'NETWORK' si no hay conexión. */
export async function uploadEvidence(upload: EvidenceUpload, onProgress?: (percent: number) => void) {
  const sha256 = await sha256Hex(await upload.blob.arrayBuffer())
  const { id } = await api.evidenceBegin(upload.incidentCode, {
    fileName: upload.fileName,
    mimeType: upload.mimeType,
    sizeBytes: upload.blob.size,
    originalSizeBytes: upload.originalSize,
    compressed: upload.compressed,
    evidenceType: upload.evidenceType,
    description: upload.description,
    sha256,
  })
  await putFile(id, upload.blob, upload.mimeType, onProgress)
  return { id, sha256 }
}

/** Descarga el archivo de una evidencia (el Worker comprueba que la sesión pueda verlo). */
export async function downloadEvidence(evidence: { id: number; mimeType: string }): Promise<Blob> {
  const token = getToken() ?? ''
  const startedAt = performance.now()
  let response: Response
  try {
    response = await fetch(evidenceUrl(evidence.id), { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
  } catch {
    recordTiming('evidence_download', startedAt, false)
    throw new ApiError(NETWORK_MESSAGE, 0, 'NETWORK')
  }
  if (!response.ok) {
    recordTiming('evidence_download', startedAt, false)
    throw apiErrorFrom(response.status, await response.text(), token)
  }
  const blob = await response.blob()
  recordTiming('evidence_download', startedAt, true)
  return blob.type === evidence.mimeType ? blob : new Blob([blob], { type: evidence.mimeType })
}

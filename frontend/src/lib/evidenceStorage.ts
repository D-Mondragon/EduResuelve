// Subida y descarga de evidencias desde la página, a través del Worker (/api/evidencias/:id), que
// las guarda en el bucket privado de Cloudflare R2. Antes de subir, la base de datos registra la
// evidencia con su huella SHA-256; R2 rechaza el archivo si el contenido no coincide con esa huella.
import { ApiError, getToken, recordTiming, setToken, UNAUTHORIZED_EVENT } from './api'
import { NETWORK_MESSAGE } from './apiError'
import {
  beginEvidence,
  errorFromResponse,
  evidenceUrlFor,
  sha256Hex,
  type EvidenceUpload,
  type UploadConfig,
} from './evidenceUpload'

export { isNetworkError } from './apiError'
export { sha256Hex, type EvidenceUpload } from './evidenceUpload'

/** Configuración pública de la API para esta instalación (también la usa el service worker). */
export function uploadConfig(): UploadConfig {
  return {
    supabaseUrl: (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '',
    anonKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '',
    // Origen del servicio de evidencias: el mismo de la app en producción; el emulador local en desarrollo
    storageBase: (import.meta.env.VITE_STORAGE_URL as string | undefined) ?? '',
  }
}

export function evidenceUrl(id: number): string {
  return evidenceUrlFor(uploadConfig().storageBase, id)
}

function apiErrorFrom(status: number, text: string, token: string): ApiError {
  const error = errorFromResponse(status, text)
  if (status === 401 && token !== '' && token === getToken()) {
    setToken(null)
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: error.message }))
  }
  return error
}

/** Envía el archivo con XMLHttpRequest para poder mostrar el avance de la subida. */
function putFile(id: number, blob: Blob, mimeType: string, token: string, onProgress?: (percent: number) => void): Promise<void> {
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
  const token = getToken() ?? ''
  const sha256 = await sha256Hex(await upload.blob.arrayBuffer())
  const startedAt = performance.now()
  let id: number
  try {
    id = await beginEvidence(uploadConfig(), token, upload, sha256)
    recordTiming('evidence_begin', startedAt, true)
  } catch (error) {
    recordTiming('evidence_begin', startedAt, false)
    if (error instanceof ApiError && error.status === 401) throw apiErrorFrom(401, JSON.stringify({ message: error.message, code: error.code }), token)
    throw error
  }
  await putFile(id, upload.blob, upload.mimeType, token, onProgress)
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

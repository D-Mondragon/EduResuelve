// Servicio de evidencias: guarda y entrega los archivos del bucket privado de Cloudflare R2.
// No decide permisos por su cuenta: cada operación pregunta antes a la base de datos (Supabase),
// que aplica las mismas reglas que el resto de la app (colegio, rol y visibilidad de la incidencia).
// Es independiente de la plataforma: lo usan el Worker (worker/index.ts) y el emulador local
// (scripts/local-api.mjs), cada uno con su propio bucket y su propia forma de llamar a la base de datos.

export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024

/** Lo mínimo que se usa de un bucket R2 (R2Bucket del Worker o el bucket simulado local). */
export interface EvidenceBucket {
  /** Debe rechazar (lanzar un error) si el contenido no coincide con la huella sha256. */
  put(key: string, value: ArrayBuffer, options: { sha256: string; httpMetadata: { contentType: string } }): Promise<unknown>
  get(key: string): Promise<{ body: ReadableStream | null; size: number } | null>
}

/** Error de la base de datos con el mismo formato que PostgREST ({ code, message }). */
export class RpcError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(message)
    this.code = code
    this.status = status
  }
}

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>

export interface StorageDeps {
  bucket: EvidenceBucket
  rpc: Rpc
  /** Clave del servicio (secreto STORAGE_SECRET): solo el Worker la conoce. */
  secret: string
  /** Cabeceras CORS para el emulador local (en producción la app y el Worker comparten origen). */
  cors?: Record<string, string>
}

interface UploadTarget {
  id: number
  key: string
  mimeType: string
  sizeBytes: number
  sha256: string
}

interface DownloadTarget extends UploadTarget {
  fileName: string
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
}

function json(status: number, body: unknown, cors: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, ...cors, 'Content-Type': 'application/json' },
  })
}

function errorResponse(status: number, code: string, message: string, cors?: Record<string, string>) {
  return json(status, { code, message }, cors)
}

/** ¿Los primeros bytes corresponden al tipo declarado? (misma regla que tenía la base de datos) */
export function matchesSignature(mime: string, bytes: Uint8Array): boolean {
  const starts = (...signature: number[]) => signature.every((value, index) => bytes[index] === value)
  switch (mime) {
    case 'application/pdf':
      return starts(0x25, 0x50, 0x44, 0x46) // %PDF
    case 'image/png':
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    case 'image/jpeg':
      return starts(0xff, 0xd8, 0xff)
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return starts(0x50, 0x4b, 0x03, 0x04) // ZIP (PK)
    default:
      return false
  }
}

function bearer(request: Request): string {
  const header = request.headers.get('Authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

/** Nombre de archivo seguro para Content-Disposition (RFC 6266 / 5987). */
function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

async function upload(request: Request, id: number, deps: StorageDeps): Promise<Response> {
  const { bucket, rpc, secret, cors } = deps
  const token = bearer(request)
  if (!token) return errorResponse(401, 'PT401', 'Tu sesión expiró. Inicia sesión nuevamente.', cors)

  const declared = Number(request.headers.get('Content-Length') ?? '0')
  if (declared > MAX_EVIDENCE_BYTES) {
    return errorResponse(413, 'P0001', 'El archivo supera el tamaño máximo de 10 MB.', cors)
  }

  const target = (await rpc('evidence_upload_target', { p_token: token, p_id: id })) as UploadTarget
  const body = await request.arrayBuffer()
  if (body.byteLength > MAX_EVIDENCE_BYTES) {
    await rpc('evidence_store_discard', { p_secret: secret, p_id: id })
    return errorResponse(413, 'P0001', 'El archivo supera el tamaño máximo de 10 MB.', cors)
  }
  if (body.byteLength !== target.sizeBytes) {
    return errorResponse(400, 'P0001', 'La carga del archivo está incompleta. Intenta nuevamente.', cors)
  }
  if (!matchesSignature(target.mimeType, new Uint8Array(body, 0, Math.min(8, body.byteLength)))) {
    await rpc('evidence_store_discard', { p_secret: secret, p_id: id })
    return errorResponse(400, 'P0001', 'El contenido del archivo no coincide con su tipo. Verifica que no esté dañado.', cors)
  }

  try {
    // R2 calcula la huella del contenido recibido y rechaza el archivo si no coincide
    await bucket.put(target.key, body, { sha256: target.sha256, httpMetadata: { contentType: target.mimeType } })
  } catch {
    await rpc('evidence_store_discard', { p_secret: secret, p_id: id })
    return errorResponse(400, 'P0001', 'El archivo llegó dañado (su huella no coincide). Intenta nuevamente.', cors)
  }

  const result = await rpc('evidence_store_finish', { p_secret: secret, p_id: id, p_size: body.byteLength })
  return json(200, result, cors)
}

async function download(request: Request, id: number, deps: StorageDeps): Promise<Response> {
  const { bucket, rpc, cors } = deps
  const token = bearer(request)
  if (!token) return errorResponse(401, 'PT401', 'Tu sesión expiró. Inicia sesión nuevamente.', cors)

  const target = (await rpc('evidence_download_target', { p_token: token, p_id: id })) as DownloadTarget
  const object = target.key ? await bucket.get(target.key) : null
  if (!object?.body) return errorResponse(404, 'PT404', 'No se encontró el archivo de la evidencia.', cors)

  return new Response(object.body, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      ...cors,
      'Content-Type': target.mimeType,
      'Content-Length': String(object.size),
      'Content-Disposition': contentDisposition(target.fileName),
      // Si alguien abre la URL directamente, el archivo no puede ejecutar nada
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Evidence-SHA256': target.sha256 ?? '',
    },
  })
}

/** Atiende /api/evidencias/:id (PUT sube, GET descarga). Devuelve null si la ruta no es suya. */
export async function handleEvidenceRequest(request: Request, deps: StorageDeps): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  const match = pathname.match(/^\/api\/evidencias\/(\d{1,15})$/)
  if (!match) return null
  const id = Number(match[1])

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...deps.cors, 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS' },
    })
  }
  try {
    if (request.method === 'PUT') return await upload(request, id, deps)
    if (request.method === 'GET') return await download(request, id, deps)
    return errorResponse(405, 'PT405', 'Método no permitido.', deps.cors)
  } catch (error) {
    if (error instanceof RpcError) return errorResponse(error.status, error.code, error.message, deps.cors)
    return errorResponse(500, 'XX000', 'No se pudo procesar el archivo. Intenta nuevamente.', deps.cors)
  }
}

/** Código de error de PostgreSQL/PostgREST → estado HTTP (igual que la API de Supabase). */
export function statusForCode(code: string | undefined, fallback: number): number {
  if (typeof code === 'string' && /^PT\d{3}$/.test(code)) return Number(code.slice(2))
  if (code === 'P0001' || /^2[23]/.test(code ?? '')) return 400
  return fallback
}

/** Llama a una función RPC de Supabase con la clave pública (la misma que usa el navegador). */
export function supabaseRpc(url: string, key: string, fetcher: typeof fetch = fetch): Rpc {
  const base = url.replace(/\/$/, '')
  return async (fn, args) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: key }
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
    const response = await fetcher(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) })
    const text = await response.text()
    const body = text ? JSON.parse(text) : null
    if (!response.ok) {
      const error = (body ?? {}) as { code?: string; message?: string }
      // Un error de configuración del servicio no debe mostrarse como problema de permisos del usuario
      const status = statusForCode(error.code, 502)
      throw new RpcError(error.message ?? 'Error del servidor.', error.code ?? String(response.status), status)
    }
    return body
  }
}

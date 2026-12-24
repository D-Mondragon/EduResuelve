/** Error de la API con el formato de PostgREST ({ code, message }) y su estado HTTP. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status: number, code: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export const NETWORK_MESSAGE = 'No se pudo conectar con el servidor. Revisa tu conexión a internet.'

/** ¿El error se debe a que no hay conexión (y no a una respuesta del servidor)? */
export function isNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NETWORK'
}

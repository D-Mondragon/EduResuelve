/** Tamaño máximo del escudo como data URL (el servidor acepta hasta 150 000 caracteres). */
export const MAX_LOGO_CHARS = 140_000
const MAX_SIDE = 320

export type LogoResult = { ok: true; dataUrl: string } | { ok: false; message: string }

/**
 * Prepara el escudo del colegio: lo reduce a 320 px como máximo y lo guarda como PNG
 * (conserva la transparencia) o, si aún pesa mucho, como JPEG sobre fondo blanco.
 */
export async function prepareLogo(file: File): Promise<LogoResult> {
  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    return { ok: false, message: 'El escudo debe ser una imagen PNG o JPG.' }
  }
  if (file.size > 5 * 1024 * 1024) return { ok: false, message: 'La imagen supera los 5 MB.' }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return { ok: false, message: 'No se pudo leer la imagen.' }
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) return { ok: false, message: 'Tu navegador no permite procesar la imagen.' }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  const png = canvas.toDataURL('image/png')
  if (png.length <= MAX_LOGO_CHARS) return { ok: true, dataUrl: png }

  // JPEG no tiene transparencia: se pinta sobre blanco, como en el acta impresa
  context.globalCompositeOperation = 'destination-over'
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  for (const quality of [0.9, 0.8, 0.65, 0.5]) {
    const jpeg = canvas.toDataURL('image/jpeg', quality)
    if (jpeg.length <= MAX_LOGO_CHARS) return { ok: true, dataUrl: jpeg }
  }
  return { ok: false, message: 'La imagen es demasiado detallada. Prueba con una versión más simple del escudo.' }
}

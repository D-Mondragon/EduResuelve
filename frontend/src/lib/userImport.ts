import { toCsv } from './csv'

/** Fila del archivo tal como se envía al servidor (que la vuelve a validar). */
export interface ImportRow {
  line: number
  dni: string
  nombres: string
  apellidos: string
  email: string
  role: string
  gradeSection: string
}

export const IMPORT_MAX_ROWS = 1000
/** Filas por llamada al guardar: cada parte es atómica y cabe en el tiempo de una consulta. */
export const IMPORT_CHUNK = 100

export const TEMPLATE_HEADERS = ['DNI', 'Nombres', 'Apellidos', 'Correo', 'Rol', 'Grado y sección']

/** Plantilla para Excel en español: encabezados y dos filas de ejemplo. */
export function importTemplate(): string {
  return toCsv(TEMPLATE_HEADERS, [
    ['71234567', 'Ana Lucía', 'Pérez Rojas', '', 'Estudiante', '3.° B'],
    ['41234567', 'Jorge', 'Díaz Soto', 'jorge.diaz@colegio.edu.pe', 'Docente', ''],
  ])
}

/** Lee un CSV (coma o punto y coma, comillas, BOM) en filas de celdas. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const firstLine = source.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === delimiter) {
      row.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

const normalize = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '')

const HEADER_KEYS: Record<string, keyof Omit<ImportRow, 'line'>> = {
  dni: 'dni',
  nombres: 'nombres',
  nombre: 'nombres',
  apellidos: 'apellidos',
  apellido: 'apellidos',
  correo: 'email',
  correoelectronico: 'email',
  email: 'email',
  rol: 'role',
  perfil: 'role',
  gradoyseccion: 'gradeSection',
  gradoseccion: 'gradeSection',
  grado: 'gradeSection',
}

export type ParseResult = { ok: true; rows: ImportRow[] } | { ok: false; error: string }

/** Convierte el CSV en filas; las celdas con apóstrofo inicial (protección de Excel) se limpian. */
export function readImportFile(text: string): ParseResult {
  const table = parseCsv(text)
  if (table.length === 0) return { ok: false, error: 'El archivo está vacío.' }
  const columns = table[0].map((header) => HEADER_KEYS[normalize(header)])
  const missing = (['dni', 'nombres', 'apellidos', 'role'] as const).filter((key) => !columns.includes(key))
  if (missing.length > 0) {
    return {
      ok: false,
      error: 'Faltan columnas en el archivo. Usa la plantilla: DNI, Nombres, Apellidos, Correo, Rol y Grado y sección.',
    }
  }
  const data = table.slice(1)
  if (data.length === 0) return { ok: false, error: 'El archivo solo tiene encabezados.' }
  if (data.length > IMPORT_MAX_ROWS) {
    return { ok: false, error: `El archivo tiene ${data.length} filas; el máximo es ${IMPORT_MAX_ROWS}. Divídelo en partes.` }
  }
  const rows = data.map((cells, index) => {
    const row: ImportRow = { line: index + 2, dni: '', nombres: '', apellidos: '', email: '', role: '', gradeSection: '' }
    columns.forEach((key, col) => {
      if (key) row[key] = (cells[col] ?? '').trim().replace(/^'(?=[=+\-@])/, '')
    })
    // Excel quita el cero inicial de un DNI como 01234567
    if (/^\d{7}$/.test(row.dni)) row.dni = '0' + row.dni
    return row
  })
  return { ok: true, rows }
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function chunk<T>(items: T[], size: number): T[][] {
  const parts: T[][] = []
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size))
  return parts
}

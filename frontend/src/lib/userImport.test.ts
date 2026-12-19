import { describe, expect, it } from 'vitest'
import { chunk, importTemplate, parseCsv, readImportFile } from './userImport'

describe('Carga masiva: lectura del CSV', () => {
  it('lee punto y coma con BOM, comillas y saltos de línea de Windows', () => {
    const rows = parseCsv('\uFEFFDNI;Nombres\r\n"01234567";"Ana; ""Lú"""\r\n\r\n')
    expect(rows).toEqual([['DNI', 'Nombres'], ['01234567', 'Ana; "Lú"']])
  })

  it('detecta la coma como separador', () => {
    expect(parseCsv('a,b,c\n1,2,3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']])
  })

  it('la plantilla se vuelve a leer sin errores', () => {
    const parsed = readImportFile(importTemplate())
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.rows[0]).toMatchObject({ line: 2, dni: '71234567', role: 'Estudiante', gradeSection: '3.° B', email: '' })
      expect(parsed.rows[1]).toMatchObject({ line: 3, role: 'Docente', email: 'jorge.diaz@colegio.edu.pe' })
    }
  })

  it('acepta encabezados con o sin tildes y en otro orden, y recupera el cero inicial del DNI', () => {
    const parsed = readImportFile('ROL;Apellidos;nombres;DNI;Grado y Sección;correo electrónico\nestudiante;Paz;Luz;1234567;1.° A;')
    expect(parsed.ok && parsed.rows[0]).toMatchObject({ dni: '01234567', nombres: 'Luz', apellidos: 'Paz', role: 'estudiante', gradeSection: '1.° A' })
  })

  it('rechaza archivos sin las columnas obligatorias o con demasiadas filas', () => {
    expect(readImportFile('Nombre;Correo\nAna;a@b.pe')).toMatchObject({ ok: false })
    expect(readImportFile('')).toMatchObject({ ok: false, error: 'El archivo está vacío.' })
    const big = 'DNI;Nombres;Apellidos;Rol\n' + Array.from({ length: 1001 }, (_, i) => `${70000000 + i};A;B;Estudiante`).join('\n')
    expect(readImportFile(big)).toMatchObject({ ok: false })
  })

  it('divide en partes', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
  })
})

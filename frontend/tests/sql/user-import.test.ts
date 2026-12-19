import { beforeEach, describe, expect, it } from 'vitest'
import { DNI, setupDb, type TestDb } from './helpers'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

/* eslint-disable @typescript-eslint/no-explicit-any */
function student(n: number, extra: Record<string, unknown> = {}) {
  return {
    line: n + 1,
    dni: String(72000000 + n),
    nombres: `Estudiante ${n}`,
    apellidos: 'Prueba Carga',
    email: '',
    role: 'Estudiante',
    gradeSection: '3.° B',
    ...extra,
  }
}

describe('Carga masiva de usuarios (CSV)', () => {
  let t: TestDb
  let admin: string

  beforeEach(async () => {
    t = await setupDb()
    admin = await t.login('greta')
  })

  async function importAll(rows: any[], update: string[] = [], hash = HASH_A) {
    return t.rpc('import_users', {
      p_token: admin, p_rows: rows, p_update: update,
      p_file: { name: 'lista.csv', hash, totalRows: rows.length },
    })
  }

  it('CP-IMP-01: solo el Administrador puede revisar o cargar', async () => {
    const orientador = await t.login('estela')
    await t.expectError(t.rpc('preview_user_import', { p_token: orientador, p_rows: [student(1)] }), 'PT403')
    await t.expectError(t.rpc('import_users', { p_token: orientador, p_rows: [student(1)], p_file: { hash: HASH_A } }), 'PT403')
  })

  it('CP-IMP-02: la revisión clasifica sin guardar nada', async () => {
    const users = await t.rpc('list_users', { p_token: admin })
    const alicia = users.find((u: any) => u.dni === DNI.alicia)
    const before = users.length
    const preview = await t.rpc('preview_user_import', {
      p_token: admin,
      p_file_hash: HASH_A,
      p_rows: [
        student(1),
        { line: 3, dni: alicia.dni, nombres: alicia.nombres, apellidos: alicia.apellidos, email: alicia.email, role: 'Estudiante', gradeSection: '' },
        { line: 4, dni: DNI.bruno, nombres: 'Bruno Cambiado', apellidos: 'X', email: '', role: 'estudiante', gradeSection: '5.° A' },
        { line: 5, dni: '123', nombres: '', apellidos: 'Y', email: 'malo', role: 'Director', gradeSection: '' },
        student(1, { line: 6 }),
        { line: 7, dni: '72999999', nombres: 'Doc', apellidos: 'Sin Correo', email: '', role: 'Docente', gradeSection: '' },
        { line: 8, dni: '72999998', nombres: 'Nuevo', apellidos: 'Admin', email: 'a@b.pe', role: 'Administrador', gradeSection: '' },
      ],
    })
    const byLine = Object.fromEntries(preview.rows.map((r: any) => [r.line, r]))
    expect(byLine[2].status).toBe('new')
    expect(byLine[3].status).toBe('same')
    expect(byLine[4]).toMatchObject({ status: 'diff', role: 'Estudiante' })
    expect(byLine[4].changes).toEqual(expect.arrayContaining(['nombres', 'apellidos', 'gradeSection']))
    expect(byLine[4].current.nombres).not.toBe('Bruno Cambiado')
    expect(byLine[5].status).toBe('error')
    expect(byLine[5].errors.join(' ')).toMatch(/8 dígitos.*nombres.*Rol no válido.*Correo/s)
    expect(byLine[6].errors[0]).toContain('repetido en el archivo (fila 2)')
    expect(byLine[7].errors[0]).toContain('obligatorio para docentes')
    expect(byLine[8].errors[0]).toContain('Administrador se crean una por una')
    expect(preview.counts).toMatchObject({ new: 1, same: 1, diff: 1, error: 4 })
    expect(preview.previousImports).toEqual([])
    expect((await t.rpc('list_users', { p_token: admin })).length).toBe(before)
  })

  it('CP-IMP-03: crea los nuevos con contraseña temporal aleatoria, correo opcional y grado', async () => {
    const result = await importAll([student(1), student(2)])
    expect(result.created).toHaveLength(2)
    expect(result.created[0].password).toMatch(/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9]{10}$/)
    expect(result.created[0].password).not.toBe(result.created[1].password)
    const login = await t.rpc('login', { p_dni: '72000001', p_password: result.created[0].password })
    expect(login.user).toMatchObject({ email: null, gradeSection: '3.° B', role: 'Estudiante', mustChangePassword: true })
    const audit = await t.db.query<{ n: number }>(
      `select count(*)::int n from app.audit_logs where action = 'Carga masiva de usuarios'`)
    expect(audit.rows[0].n).toBe(1)
  })

  it('CP-IMP-04: volver a cargar la lista con más filas solo agrega los nuevos y no toca los existentes', async () => {
    const first = await importAll([student(1), student(2)])
    const password = first.created[0].password
    // Cambia la contraseña: una nueva carga nunca debe tocarla
    const token = (await t.rpc('login', { p_dni: '72000001', p_password: password })).token
    await t.rpc('change_password', { p_token: token, p_current: password, p_new: 'MiClave2027' })

    const preview = await t.rpc('preview_user_import', {
      p_token: admin, p_file_hash: HASH_A, p_rows: [student(1), student(2), student(3)],
    })
    expect(preview.counts).toMatchObject({ new: 1, same: 2 })
    expect(preview.previousImports[0]).toMatchObject({ fileName: 'lista.csv', created: 2 })

    const second = await importAll([student(1), student(2), student(3)], [], HASH_B)
    expect(second).toMatchObject({ skipped: 2, updated: 0 })
    expect(second.created.map((c: any) => c.dni)).toEqual(['72000003'])
    expect((await t.rpc('login', { p_dni: '72000001', p_password: 'MiClave2027' })).token).toBeTruthy()
  })

  it('CP-IMP-05: las diferencias solo se aplican a los DNI elegidos', async () => {
    await importAll([student(1), student(2)])
    const changed = [student(1, { gradeSection: '4.° B' }), student(2, { gradeSection: '4.° B' })]
    const result = await importAll(changed, ['72000001'], HASH_B)
    expect(result).toMatchObject({ updated: 1, skipped: 1 })
    const users = await t.rpc('list_users', { p_token: admin })
    expect(users.find((u: any) => u.dni === '72000001').gradeSection).toBe('4.° B')
    expect(users.find((u: any) => u.dni === '72000002').gradeSection).toBe('3.° B')
  })

  it('CP-IMP-06: un Administrador existente no se modifica por carga', async () => {
    const result = await importAll([{ line: 2, dni: DNI.greta, nombres: 'Otro', apellidos: 'Nombre', email: 'x@y.pe', role: 'Docente', gradeSection: '' }], [DNI.greta])
    expect(result).toMatchObject({ updated: 0, errors: 1 })
    const me = await t.rpc('me', { p_token: admin })
    expect(me.role).toBe('Administrador')
  })

  it('CP-IMP-07: respeta el límite de usuarios activos del plan y no guarda nada si lo supera', async () => {
    const active = await t.db.query<{ n: number }>(
      `select count(*)::int n from app.users u join app.users g on g.institution_id = u.institution_id
       where g.dni = '${DNI.greta}' and u.status = 'Activo'`)
    await t.db.exec(`update app.licenses set max_users = ${active.rows[0].n + 1}
                     where institution_id = (select institution_id from app.users where dni = '${DNI.greta}')`)
    const preview = await t.rpc('preview_user_import', { p_token: admin, p_rows: [student(1), student(2)] })
    expect(preview.limit.available).toBe(1)
    await t.expectError(importAll([student(1), student(2)]), 'P0001', 'plan permite')
    const users = await t.rpc('list_users', { p_token: admin })
    expect(users.some((u: any) => u.dni === '72000001')).toBe(false)
  })

  it('CP-IMP-08: por partes, con el mismo identificador de carga', async () => {
    const part1 = await t.rpc('import_users', {
      p_token: admin, p_rows: [student(1)], p_file: { name: 'grande.csv', hash: HASH_A, totalRows: 2 }, p_last: false,
    })
    const part2 = await t.rpc('import_users', {
      p_token: admin, p_rows: [student(2)], p_import_id: part1.importId, p_last: true,
    })
    expect(part2.importId).toBe(part1.importId)
    const row = await t.db.query<any>(`select created_count, finished_at from app.user_imports where id = '${part1.importId}'`)
    expect(row.rows[0].created_count).toBe(2)
    expect(row.rows[0].finished_at).not.toBeNull()
    await t.expectError(t.rpc('import_users', {
      p_token: admin, p_rows: [student(3)], p_import_id: part1.importId,
    }), 'PT404')
  })

  it('CP-IMP-09: el formulario acepta estudiantes sin correo, pero exige correo al resto', async () => {
    const created = await t.rpc('create_user', { p_token: admin, p_data: {
      dni: '73000001', nombres: 'Sin', apellidos: 'Correo', email: '', role: 'Estudiante', gradeSection: ' 1.°   A ', password: 'Temporal2026',
    } })
    expect(created).toMatchObject({ email: null, gradeSection: '1.° A' })
    await t.expectError(t.rpc('create_user', { p_token: admin, p_data: {
      dni: '73000002', nombres: 'Doc', apellidos: 'Sin', email: '', role: 'Docente', password: 'Temporal2026',
    } }), 'P0001', 'correo')
    // Al dejar de ser estudiante se borra el grado y se exige el correo
    await t.expectError(t.rpc('update_user', { p_token: admin, p_id: created.id, p_data: {
      dni: '73000001', nombres: 'Sin', apellidos: 'Correo', email: '', role: 'Docente',
    } }), 'P0001', 'correo')
    const updated = await t.rpc('update_user', { p_token: admin, p_id: created.id, p_data: {
      dni: '73000001', nombres: 'Sin', apellidos: 'Correo', email: 'sin@colegio.pe', role: 'Docente', gradeSection: '1.° A',
    } })
    expect(updated).toMatchObject({ role: 'Docente', gradeSection: null })
  })
})

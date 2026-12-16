import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { setupDb, type TestDb } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */

const SCRIPT = readFileSync(new URL('../../../supabase/05_colegio_demo.sql', import.meta.url), 'utf8')
const DEMO_PASSWORD = 'DemoColegio2027'

describe('05_colegio_demo.sql: el colegio original pasa a ser el Colegio Demo', () => {
  let t: TestDb
  let keptAdminId: string

  beforeAll(async () => {
    t = await setupDb()
    // Una cuenta real creada por la plataforma (no @example.com) debe conservarse
    const { rows } = await t.db.query<{ id: string }>(
      `insert into app.users (dni, nombres, apellidos, email, role, password_hash, institution_id)
       values ('45678901', 'Directora', 'Real', 'directora@colegio.pe', 'Administrador',
               extensions.crypt('Directora2027', extensions.gen_salt('bf')), '00000000-0000-4000-b000-000000000001')
       returning id`)
    keptAdminId = rows[0].id
    await t.expectError(t.db.exec(SCRIPT), 'P0001')                     // sin contraseña de las cuentas demo no hace nada
    await t.db.exec(`set eduresuelve.demo_password = '${DEMO_PASSWORD}';\n${SCRIPT}`)
  }, 60_000)

  it('CP-DEMO-01: borra los datos de prueba y las cuentas @example.com; conserva las demás', async () => {
    const { rows } = await t.db.query<any>(`select
      (select count(*)::int from app.incidents where code like 'ER-%') as old_incidents,
      (select count(*)::int from app.actas where number not like 'ACT-DEMO-%') as old_actas,
      (select count(*)::int from app.users where email like '%@example.com' and institution_id is not null) as old_users,
      (select count(*)::int from app.users where id = $1) as kept,
      (select count(*)::int from app.audit_logs a join app.users u on u.id = a.user_id where u.email like '%@example.com') as old_audit`,
    [keptAdminId])
    expect(rows[0]).toEqual({ old_incidents: 0, old_actas: 0, old_users: 0, kept: 1, old_audit: 0 })
  })

  it('CP-DEMO-02: renombra el colegio y numera desde DEMO-2026-0001', async () => {
    const director = await t.rpc('login', { p_dni: '00000106', p_password: DEMO_PASSWORD })
    expect(director.user).toMatchObject({ role: 'Administrador', mustChangePassword: false })
    expect(director.user.institution).toMatchObject({ prefix: 'DEMO', name: 'Colegio Demo EduResuelve' })

    const list = await t.rpc('list_incidents', { p_token: director.token })
    const codes = list.map((i: any) => i.code).sort()
    expect(codes).toHaveLength(15)
    expect(codes[0]).toBe('DEMO-2026-0001')
    expect(codes[14]).toBe('DEMO-2026-0015')
    expect(new Set(list.map((i: any) => i.status))).toEqual(
      new Set(['Nuevo', 'En revisión', 'Asignado', 'En atención', 'Resuelto', 'Cerrado', 'Descartado']))

    // La siguiente incidencia real continúa la numeración
    const next = await t.rpc('create_incident', { p_token: director.token, p_data: {
      title: 'Nueva incidencia en vivo', description: 'Registrada durante la demostración.', category: 'Infraestructura',
      priority: 'Baja', incidentDate: '2026-12-01', location: 'Patio', involvedPeople: '', observations: '' } })
    expect(next.code).toBe('DEMO-2026-0016')
  })

  it('CP-DEMO-03: cada perfil ficticio entra con la contraseña indicada', async () => {
    for (const [dni, role] of [['00000101', 'Estudiante'], ['00000103', 'Docente'], ['00000104', 'Orientador']]) {
      const r = await t.rpc('login', { p_dni: dni, p_password: DEMO_PASSWORD })
      expect(r.user.role).toBe(role)
      expect(r.user.email).toMatch(/@colegio-demo\.example$/)
    }
  })

  it('CP-DEMO-04: los datos son coherentes: actas verificables y controles de integridad sin errores', async () => {
    const director = (await t.rpc('login', { p_dni: '00000106', p_password: DEMO_PASSWORD })).token
    const q = await t.rpc('quality_stats', { p_token: director })
    const errors = q.dataQuality.checks.filter((c: any) => c.severity === 'error' && c.affected > 0)
    expect(errors).toEqual([])
    expect(q.satisfaction.responses).toBeGreaterThan(0)

    const { rows } = await t.db.query<{ verification_code: string; number: string }>(
      `select verification_code, number from app.actas where status = 'Vigente' order by number limit 1`)
    expect(rows[0].number).toMatch(/^ACT-DEMO-2026-\d{4}-\d{2}$/)
    const verified = await t.rpc('verify_acta', { p_code: rows[0].verification_code })
    expect(verified.institution).toBe('Colegio Demo EduResuelve')

    // Auditoría coherente y fechada en el año escolar; los registros inmutables vuelven a protegerse
    const audit = await t.rpc('list_audit', { p_token: director })
    expect(audit.some((a: any) => a.action === 'Carga de datos de demostración')).toBe(true)
    expect(audit.filter((a: any) => a.action === 'Emisión de acta').every((a: any) => a.timestamp < '2026-12-15')).toBe(true)
    await t.expectError(t.db.query(`delete from app.actas where number = $1`, [rows[0].number]), 'PT403')
  })

  it('CP-DEMO-05: ejecutarlo otra vez no hace nada', async () => {
    const before = await t.db.query<{ n: number }>('select count(*)::int n from app.incidents')
    await t.db.exec(`set eduresuelve.demo_password = '${DEMO_PASSWORD}';\n${SCRIPT}`)
    const after = await t.db.query<{ n: number }>('select count(*)::int n from app.incidents')
    expect(after.rows[0].n).toBe(before.rows[0].n)
  })
})

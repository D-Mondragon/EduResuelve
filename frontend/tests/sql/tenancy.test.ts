import { beforeEach, describe, expect, it } from 'vitest'
import { DNI, formalData, PASSWORD, PNG_BASE64, setupDb, USER_ID, validIncident, type TestDb } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */

const PLATFORM_DNI = '79999999'
const B_ADMIN_DNI = '71111111'

const schoolB = {
  prefix: 'sjb',
  name: 'Colegio San Juan Bosco',
  sector: 'Pública',
  codigoModular: '1234567',
  ugel: 'UGEL 05',
  region: 'Lima Metropolitana',
  directorName: 'Rosa Directora',
  admin: { dni: B_ADMIN_DNI, nombres: 'Rosa', apellidos: 'Directora', email: 'rosa@example.com', password: 'Colegio2027' },
  license: { plan: 'Institucional', startsOn: '2026-01-01', endsOn: '2099-12-31', maxUsers: '3', amount: '1200' },
}

describe('Multi-colegio: aislamiento y licencias', () => {
  let t: TestDb
  let platform: string
  let schoolBId: string
  let adminA: string
  let adminB: string
  let adminBId: string

  async function loginDni(dni: string, password: string, institution?: string) {
    const r = await t.rpc('login', { p_dni: dni, p_password: password, ...(institution ? { p_institution: institution } : {}) })
    if (!r?.token) throw new Error(`Login falló para ${dni}: ${r?.error}`)
    return r.token as string
  }

  async function setLicenseEnd(institutionId: string, daysFromToday: number) {
    // "Hoy" en hora de Lima, como app.license_status (en UTC falla de 19:00 a 24:00 en Perú)
    await t.db.query(
      `with d as (select (now() at time zone 'America/Lima')::date + $2::int as day)
       update app.licenses set starts_on = least(starts_on, d.day), ends_on = d.day
       from d where institution_id = $1`, [institutionId, daysFromToday])
  }

  beforeEach(async () => {
    t = await setupDb()
    await t.db.query(`select app.create_platform_user($1, 'Equipo', 'EduResuelve', 'equipo@example.com', 'Plataforma2027')`,
      [PLATFORM_DNI])
    platform = await loginDni(PLATFORM_DNI, 'Plataforma2027')
    const created = await t.rpc('platform_create_institution', { p_token: platform, p_data: schoolB })
    schoolBId = created.id
    adminBId = created.admin.id
    adminA = await t.login('greta')
    adminB = await loginDni(B_ADMIN_DNI, 'Colegio2027')
  })

  it('CP-TEN-01: los datos existentes pertenecen al colegio ER y la sesión informa colegio y licencia', async () => {
    const me = await t.rpc('me', { p_token: adminA })
    expect(me.institution).toMatchObject({ prefix: 'ER', id: '00000000-0000-4000-b000-000000000001' })
    expect(me.license).toMatchObject({ state: 'Activa', writable: true, plan: 'Piloto' })
    const { rows } = await t.db.query<{ n: number }>('select count(*)::int as n from app.incidents where institution_id is null')
    expect(rows[0].n).toBe(0)
  })

  it('CP-TEN-02: alta de colegio por la plataforma, con su Administrador y su licencia', async () => {
    const me = await t.rpc('me', { p_token: adminB })
    expect(me).toMatchObject({ role: 'Administrador', mustChangePassword: true })
    expect(me.institution).toMatchObject({ prefix: 'SJB', name: 'Colegio San Juan Bosco', sector: 'Pública' })
    expect(me.license).toMatchObject({ plan: 'Institucional', maxUsers: 3, writable: true })

    await t.expectError(t.rpc('platform_create_institution', { p_token: platform, p_data: schoolB }), 'P0001', 'prefijo')
    await t.expectError(t.rpc('platform_create_institution', { p_token: adminA, p_data: { ...schoolB, prefix: 'XYZ' } }), 'PT403')
    const list = await t.rpc('platform_list_institutions', { p_token: platform })
    expect(list.map((s: any) => s.prefix)).toEqual(['SJB', 'ER'].sort((a, b) =>
      list.find((s: any) => s.prefix === a).name.localeCompare(list.find((s: any) => s.prefix === b).name)))
    const er = list.find((s: any) => s.prefix === 'ER')
    expect(er.usage.incidents).toBe(5)
    expect(er.usage.activeUsers).toBe(6)
    expect(er).not.toHaveProperty('logo')
  })

  it('CP-TEN-03: numeración correlativa propia por colegio con su prefijo', async () => {
    const a = await t.rpc('create_incident', { p_token: adminA, p_data: validIncident })
    const b1 = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    const b2 = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    expect(a.code).toMatch(/^ER-\d{4}-0006$/)
    expect(b1.code).toMatch(/^SJB-\d{4}-0001$/)
    expect(b2.code).toMatch(/^SJB-\d{4}-0002$/)
  })

  it('CP-TEN-04: un colegio no ve ni modifica incidencias, evidencias ni actas de otro', async () => {
    const b = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    const notFound = (p: Promise<unknown>) => t.expectError(p, 'PT404')

    await notFound(t.rpc('get_incident', { p_token: adminA, p_code: b.code }))
    await notFound(t.rpc('update_incident', { p_token: adminA, p_code: b.code, p_data: validIncident }))
    await notFound(t.rpc('transition_incident', { p_token: adminA, p_code: b.code, p_action: 'review' }))
    await notFound(t.rpc('add_observation', { p_token: adminA, p_code: b.code, p_observation: 'Intromisión' }))
    await notFound(t.rpc('register_formal', { p_token: adminA, p_code: b.code, p_data: formalData }))
    await notFound(t.rpc('evidence_begin', {
      p_token: adminA, p_code: b.code, p_meta: { fileName: 'x.png', mimeType: 'image/png', sizeBytes: 10, sha256: 'a'.repeat(64) } }))
    await notFound(t.rpc('case_save', { p_token: adminA, p_code: b.code, p_kind: 'participant', p_data: {} }))
    await notFound(t.rpc('case_remove', { p_token: adminA, p_code: b.code, p_kind: 'meeting', p_id: 1, p_reason: 'x' }))
    await notFound(t.rpc('acknowledge_director', { p_token: adminA, p_code: b.code }))
    await notFound(t.rpc('submit_survey', { p_token: adminA, p_code: b.code, p_data: {} }))

    // Y al revés: el colegio B no ve ER ni sus actas
    await notFound(t.rpc('get_incident', { p_token: adminB, p_code: 'ER-2026-0004' }))
    await notFound(t.rpc('get_acta', { p_token: adminB, p_number: 'ACT-2026-0004-02' }))
    const { rows } = await t.db.query<{ id: number }>(
      `insert into app.evidences (incident_code, file_name, mime_type, size_bytes, evidence_type, description, uploaded_by, status)
       values ('ER-2026-0001', 'foto.png', 'image/png', 68, 'Imagen', 'Foto', $1, 'Activa') returning id`, [USER_ID.greta])
    await notFound(t.rpc('evidence_download_target', { p_token: adminB, p_id: rows[0].id }))
    await notFound(t.rpc('evidence_void', { p_token: adminB, p_id: rows[0].id, p_reason: 'x' }))
  })

  it('CP-TEN-05: listas, auditoría, reportes y calidad solo muestran el propio colegio', async () => {
    const b = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })

    const listA = await t.rpc('list_incidents', { p_token: adminA })
    expect(listA.every((i: any) => i.code.startsWith('ER-'))).toBe(true)
    const listB = await t.rpc('list_incidents', { p_token: adminB })
    expect(listB.map((i: any) => i.code)).toEqual([b.code])

    const usersB = await t.rpc('list_users', { p_token: adminB })
    expect(usersB.map((u: any) => u.dni)).toEqual([B_ADMIN_DNI])
    const assignableB = await t.rpc('list_assignable_users', { p_token: adminB })
    expect(assignableB.map((u: any) => u.id)).not.toContain(USER_ID.estela)

    const auditB = await t.rpc('list_audit', { p_token: adminB })
    expect(auditB.every((a: any) => a.entityId !== 'ER-2026-0001')).toBe(true)
    expect(auditB.some((a: any) => a.entityId === b.code)).toBe(true)

    const reportB = await t.rpc('report_incidents', { p_token: adminB, p_from: null, p_to: null })
    expect(JSON.stringify(reportB)).not.toContain('ER-2026')
    const qualityB = await t.rpc('quality_stats', { p_token: adminB })
    expect(JSON.stringify(qualityB)).not.toContain('ER-2026')

    // Notificaciones de la nueva incidencia: solo para gestores de B
    const notifA = await t.rpc('list_notifications', { p_token: await t.login('estela') })
    expect(JSON.stringify(notifA)).not.toContain(b.code)
  })

  it('CP-TEN-06: no se puede asignar ni gestionar usuarios de otro colegio', async () => {
    const b = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    await t.rpc('register_formal', { p_token: adminB, p_code: b.code, p_data: formalData })
    await t.rpc('transition_incident', { p_token: adminB, p_code: b.code, p_action: 'review', p_observation: 'Paso' })
    await t.expectError(t.rpc('transition_incident', {
      p_token: adminB, p_code: b.code, p_action: 'assign', p_observation: 'Paso', p_responsible: USER_ID.estela }), 'P0001', 'responsable válido')
    await t.rpc('transition_incident', {
      p_token: adminB, p_code: b.code, p_action: 'assign', p_observation: 'Paso', p_responsible: adminBId })
    await t.db.query('update app.incidents set pending_reassignment = true where code = $1', [b.code])
    await t.expectError(t.rpc('reassign_incident', {
      p_token: adminB, p_code: b.code, p_responsible: USER_ID.estela, p_reason: 'Cambio de responsable' }), 'P0001', 'responsable')

    await t.expectError(t.rpc('set_user_status', { p_token: adminB, p_id: USER_ID.camila, p_status: 'Inactivo' }), 'PT404')
    await t.expectError(t.rpc('reset_user_password', { p_token: adminB, p_id: USER_ID.camila, p_new_password: 'Otra2027abc' }), 'PT404')
    await t.expectError(t.rpc('update_user', {
      p_token: adminB, p_id: USER_ID.camila,
      p_data: { dni: DNI.camila, nombres: 'X', apellidos: 'Y', email: 'x@example.com', role: 'Docente' } }), 'PT404')
    const { rows } = await t.db.query<{ status: string }>('select status from app.users where id = $1', [USER_ID.camila])
    expect(rows[0].status).toBe('Activo')

    // Defensa en profundidad: la base rechaza un responsable de otro colegio aunque una función lo intente
    await t.expectError(t.db.query('update app.incidents set responsible_id = $1 where code = $2', [USER_ID.estela, b.code]),
      'PT403')
  })

  it('CP-TEN-07: el mismo DNI en dos colegios pide el código del colegio al iniciar sesión', async () => {
    await t.rpc('create_user', { p_token: adminB, p_data: {
      dni: DNI.camila, nombres: 'Camila', apellidos: 'Doble', email: 'camila.b@example.com', role: 'Docente',
      password: 'Colegio2027' } })
    const ambiguous = await t.rpc('login', { p_dni: DNI.camila, p_password: PASSWORD })
    expect(ambiguous).toMatchObject({ needsInstitution: true })
    expect(ambiguous.token).toBeUndefined()

    const inA = await t.rpc('login', { p_dni: DNI.camila, p_password: PASSWORD, p_institution: 'er' })
    expect(inA.user.institution.prefix).toBe('ER')
    const inB = await t.rpc('login', { p_dni: DNI.camila, p_password: 'Colegio2027', p_institution: 'SJB' })
    expect(inB.user).toMatchObject({ apellidos: 'Doble' })
    expect(inB.user.institution.prefix).toBe('SJB')
    const wrong = await t.rpc('login', { p_dni: DNI.camila, p_password: 'Colegio2027', p_institution: 'ER' })
    expect(wrong.token).toBeUndefined()
  })

  it('CP-TEN-08: el límite de usuarios del plan', async () => {
    await t.rpc('create_user', { p_token: adminB, p_data: {
      dni: '71111112', nombres: 'Ana', apellidos: 'Uno', email: 'a1@example.com', role: 'Docente', password: 'Colegio2027' } })
    const third = await t.rpc('create_user', { p_token: adminB, p_data: {
      dni: '71111113', nombres: 'Ana', apellidos: 'Dos', email: 'a2@example.com', role: 'Docente', password: 'Colegio2027' } })
    await t.expectError(t.rpc('create_user', { p_token: adminB, p_data: {
      dni: '71111114', nombres: 'Ana', apellidos: 'Tres', email: 'a3@example.com', role: 'Docente', password: 'Colegio2027' } }),
      'P0001', 'hasta 3 usuarios')
    await t.rpc('set_user_status', { p_token: adminB, p_id: third.id, p_status: 'Inactivo' })
    await t.rpc('create_user', { p_token: adminB, p_data: {
      dni: '71111114', nombres: 'Ana', apellidos: 'Tres', email: 'a3@example.com', role: 'Docente', password: 'Colegio2027' } })
    await t.expectError(t.rpc('set_user_status', { p_token: adminB, p_id: third.id, p_status: 'Activo' }), 'P0001', 'hasta 3')
  })

  it('CP-TEN-09: licencia por vencer, en gracia y en solo lectura', async () => {
    await setLicenseEnd(schoolBId, 10)
    expect((await t.rpc('me', { p_token: adminB })).license).toMatchObject({ state: 'Por vencer', writable: true, daysLeft: 10 })

    await setLicenseEnd(schoolBId, -5)
    expect((await t.rpc('me', { p_token: adminB })).license).toMatchObject({ state: 'Gracia', writable: true })
    const b = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })

    await setLicenseEnd(schoolBId, -16)
    expect((await t.rpc('me', { p_token: adminB })).license).toMatchObject({ state: 'Solo lectura', writable: false })
    // Se puede consultar…
    expect((await t.rpc('get_incident', { p_token: adminB, p_code: b.code })).code).toBe(b.code)
    expect(await t.rpc('list_users', { p_token: adminB })).toHaveLength(1)
    // …pero no registrar
    await t.expectError(t.rpc('create_incident', { p_token: adminB, p_data: validIncident }), 'PT403', 'venció')
    await t.expectError(t.rpc('add_observation', { p_token: adminB, p_code: b.code, p_observation: 'x' }), 'PT403')
    await t.expectError(t.rpc('create_user', { p_token: adminB, p_data: {} }), 'PT403')
    // El otro colegio no se ve afectado
    await t.rpc('create_incident', { p_token: adminA, p_data: validIncident })

    // Renovación
    await t.rpc('platform_add_license', { p_token: platform, p_institution: schoolBId, p_data: {
      plan: 'Institucional', startsOn: '2026-01-01', endsOn: '2099-12-31', maxUsers: '', amount: '1500', paymentRef: 'OP-123' } })
    expect((await t.rpc('me', { p_token: adminB })).license).toMatchObject({ state: 'Activa', writable: true, maxUsers: null })
    expect(await t.rpc('platform_list_licenses', { p_token: platform, p_institution: schoolBId })).toHaveLength(2)
  })

  it('CP-TEN-10: un colegio suspendido no puede ingresar; sus datos se conservan', async () => {
    const b = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    await t.expectError(t.rpc('platform_set_status', {
      p_token: platform, p_institution: schoolBId, p_status: 'Suspendida', p_reason: '' }), 'P0001', 'motivo')
    await t.rpc('platform_set_status', { p_token: platform, p_institution: schoolBId, p_status: 'Suspendida', p_reason: 'Falta de pago' })

    await t.expectError(t.rpc('me', { p_token: adminB }), 'PT401')
    const r = await t.rpc('login', { p_dni: B_ADMIN_DNI, p_password: 'Colegio2027' })
    expect(r.error).toContain('suspendido')
    expect((await t.rpc('me', { p_token: adminA })).institution.prefix).toBe('ER')

    await t.rpc('platform_set_status', { p_token: platform, p_institution: schoolBId, p_status: 'Activa', p_reason: '' })
    const again = await loginDni(B_ADMIN_DNI, 'Colegio2027')
    expect((await t.rpc('get_incident', { p_token: again, p_code: b.code })).code).toBe(b.code)
  })

  it('CP-TEN-11: la plataforma no ve incidencias, usuarios ni datos de estudiantes', async () => {
    const forbidden = ['list_users', 'list_audit', 'get_institution']
    for (const fn of forbidden) await t.expectError(t.rpc(fn, { p_token: platform }), 'PT403')
    // Calidad del servicio: cifras de todos los colegios, sin códigos de incidencia
    await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    const quality = await t.rpc('quality_stats', { p_token: platform })
    expect(quality.totals.incidents).toBe(6)
    expect(JSON.stringify(quality)).not.toMatch(/(ER|SJB)-\d{4}-\d{4}/)
    await t.expectError(t.rpc('perf_stats', { p_token: adminA }), 'PT403')
    expect(await t.rpc('list_incidents', { p_token: platform })).toEqual([])
    await t.expectError(t.rpc('get_incident', { p_token: platform, p_code: 'ER-2026-0001' }), 'PT404')
    await t.expectError(t.rpc('get_acta', { p_token: platform, p_number: 'ACT-2026-0004-02' }), 'PT404')
    await t.expectError(t.rpc('create_incident', { p_token: platform, p_data: validIncident }), 'PT403')
    await t.expectError(t.rpc('report_incidents', { p_token: platform, p_from: null, p_to: null }), 'PT403')
    // Y un colegio no administra la plataforma
    await t.expectError(t.rpc('platform_list_institutions', { p_token: adminA }), 'PT403')
    await t.expectError(t.rpc('platform_set_status', {
      p_token: adminB, p_institution: schoolBId, p_status: 'Activa', p_reason: '' }), 'PT403')
  })

  it('CP-TEN-12: Ajustes del colegio y encabezado inmutable en las actas', async () => {
    const before = await t.rpc('verify_acta', { p_code: await verificationCode('ACT-2026-0004-02') })
    expect(before.valid ?? before.status).toBeTruthy()

    await t.expectError(t.rpc('update_institution', { p_token: await t.login('estela'), p_data: {} }), 'PT403')
    await t.expectError(t.rpc('update_institution', { p_token: adminB, p_data: { name: 'X' } }), 'P0001', 'nombre')
    await t.expectError(t.rpc('update_institution', {
      p_token: adminB, p_data: { name: 'Colegio SJB', logo: 'data:image/gif;base64,AAAA' } }), 'P0001', 'escudo')
    const updated = await t.rpc('update_institution', { p_token: adminB, p_data: {
      name: 'I.E. San Juan Bosco', codigoModular: '1234567', directorName: 'Rosa Directora',
      logo: `data:image/png;base64,${PNG_BASE64}` } })
    expect(updated).toMatchObject({ name: 'I.E. San Juan Bosco', prefix: 'SJB', sector: 'Pública' })
    const settings = await t.rpc('get_institution', { p_token: adminB })
    expect(settings.license).toMatchObject({ plan: 'Institucional' })
    expect(settings.activeUsers).toBe(1)

    // Un acta nueva de B lleva el encabezado del colegio y su prefijo en el número
    const b = await t.rpc('create_incident', { p_token: adminB, p_data: validIncident })
    await t.rpc('register_formal', { p_token: adminB, p_code: b.code, p_data: formalData })
    for (const [action, extra] of [['review', {}], ['assign', { p_responsible: adminBId }], ['start', {}]] as const) {
      await t.rpc('transition_incident', { p_token: adminB, p_code: b.code, p_action: action, p_observation: 'Paso', ...extra })
    }
    await t.rpc('resolve_incident', { p_token: adminB, p_code: b.code, p_data: {
      summary: 'Resuelto.', actionsTaken: 'Acciones.', result: 'Resultado.', observations: '', resolutionDate: '2026-10-02' } })
    const detail = await t.rpc('get_incident', { p_token: adminB, p_code: b.code })
    expect(detail.actas[0].number).toBe(`ACT-${b.code}-01`)
    const acta = await t.rpc('get_acta', { p_token: adminB, p_number: detail.actas[0].number })
    expect(acta.content.institution).toMatchObject({ name: 'I.E. San Juan Bosco', codigoModular: '1234567' })
    expect(acta.content.institution.logo).toMatch(/^data:image\/png/)
    const verified = await t.rpc('verify_acta', { p_code: detail.actas[0].verificationCode })
    expect(verified.institution).toBe('I.E. San Juan Bosco')

    // Cambiar el nombre después no altera el acta ya emitida (ni su huella)
    await t.rpc('update_institution', { p_token: adminB, p_data: { name: 'Otro nombre' } })
    const again = await t.rpc('verify_acta', { p_code: detail.actas[0].verificationCode })
    expect(again.institution).toBe('I.E. San Juan Bosco')

    // Las actas antiguas de ER se siguen verificando
    const old = await t.rpc('verify_acta', { p_code: await verificationCode('ACT-2026-0004-02') })
    expect(old).toEqual(before)
  })

  it('CP-TEN-14: la plataforma agrega un Administrador y recupera su acceso, sin ver al resto del personal', async () => {
    const admins = await t.rpc('platform_list_admins', { p_token: platform, p_institution: schoolBId })
    expect(admins.map((u: any) => u.dni)).toEqual([B_ADMIN_DNI])
    // Solo Administradores: el personal de ER (docentes, orientadores) no aparece
    const erAdmins = await t.rpc('platform_list_admins', {
      p_token: platform, p_institution: '00000000-0000-4000-b000-000000000001' })
    expect(erAdmins.every((u: any) => u.role === 'Administrador')).toBe(true)
    expect(erAdmins.map((u: any) => u.id)).not.toContain(USER_ID.estela)

    const second = await t.rpc('platform_create_admin', { p_token: platform, p_institution: schoolBId, p_data: {
      dni: '71111120', nombres: 'Luis', apellidos: 'Subdirector', email: 'Luis@Example.com', password: 'Temporal2027', role: 'Docente' } })
    expect(second).toMatchObject({ role: 'Administrador', email: 'luis@example.com', mustChangePassword: true })
    await t.expectError(t.rpc('platform_create_admin', { p_token: platform, p_institution: schoolBId, p_data: {
      dni: '71111120', nombres: 'X', apellidos: 'Y', email: 'x@example.com', password: 'Temporal2027' } }), 'P0001', 'DNI')
    const luis = await loginDni('71111120', 'Temporal2027')
    expect((await t.rpc('me', { p_token: luis })).institution.prefix).toBe('SJB')

    // Recuperación: nueva clave temporal, se cierran sus sesiones y se desbloquea
    await t.db.query('update app.users set failed_attempts = 5, locked_until = now() + interval \'1 hour\' where id = $1', [adminBId])
    await t.rpc('platform_reset_admin_password', { p_token: platform, p_id: adminBId, p_new_password: 'Recupera2027' })
    await t.expectError(t.rpc('me', { p_token: adminB }), 'PT401')
    expect((await t.rpc('me', { p_token: await loginDni(B_ADMIN_DNI, 'Recupera2027') })).mustChangePassword).toBe(true)

    // Solo Administradores, y solo la plataforma
    await t.expectError(t.rpc('platform_reset_admin_password', {
      p_token: platform, p_id: USER_ID.camila, p_new_password: 'Recupera2027' }), 'PT404')
    await t.expectError(t.rpc('platform_list_admins', { p_token: adminA, p_institution: schoolBId }), 'PT403')
    await t.expectError(t.rpc('platform_create_admin', { p_token: adminA, p_institution: schoolBId, p_data: {} }), 'PT403')
    await t.expectError(t.rpc('platform_reset_admin_password', {
      p_token: adminA, p_id: adminBId, p_new_password: 'Recupera2027' }), 'PT403')

    // Respeta el límite de usuarios del plan (3)
    await t.rpc('platform_create_admin', { p_token: platform, p_institution: schoolBId, p_data: {
      dni: '71111121', nombres: 'Ana', apellidos: 'Tres', email: 'ana3@example.com', password: 'Temporal2027' } })
    await t.expectError(t.rpc('platform_create_admin', { p_token: platform, p_institution: schoolBId, p_data: {
      dni: '71111122', nombres: 'Ana', apellidos: 'Cuatro', email: 'ana4@example.com', password: 'Temporal2027' } }),
      'P0001', 'hasta 3')
  })

  it('CP-TEN-15: la carga masiva solo compara y crea dentro del colegio de quien la hace', async () => {
    // Camila (DNI del colegio A) es nueva para el colegio B; su cuenta en A no se toca
    const rows = [{ line: 2, dni: DNI.camila, nombres: 'Camila', apellidos: 'En B', email: 'cb@example.com', role: 'Docente', gradeSection: '' }]
    const preview = await t.rpc('preview_user_import', { p_token: adminB, p_rows: rows })
    expect(preview.rows[0]).toMatchObject({ status: 'new', current: null })
    const result = await t.rpc('import_users', { p_token: adminB, p_rows: rows, p_update: [DNI.camila],
      p_file: { name: 'b.csv', hash: 'c'.repeat(64), totalRows: 1 } })
    expect(result.created).toHaveLength(1)
    const { rows: inA } = await t.db.query<{ apellidos: string }>('select apellidos from app.users where id = $1', [USER_ID.camila])
    expect(inA[0].apellidos).not.toBe('En B')
    // Una carga de B no se puede continuar desde A, ni se avisa en A de los archivos de B
    await t.expectError(t.rpc('import_users', { p_token: adminA, p_rows: [], p_import_id: result.importId }), 'PT404')
    const fromA = await t.rpc('preview_user_import', { p_token: adminA, p_rows: rows, p_file_hash: 'c'.repeat(64) })
    expect(fromA.previousImports).toEqual([])
    expect(fromA.rows[0].status).toBe('diff')
  })

  it('CP-TEN-13: toda RPC pública está cubierta por estas pruebas o es pública a propósito', async () => {
    const { rows } = await t.db.query<{ name: string }>(
      `select distinct p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' order by 1`)
    // Si agregas una RPC, revisa que filtre por colegio y agrégala aquí con su caso de aislamiento.
    const reviewed = new Set([
      // sesión
      'login', 'logout', 'me', 'change_password',
      // incidencias (can_view / get_incident_for filtran por colegio)
      'list_incidents', 'get_incident', 'create_incident', 'update_incident', 'transition_incident',
      'reassign_incident', 'add_observation', 'resolve_incident', 'close_incident', 'list_assignable_users',
      'evidence_begin', 'evidence_upload_target', 'evidence_download_target', 'evidence_void',
      // servicio de almacenamiento (Worker): exigen la clave del servicio, no una sesión
      'evidence_store_finish', 'evidence_store_discard',
      // usuarios y auditoría
      'list_users', 'create_user', 'update_user', 'set_user_status', 'reset_user_password', 'list_audit',
      'preview_user_import', 'import_users',
      // notificaciones (por usuario)
      'list_notifications', 'mark_notifications_read',
      // actas, encuestas, indicadores
      'get_acta', 'verify_acta', 'submit_survey', 'log_perf', 'perf_stats', 'quality_stats', 'report_incidents',
      // convivencia
      'register_formal', 'update_case', 'acknowledge_director', 'case_save', 'case_remove', 'case_suggestions',
      // colegio y plataforma
      'get_institution', 'update_institution', 'platform_list_institutions', 'platform_create_institution',
      'platform_add_license', 'platform_list_licenses', 'platform_set_status',
      'platform_list_admins', 'platform_create_admin', 'platform_reset_admin_password',
    ])
    expect(rows.map((r) => r.name).filter((n) => !reviewed.has(n))).toEqual([])
  })

  async function verificationCode(number: string) {
    const { rows } = await t.db.query<{ verification_code: string }>(
      'select verification_code from app.actas where number = $1', [number])
    return rows[0].verification_code
  }
})

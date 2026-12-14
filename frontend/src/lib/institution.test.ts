import { describe, expect, it } from 'vitest'
import type { LicenseStatus } from '../types/institution'
import { formatDay, licenseNotice, normalizeSchoolCode } from './institution'

const base: LicenseStatus = {
  state: 'Activa', writable: true, plan: 'Institucional', maxUsers: null,
  startsOn: '2026-03-01', endsOn: '2027-02-28', graceUntil: '2027-03-15', daysLeft: 200,
}

describe('Colegio y licencia', () => {
  it('normaliza el código del colegio', () => {
    expect(normalizeSchoolCode(' sjb-1 ')).toBe('SJB')
    expect(normalizeSchoolCode('abcdefgh')).toBe('ABCDEF')
  })

  it('formatea fechas ISO sin desfase de zona horaria', () => {
    expect(formatDay('2027-02-28')).toBe('28/02/2027')
    expect(formatDay(null)).toBe('—')
  })

  it('avisa según el estado de la licencia', () => {
    expect(licenseNotice(base, true)).toBeNull()
    expect(licenseNotice(null, true)).toBeNull()
    expect(licenseNotice({ ...base, state: 'Por vencer', daysLeft: 1 }, true)?.title).toBe('La licencia vence en 1 día')
    expect(licenseNotice({ ...base, state: 'Por vencer', daysLeft: 0 }, false)?.title).toBe('La licencia vence hoy')
    const grace = licenseNotice({ ...base, state: 'Gracia' }, false)
    expect(grace?.tone).toBe('warning')
    expect(grace?.body).toContain('15/03/2027')
    expect(grace?.body).toContain('Dirección')
    const readOnly = licenseNotice({ ...base, state: 'Solo lectura', writable: false }, true)
    expect(readOnly).toMatchObject({ tone: 'error', title: 'Modo de solo consulta' })
    expect(readOnly?.body).toContain('EduResuelve')
  })
})

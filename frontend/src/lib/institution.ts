import type { LicenseStatus } from '../types/institution'

const SCHOOL_KEY = 'eduresuelve.colegio'

/** Código del colegio recordado en este equipo (solo hace falta si el DNI está en más de un colegio). */
export function rememberedSchool(): string {
  try {
    return localStorage.getItem(SCHOOL_KEY) ?? ''
  } catch {
    return ''
  }
}

export function rememberSchool(prefix: string | null) {
  try {
    if (prefix) localStorage.setItem(SCHOOL_KEY, prefix)
    else localStorage.removeItem(SCHOOL_KEY)
  } catch {
    // Almacenamiento no disponible: se vuelve a pedir el código la próxima vez.
  }
}

export function normalizeSchoolCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6)
}

/** Fecha ISO (AAAA-MM-DD) en formato peruano, sin desfase de zona horaria. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

export interface LicenseNotice {
  tone: 'info' | 'warning' | 'error'
  title: string
  body: string
}

/** Aviso de licencia para el colegio (null si está activa y lejos del vencimiento). */
export function licenseNotice(license: LicenseStatus | null | undefined, isAdmin: boolean): LicenseNotice | null {
  if (!license) return null
  const contact = isAdmin ? ' Comunícate con EduResuelve para renovarla.' : ' Avísale a Dirección.'
  switch (license.state) {
    case 'Por vencer': {
      const days = license.daysLeft ?? 0
      return {
        tone: 'info',
        title: days === 0 ? 'La licencia vence hoy' : `La licencia vence en ${days} ${days === 1 ? 'día' : 'días'}`,
        body: `Vigente hasta el ${formatDay(license.endsOn)}.${isAdmin ? ' Comunícate con EduResuelve para renovarla.' : ''}`,
      }
    }
    case 'Gracia':
      return {
        tone: 'warning',
        title: 'La licencia venció: periodo de gracia',
        body: `Todo sigue funcionando hasta el ${formatDay(license.graceUntil)}. Después, el sistema quedará en modo de solo consulta.${contact}`,
      }
    case 'Solo lectura':
      return {
        tone: 'error',
        title: 'Modo de solo consulta',
        body: `La licencia del colegio no está vigente: puedes consultar la información y descargar las actas, pero no registrar cambios.${contact}`,
      }
    default:
      return null
  }
}

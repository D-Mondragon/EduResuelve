export type LicenseState = 'Activa' | 'Por vencer' | 'Gracia' | 'Solo lectura' | 'Suspendida'
export const licensePlans = ['Piloto', 'Básico', 'Institucional', 'Red'] as const
export type LicensePlan = (typeof licensePlans)[number]
export type InstitutionSector = 'Pública' | 'Privada'

/** Colegio de la sesión (cabecera de la app). */
export interface InstitutionRef {
  id: string
  prefix: string
  name: string
  sector: InstitutionSector
}

/** Estado de la licencia calculado por el servidor (hora de Lima). */
export interface LicenseStatus {
  state: LicenseState
  writable: boolean
  plan: LicensePlan | null
  maxUsers: number | null
  startsOn: string | null
  endsOn: string | null
  graceUntil: string | null
  daysLeft: number | null
}

export interface InstitutionData {
  name: string
  codigoModular: string | null
  ruc: string | null
  ugel: string
  region: string
  address: string
  directorName: string
}

export interface Institution extends InstitutionRef, InstitutionData {
  logo: string | null
  status: 'Activa' | 'Suspendida'
  statusReason: string
  createdAt: string
  updatedAt: string
}

/** Ajustes del colegio (Administrador). */
export interface InstitutionSettings extends Institution {
  license: LicenseStatus
  activeUsers: number
  licenses: { plan: LicensePlan; maxUsers: number | null; startsOn: string; endsOn: string }[]
}

export type InstitutionFormData = { [K in keyof InstitutionData]: string } & { logo: string }

export interface License {
  id: number
  plan: LicensePlan
  maxUsers: number | null
  startsOn: string
  endsOn: string
  amount: number
  paymentRef: string
  notes: string
  createdAt: string
}

export interface LicenseFormData {
  plan: LicensePlan
  startsOn: string
  endsOn: string
  maxUsers: string
  amount: string
  paymentRef: string
  notes: string
}

/** Colegio visto desde la plataforma: solo datos institucionales y cifras de uso. */
export interface PlatformInstitution extends Omit<Institution, 'logo'> {
  hasLogo: boolean
  license: LicenseStatus
  usage: { activeUsers: number; incidents: number; incidentsLast30Days: number; lastActivityAt: string | null }
}

export interface NewInstitutionData extends InstitutionFormData {
  prefix: string
  sector: InstitutionSector
  admin: { dni: string; nombres: string; apellidos: string; email: string; password: string }
  license: LicenseFormData
}

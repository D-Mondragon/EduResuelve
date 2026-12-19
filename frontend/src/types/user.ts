import type { InstitutionRef, LicenseStatus } from './institution'

/** Roles dentro de un colegio (los que asigna su Administrador). */
export const userRoles = ['Estudiante', 'Docente', 'Orientador', 'Administrador'] as const
export type SchoolRole = (typeof userRoles)[number]
/** Plataforma: equipo de EduResuelve; administra colegios y licencias, nunca ve incidencias. */
export type UserRole = SchoolRole | 'Plataforma'

/** Roles que pueden ser responsables de una incidencia (RN-004). */
export const responsibleRoles: readonly UserRole[] = ['Docente', 'Orientador', 'Administrador']

/** Roles que gestionan el flujo completo: revisar, asignar, cerrar. */
export const managerRoles: readonly UserRole[] = ['Orientador', 'Administrador']

export type UserStatus = 'Activo' | 'Inactivo'

export interface User {
  id: string
  code: string
  dni: string
  nombres: string
  apellidos: string
  fullName: string
  /** Opcional solo para estudiantes. */
  email: string | null
  role: UserRole
  /** Grado y sección (solo estudiantes), p. ej. "3.° B". */
  gradeSection: string | null
  status: UserStatus
  mustChangePassword: boolean
  lastLoginAt: string | null
  createdAt: string
  /** Solo en la sesión (login, me): colegio y estado de su licencia; null para la plataforma. */
  institution?: InstitutionRef | null
  license?: LicenseStatus | null
}

export interface ManagedUser extends User {
  role: SchoolRole
  activeAssignments: number
  isLocked: boolean
}

export interface UserRef {
  id: string
  fullName: string
  role: UserRole
  email: string | null
  status: UserStatus
}

export interface UserFormData {
  dni: string
  nombres: string
  apellidos: string
  email: string
  role: SchoolRole
  gradeSection: string
  password?: string
}

export type ImportRowStatus = 'new' | 'same' | 'diff' | 'error'
export type ImportField = 'nombres' | 'apellidos' | 'email' | 'role' | 'gradeSection'

export interface ImportPreviewRow {
  line: number
  dni: string
  nombres: string
  apellidos: string
  email: string | null
  role: string
  gradeSection: string | null
  status: ImportRowStatus
  errors: string[]
  changes: ImportField[]
  current: {
    nombres: string
    apellidos: string
    email: string | null
    role: SchoolRole
    gradeSection: string | null
    status: UserStatus
  } | null
}

export interface ImportPreview {
  rows: ImportPreviewRow[]
  counts: Record<ImportRowStatus, number>
  limit: { maxUsers: number | null; active: number; available: number | null }
  previousImports: Array<{ fileName: string; createdAt: string; by: string; created: number; updated: number }>
}

export interface ImportCreatedUser {
  line: number
  dni: string
  fullName: string
  role: SchoolRole
  gradeSection: string | null
  password: string
}

export interface ImportResult {
  importId: string
  created: ImportCreatedUser[]
  updated: number
  skipped: number
  errors: number
}

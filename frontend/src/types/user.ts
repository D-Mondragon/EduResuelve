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
  email: string
  role: UserRole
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
  email: string
  status: UserStatus
}

export interface UserFormData {
  dni: string
  nombres: string
  apellidos: string
  email: string
  role: SchoolRole
  password?: string
}

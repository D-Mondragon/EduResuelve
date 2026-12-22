import type { ActaMeta } from './acta'
import type { FormalFormData, IncidentCase, Regime, Severity } from './case'
import type { UserRef } from './user'

export const incidentStatuses = [
  'Nuevo',
  'En revisión',
  'Asignado',
  'En atención',
  'Resuelto',
  'Cerrado',
  'Descartado',
] as const
export type IncidentStatus = (typeof incidentStatuses)[number]

export const incidentPriorities = ['Baja', 'Media', 'Alta', 'Crítica'] as const
export type IncidentPriority = (typeof incidentPriorities)[number]

export const incidentCategories = [
  'Convivencia',
  'Académica',
  'Infraestructura',
  'Orientación',
  'Administrativa',
] as const
export type IncidentCategory = (typeof incidentCategories)[number]

/** Ayuda para elegir la categoría al reportar (lenguaje sencillo, pensado también para estudiantes). */
export const categoryHelp: Record<IncidentCategory, string> = {
  Convivencia:
    'Cuando alguien hace daño, molesta, amenaza o excluye a otra persona, en el colegio o por internet. Ej.: insultos, golpes, burlas en redes, discriminación.',
  Académica: 'Clases, notas, tareas o evaluaciones. Ej.: una nota mal registrada o un examen que no se pudo rendir.',
  Infraestructura:
    'El local, los muebles o los equipos. Ej.: una carpeta rota, un baño sin agua o una computadora malograda. Si alguien lo dañó a propósito para hacer daño a otra persona, elige Convivencia.',
  Orientación:
    'Cómo se siente un estudiante cuando nadie le está haciendo daño. Ej.: tristeza, ansiedad, problemas en casa o ganas de dejar el colegio. Si se siente así porque lo molestan, elige Convivencia.',
  Administrativa: 'Trámites y papeles. Ej.: constancias, certificados, matrícula, carné u horarios.',
}

export const evidenceTypes = ['Documento', 'Imagen', 'Captura de pantalla', 'Informe', 'Otro'] as const
export type EvidenceType = (typeof evidenceTypes)[number]

/** Acciones que el backend autoriza para el usuario actual (RN-010). */
export type IncidentAction =
  | 'edit'
  | 'review'
  | 'assign'
  | 'discard'
  | 'start'
  | 'resolve'
  | 'reassign'
  | 'close'
  | 'reopen'
  | 'observe'
  | 'evidence'
  | 'survey'
  | 'formal'
  | 'case'
  | 'acknowledge'

export type TransitionAction = 'review' | 'assign' | 'start' | 'discard' | 'reopen'

export interface IncidentSummary {
  code: string
  title: string
  category: IncidentCategory
  priority: IncidentPriority
  status: IncidentStatus
  incidentDate: string
  location: string
  registeredAt: string
  updatedAt: string
  pendingReassignment: boolean
  reporter: UserRef | null
  responsible: UserRef | null
  allowedActions: IncidentAction[]
  /** Solo para el personal: indicadores del caso de convivencia. */
  regime?: Regime
  severity?: Severity | null
  formalRegistered?: boolean
  directorPending?: boolean
}

export type FollowUpKind =
  | 'Registro'
  | 'Cambio de estado'
  | 'Asignación'
  | 'Reasignación'
  | 'Edición'
  | 'Observación'
  | 'Evidencia'
  | 'Registro formal'
  | 'Convivencia'

export interface FollowUp {
  id: number
  kind: FollowUpKind
  previousStatus: IncidentStatus | null
  newStatus: IncidentStatus | null
  observation: string
  reason: string | null
  responsible: UserRef | null
  user: UserRef | null
  createdAt: string
}

export interface Evidence {
  id: number
  fileName: string
  mimeType: string
  sizeBytes: number
  originalSizeBytes: number
  compressed: boolean
  evidenceType: EvidenceType
  description: string
  status: 'Activa' | 'Anulada'
  voidReason: string | null
  voidedAt: string | null
  voidedBy: UserRef | null
  uploadedBy: UserRef | null
  uploadedAt: string
  /** Huella SHA-256 del archivo guardado (verificada por el almacenamiento al subirlo). */
  sha256: string | null
  canVoid: boolean
}

export interface Resolution {
  summary: string
  actionsTaken: string
  result: string
  observations: string
  resolutionDate: string
  registeredBy: UserRef | null
  registeredAt: string
}

export interface Closure {
  observations: string
  closedBy: UserRef | null
  closedAt: string
}

export interface IncidentDetail extends IncidentSummary {
  description: string
  involvedPeople: string
  observations: string
  followUps: FollowUp[]
  evidences: Evidence[]
  resolution: Resolution | null
  closure: Closure | null
  /** Actas de resolución emitidas, de la más reciente a la más antigua (RN-011). */
  actas: ActaMeta[]
  /** Encuesta del cierre vigente (RN-012); null si no corresponde o no puedes verla. */
  survey: SurveyInfo | null
  /** Registro formal y caso de convivencia; null para estudiantes (D.S. 021-2026-MINEDU). */
  case: IncidentCase | null
}

export const surveyResolvedOptions = ['Sí', 'Parcialmente', 'No'] as const
export type SurveyResolved = (typeof surveyResolvedOptions)[number]

export interface SurveyResponse {
  rating: number
  resolved: SurveyResolved
  speedRating: number
  comment: string
  createdAt: string
  user: UserRef | null
}

export interface SurveyInfo {
  status: 'Pendiente' | 'Respondida' | 'No aplica'
  response: SurveyResponse | null
}

export interface SurveyFormData {
  rating: number | null
  resolved: SurveyResolved | ''
  speedRating: number | null
  comment: string
}

export interface IncidentFormData {
  title: string
  description: string
  category: IncidentCategory | ''
  priority: IncidentPriority | ''
  incidentDate: string
  location: string
  involvedPeople: string
  /** Registro formal en el mismo paso: solo cuando registra el personal. */
  formal?: FormalFormData
}

export interface ResolutionFormData {
  summary: string
  actionsTaken: string
  result: string
  observations: string
  resolutionDate: string
}

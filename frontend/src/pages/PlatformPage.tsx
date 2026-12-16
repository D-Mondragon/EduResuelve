import { Ban, Building2, CalendarPlus, History, KeyRound, Play, Plus, RefreshCw, UserCog, UserPlus, Users } from 'lucide-react'
import { useCallback, useState, type FormEvent, type ReactNode } from 'react'
import { LicenseBadge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Alert, Card, EmptyState, ErrorState, LoadingState, PageHeader, StatCard } from '../components/ui/Feedback'
import { Field, Input, Select, Textarea } from '../components/ui/Field'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/toast/toastContext'
import { useAsync } from '../hooks/useAsync'
import { api, ApiError } from '../lib/api'
import { formatDateTime, todayInLima } from '../lib/format'
import { formatDay, normalizeSchoolCode } from '../lib/institution'
import { generateTemporaryPassword } from '../lib/validation'
import {
  licensePlans,
  type InstitutionSector,
  type License,
  type LicenseFormData,
  type NewInstitutionData,
  type PlatformInstitution,
} from '../types/institution'
import type { User } from '../types/user'

/** Fecha ISO desplazada en años y días (UTC, sin desfase de zona horaria). */
function shiftDate(iso: string, years: number, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(y + years, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}

/** Un año de vigencia: del 01/03/2027 al 29/02/2028 (o 28/02). */
function addYears(iso: string, years: number): string {
  return shiftDate(iso, years, -1)
}

function emptyLicense(startsOn = todayInLima()): LicenseFormData {
  return { plan: 'Institucional', startsOn, endsOn: addYears(startsOn, 1), maxUsers: '', amount: '', paymentRef: '', notes: '' }
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function LicenseFields({ value, onChange }: { value: LicenseFormData; onChange: (next: LicenseFormData) => void }) {
  const set = <K extends keyof LicenseFormData>(key: K, v: LicenseFormData[K]) => onChange({ ...value, [key]: v })
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field id="lic-plan" label="Plan" required>
        <Select onChange={(e) => set('plan', e.target.value as LicenseFormData['plan'])} value={value.plan}>
          {licensePlans.map((plan) => (
            <option key={plan}>{plan}</option>
          ))}
        </Select>
      </Field>
      <Field hint="Vacío: sin límite." id="lic-users" label="Usuarios activos (máximo)">
        <Input inputMode="numeric" onChange={(e) => set('maxUsers', e.target.value.replace(/\D/g, '').slice(0, 6))} value={value.maxUsers} />
      </Field>
      <Field id="lic-start" label="Inicio" required>
        <Input onChange={(e) => set('startsOn', e.target.value)} type="date" value={value.startsOn} />
      </Field>
      <Field id="lic-end" label="Fin" required>
        <Input onChange={(e) => set('endsOn', e.target.value)} type="date" value={value.endsOn} />
      </Field>
      <Field id="lic-amount" label="Monto (S/)">
        <Input inputMode="decimal" onChange={(e) => set('amount', e.target.value.replace(/[^\d.]/g, ''))} value={value.amount} />
      </Field>
      <Field id="lic-ref" label="Referencia de pago">
        <Input maxLength={120} onChange={(e) => set('paymentRef', e.target.value)} placeholder="N.º de operación o factura" value={value.paymentRef} />
      </Field>
      <Field className="sm:col-span-2" id="lic-notes" label="Notas">
        <Textarea maxLength={500} onChange={(e) => set('notes', e.target.value)} rows={2} value={value.notes} />
      </Field>
    </div>
  )
}

function FormModal({
  open,
  title,
  description,
  onClose,
  onSubmit,
  submitLabel,
  error,
  saving,
  size,
  children,
}: {
  open: boolean
  title: string
  description?: string
  onClose: () => void
  onSubmit: () => Promise<void>
  submitLabel: string
  error: string
  saving: boolean
  size?: 'md' | 'lg' | 'xl'
  children: ReactNode
}) {
  const formId = `form-${title.replace(/\W+/g, '-')}`
  return (
    <Modal
      description={description}
      footer={
        <>
          <Button onClick={onClose} variant="secondary">
            Cancelar
          </Button>
          <Button form={formId} loading={saving} type="submit">
            {submitLabel}
          </Button>
        </>
      }
      onClose={onClose}
      open={open}
      size={size}
      title={title}
    >
      <form
        className="space-y-4"
        id={formId}
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          void onSubmit()
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        {children}
      </form>
    </Modal>
  )
}

function NewInstitutionModal({ onClose, onCreated }: { onClose: () => void; onCreated: (password: string) => void }) {
  const [values, setValues] = useState<NewInstitutionData>(() => ({
    prefix: '',
    name: '',
    sector: 'Privada',
    codigoModular: '',
    ruc: '',
    ugel: '',
    region: '',
    address: '',
    directorName: '',
    logo: '',
    admin: { dni: '', nombres: '', apellidos: '', email: '', password: generateTemporaryPassword() },
    license: emptyLicense(),
  }))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof NewInstitutionData>(key: K, v: NewInstitutionData[K]) => setValues((c) => ({ ...c, [key]: v }))
  const setAdmin = (key: keyof NewInstitutionData['admin'], v: string) =>
    setValues((c) => ({ ...c, admin: { ...c.admin, [key]: v } }))

  async function submit() {
    setError('')
    setSaving(true)
    try {
      await api.platformCreateInstitution(values)
      onCreated(values.admin.password)
    } catch (e) {
      setError(errorMessage(e, 'No se pudo registrar el colegio.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormModal error={error} onClose={onClose} onSubmit={submit} open saving={saving} size="xl" submitLabel="Registrar colegio" title="Nuevo colegio">
      <fieldset className="grid gap-4 sm:grid-cols-[8rem_minmax(0,1fr)_10rem]">
        <legend className="mb-2 text-sm font-semibold text-ink">Colegio</legend>
        <Field hint="2 a 6 letras. No se puede cambiar." id="new-prefix" label="Código del colegio" required>
          <Input
            className="font-mono uppercase"
            onChange={(e) => set('prefix', normalizeSchoolCode(e.target.value))}
            placeholder="SJB"
            value={values.prefix}
          />
        </Field>
        <Field id="new-name" label="Nombre del colegio" required>
          <Input maxLength={160} onChange={(e) => set('name', e.target.value)} value={values.name} />
        </Field>
        <Field id="new-sector" label="Gestión" required>
          <Select onChange={(e) => set('sector', e.target.value as InstitutionSector)} value={values.sector}>
            <option>Privada</option>
            <option>Pública</option>
          </Select>
        </Field>
        <Field id="new-cm" label="Código modular">
          <Input
            inputMode="numeric"
            onChange={(e) => set('codigoModular', e.target.value.replace(/\D/g, '').slice(0, 7))}
            value={values.codigoModular}
          />
        </Field>
        <Field id="new-ugel" label="UGEL">
          <Input maxLength={120} onChange={(e) => set('ugel', e.target.value)} value={values.ugel} />
        </Field>
        <Field id="new-region" label="Región">
          <Input maxLength={60} onChange={(e) => set('region', e.target.value)} value={values.region} />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold text-ink">Administrador del colegio (Dirección)</legend>
        <Field id="new-adm-dni" label="DNI" required>
          <Input inputMode="numeric" onChange={(e) => setAdmin('dni', e.target.value.replace(/\D/g, '').slice(0, 8))} value={values.admin.dni} />
        </Field>
        <Field id="new-adm-email" label="Correo" required>
          <Input onChange={(e) => setAdmin('email', e.target.value)} type="email" value={values.admin.email} />
        </Field>
        <Field id="new-adm-nombres" label="Nombres" required>
          <Input onChange={(e) => setAdmin('nombres', e.target.value)} value={values.admin.nombres} />
        </Field>
        <Field id="new-adm-apellidos" label="Apellidos" required>
          <Input onChange={(e) => setAdmin('apellidos', e.target.value)} value={values.admin.apellidos} />
        </Field>
        <Field
          className="sm:col-span-2"
          hint="Contraseña temporal: deberá cambiarla en su primer ingreso. Entrégala por un canal privado."
          id="new-adm-password"
          label="Contraseña temporal"
          required
        >
          <Input className="font-mono" onChange={(e) => setAdmin('password', e.target.value)} value={values.admin.password} />
        </Field>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-ink">Licencia inicial</legend>
        <LicenseFields onChange={(license) => set('license', license)} value={values.license} />
      </fieldset>
    </FormModal>
  )
}

function LicenseModal({ school, onClose, onSaved }: { school: PlatformInstitution; onClose: () => void; onSaved: () => void }) {
  const current = school.license
  // Renovación: empieza al día siguiente del fin vigente (o hoy, si ya venció)
  const [value, setValue] = useState<LicenseFormData>(() => {
    const today = todayInLima()
    const start = current.endsOn && current.endsOn >= today ? shiftDate(current.endsOn, 0, 1) : today
    return { ...emptyLicense(start), plan: current.plan ?? 'Institucional', maxUsers: current.maxUsers ? String(current.maxUsers) : '' }
  })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const { notify } = useToast()

  async function submit() {
    setError('')
    setSaving(true)
    try {
      await api.platformAddLicense(school.id, value)
      notify(`Licencia registrada para ${school.name}.`, 'success')
      onSaved()
    } catch (e) {
      setError(errorMessage(e, 'No se pudo registrar la licencia.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormModal
      description={`${school.name} · vigente hasta el ${formatDay(current.endsOn)}`}
      error={error}
      onClose={onClose}
      onSubmit={submit}
      open
      saving={saving}
      size="lg"
      submitLabel="Registrar licencia"
      title="Renovar o cambiar plan"
    >
      <LicenseFields onChange={setValue} value={value} />
    </FormModal>
  )
}

function StatusModal({ school, onClose, onSaved }: { school: PlatformInstitution; onClose: () => void; onSaved: () => void }) {
  const suspending = school.status === 'Activa'
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const { notify } = useToast()

  async function submit() {
    setError('')
    setSaving(true)
    try {
      await api.platformSetStatus(school.id, suspending ? 'Suspendida' : 'Activa', reason)
      notify(suspending ? `${school.name} quedó suspendido.` : `${school.name} fue reactivado.`, 'success')
      onSaved()
    } catch (e) {
      setError(errorMessage(e, 'No se pudo cambiar el estado.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormModal
      description={school.name}
      error={error}
      onClose={onClose}
      onSubmit={submit}
      open
      saving={saving}
      submitLabel={suspending ? 'Suspender acceso' : 'Reactivar acceso'}
      title={suspending ? 'Suspender colegio' : 'Reactivar colegio'}
    >
      {suspending ? (
        <>
          <Alert tone="warning">
            Nadie del colegio podrá ingresar y se cerrarán las sesiones abiertas. Los datos y las actas se conservan, y la
            verificación pública de actas sigue funcionando.
          </Alert>
          <Field id="status-reason" label="Motivo" required>
            <Textarea maxLength={300} onChange={(e) => setReason(e.target.value)} rows={3} value={reason} />
          </Field>
        </>
      ) : (
        <p className="text-sm text-ink-2">El colegio podrá volver a ingresar de inmediato.</p>
      )}
    </FormModal>
  )
}

function HistoryModal({ school, onClose }: { school: PlatformInstitution; onClose: () => void }) {
  const load = useCallback(() => api.platformLicenses(school.id), [school.id])
  const { data, error, loading } = useAsync<License[]>(load)
  return (
    <Modal description={school.name} onClose={onClose} open size="lg" title="Historial de licencias">
      {loading && <LoadingState />}
      {error && <ErrorState error={error} />}
      {data && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="py-2 pr-3">Plan</th>
                <th className="py-2 pr-3">Vigencia</th>
                <th className="py-2 pr-3">Usuarios</th>
                <th className="py-2 pr-3 text-right">Monto</th>
                <th className="py-2">Referencia</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.map((l) => (
                <tr key={l.id}>
                  <td className="py-2 pr-3 font-medium text-ink">{l.plan}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {formatDay(l.startsOn)} – {formatDay(l.endsOn)}
                  </td>
                  <td className="py-2 pr-3">{l.maxUsers ?? 'Sin límite'}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">S/ {Number(l.amount).toFixed(2)}</td>
                  <td className="py-2 text-muted">{l.paymentRef || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}

type AdminForm = NewInstitutionData['admin']

function emptyAdmin(): AdminForm {
  return { dni: '', nombres: '', apellidos: '', email: '', password: generateTemporaryPassword() }
}

/** Administradores (Dirección) de un colegio: alta y recuperación del acceso. */
function AdminsModal({ school, onClose, onChanged }: { school: PlatformInstitution; onClose: () => void; onChanged: () => void }) {
  const load = useCallback(() => api.platformAdmins(school.id), [school.id])
  const { data, error, loading, reload } = useAsync<User[]>(load)
  const [form, setForm] = useState<AdminForm | null>(null)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState<string | null>(null)
  // Contraseña temporal recién creada o restablecida, para entregarla al Administrador
  const [issued, setIssued] = useState<{ name: string; dni: string; password: string } | null>(null)
  const { notify } = useToast()
  const set = (key: keyof AdminForm, v: string) => setForm((c) => (c ? { ...c, [key]: v } : c))

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form) return
    setFormError('')
    setSaving(true)
    try {
      const admin = await api.platformCreateAdmin(school.id, form)
      setIssued({ name: admin.fullName, dni: admin.dni, password: form.password })
      setForm(null)
      void reload(true)
      onChanged()
    } catch (e) {
      setFormError(errorMessage(e, 'No se pudo crear el Administrador.'))
    } finally {
      setSaving(false)
    }
  }

  async function reset(admin: User) {
    const password = generateTemporaryPassword()
    setResetting(admin.id)
    try {
      await api.platformResetAdminPassword(admin.id, password)
      setIssued({ name: admin.fullName, dni: admin.dni, password })
    } catch (e) {
      notify(errorMessage(e, 'No se pudo restablecer la contraseña.'), 'error')
    } finally {
      setResetting(null)
    }
  }

  return (
    <Modal description={`${school.name} · código ${school.prefix}`} onClose={onClose} open size="lg" title="Administradores del colegio">
      <div className="space-y-4">
        <p className="text-sm text-ink-2">
          Cuentas de Dirección del colegio. Desde aquí puedes darle acceso a un colegio o recuperarlo si su Administrador
          olvidó la contraseña. El resto del personal lo gestiona el propio colegio.
        </p>

        {issued && (
          <Alert tone="success">
            <p>
              Entrega a <strong>{issued.name}</strong> (DNI {issued.dni}, colegio <span className="font-mono">{school.prefix}</span>)
              esta contraseña temporal por un canal privado. Deberá cambiarla al ingresar.
            </p>
            <p className="mt-2 rounded-lg bg-surface px-3 py-2 text-center font-mono text-lg text-ink">{issued.password}</p>
          </Alert>
        )}

        {loading && <LoadingState />}
        {error && <ErrorState error={error} />}
        {data &&
          (data.length === 0 ? (
            <Alert tone="warning">Este colegio no tiene Administradores. Crea uno para que pueda ingresar.</Alert>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {data.map((a) => (
                <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" key={a.id}>
                  <div className="min-w-0">
                    <p className="font-medium text-ink">
                      {a.fullName}{' '}
                      <span className={a.status === 'Activo' ? 'text-xs text-emerald-700 dark:text-emerald-400' : 'text-xs text-muted'}>
                        · {a.status}
                      </span>
                    </p>
                    <p className="text-xs text-muted">
                      DNI {a.dni} · {a.email} · último ingreso {a.lastLoginAt ? formatDateTime(a.lastLoginAt) : 'nunca'}
                    </p>
                  </div>
                  {a.status === 'Activo' && (
                    <Button
                      icon={KeyRound}
                      loading={resetting === a.id}
                      onClick={() => void reset(a)}
                      size="sm"
                      variant="secondary"
                    >
                      Restablecer contraseña
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ))}

        {form ? (
          <form className="space-y-4 rounded-lg border border-line p-4" noValidate onSubmit={(e) => void create(e)}>
            <p className="text-sm font-semibold text-ink">Nuevo Administrador</p>
            {formError && <Alert tone="error">{formError}</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="adm-dni" label="DNI" required>
                <Input inputMode="numeric" onChange={(e) => set('dni', e.target.value.replace(/\D/g, '').slice(0, 8))} value={form.dni} />
              </Field>
              <Field id="adm-email" label="Correo" required>
                <Input onChange={(e) => set('email', e.target.value)} type="email" value={form.email} />
              </Field>
              <Field id="adm-nombres" label="Nombres" required>
                <Input onChange={(e) => set('nombres', e.target.value)} value={form.nombres} />
              </Field>
              <Field id="adm-apellidos" label="Apellidos" required>
                <Input onChange={(e) => set('apellidos', e.target.value)} value={form.apellidos} />
              </Field>
              <Field className="sm:col-span-2" hint="Deberá cambiarla en su primer ingreso." id="adm-password" label="Contraseña temporal" required>
                <Input className="font-mono" onChange={(e) => set('password', e.target.value)} value={form.password} />
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setForm(null)} variant="secondary">
                Cancelar
              </Button>
              <Button loading={saving} type="submit">
                Crear Administrador
              </Button>
            </div>
          </form>
        ) : (
          <Button
            icon={UserPlus}
            onClick={() => {
              setFormError('')
              setForm(emptyAdmin())
            }}
          >
            Agregar Administrador
          </Button>
        )}
      </div>
    </Modal>
  )
}

type Dialog =
  | { kind: 'new' }
  | { kind: 'license' | 'status' | 'history' | 'admins'; school: PlatformInstitution }
  | { kind: 'created'; password: string }
  | null

function PlatformPage() {
  const load = useCallback(() => api.platformInstitutions(), [])
  const { data, error, loading, refreshing, reload } = useAsync(load)
  const [dialog, setDialog] = useState<Dialog>(null)

  const close = () => setDialog(null)
  const saved = () => {
    setDialog(null)
    void reload(true)
  }

  if (loading && !data) return <LoadingState />
  if (error || !data) return <ErrorState error={error ?? new Error('Sin datos')} onRetry={() => void reload()} />

  const attention = data.filter((s) => s.license.state !== 'Activa').length
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <>
            <Button icon={RefreshCw} loading={refreshing} onClick={() => void reload(true)} variant="secondary">
              Actualizar
            </Button>
            <Button icon={Plus} onClick={() => setDialog({ kind: 'new' })}>
              Nuevo colegio
            </Button>
          </>
        }
        description="Colegios, licencias y uso del servicio. Por privacidad, aquí no se muestran incidencias ni datos de estudiantes."
        icon={Building2}
        title="Colegios y licencias"
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard icon={Building2} label="Colegios" value={data.length} />
        <StatCard icon={CalendarPlus} label="Requieren atención" value={attention} />
        <StatCard
          icon={Users}
          label="Usuarios activos"
          value={data.reduce((sum, s) => sum + s.usage.activeUsers, 0)}
        />
      </div>

      {data.length === 0 ? (
        <EmptyState description="Registra el primer colegio con su Administrador y su licencia." icon={Building2} title="Aún no hay colegios" />
      ) : (
        <Card label="Colegios">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-left text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-5 py-3">Colegio</th>
                  <th className="px-3 py-3">Licencia</th>
                  <th className="px-3 py-3">Vence</th>
                  <th className="px-3 py-3 text-right">Usuarios</th>
                  <th className="px-3 py-3 text-right">Incidencias</th>
                  <th className="px-3 py-3">Última actividad</th>
                  <th className="px-5 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.map((s) => (
                  <tr className="align-top" key={s.id}>
                    <td className="px-5 py-3">
                      <p className="font-medium text-ink">{s.name}</p>
                      <p className="text-xs text-muted">
                        <span className="font-mono">{s.prefix}</span> · {s.sector}
                        {s.codigoModular && ` · CM ${s.codigoModular}`}
                      </p>
                      {s.status === 'Suspendida' && s.statusReason && (
                        <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">Suspendido: {s.statusReason}</p>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <LicenseBadge state={s.license.state} />
                      <p className="mt-1 text-xs text-muted">{s.license.plan ?? 'Sin licencia'}</p>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">{formatDay(s.license.endsOn)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {s.usage.activeUsers}
                      {s.license.maxUsers ? <span className="text-muted"> / {s.license.maxUsers}</span> : null}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {s.usage.incidents}
                      <p className="text-xs text-muted">{s.usage.incidentsLast30Days} en 30 días</p>
                    </td>
                    <td className="px-3 py-3 text-muted">{s.usage.lastActivityAt ? formatDateTime(s.usage.lastActivityAt) : '—'}</td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <Button icon={CalendarPlus} onClick={() => setDialog({ kind: 'license', school: s })} size="sm" variant="secondary">
                          Renovar
                        </Button>
                        <Button
                          aria-label={`Administradores de ${s.name}`}
                          icon={UserCog}
                          onClick={() => setDialog({ kind: 'admins', school: s })}
                          size="sm"
                          title="Administradores"
                          variant="ghost"
                        />
                        <Button
                          aria-label={`Historial de licencias de ${s.name}`}
                          icon={History}
                          onClick={() => setDialog({ kind: 'history', school: s })}
                          size="sm"
                          variant="ghost"
                        />
                        <Button
                          aria-label={s.status === 'Activa' ? `Suspender ${s.name}` : `Reactivar ${s.name}`}
                          icon={s.status === 'Activa' ? Ban : Play}
                          onClick={() => setDialog({ kind: 'status', school: s })}
                          size="sm"
                          variant={s.status === 'Activa' ? 'ghost' : 'primary'}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {dialog?.kind === 'new' && (
        <NewInstitutionModal
          onClose={close}
          onCreated={(password) => {
            setDialog({ kind: 'created', password })
            void reload(true)
          }}
        />
      )}
      {dialog?.kind === 'created' && (
        <Modal
          footer={<Button onClick={close}>Entendido</Button>}
          onClose={close}
          open
          title="Colegio registrado"
        >
          <p className="text-sm leading-6 text-ink-2">
            Entrega al Administrador su DNI, el código del colegio y esta contraseña temporal por un canal privado. Deberá
            cambiarla al ingresar.
          </p>
          <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-center font-mono text-lg text-ink">{dialog.password}</p>
        </Modal>
      )}
      {dialog?.kind === 'license' && <LicenseModal onClose={close} onSaved={saved} school={dialog.school} />}
      {dialog?.kind === 'status' && <StatusModal onClose={close} onSaved={saved} school={dialog.school} />}
      {dialog?.kind === 'history' && <HistoryModal onClose={close} school={dialog.school} />}
      {dialog?.kind === 'admins' && (
        <AdminsModal onChanged={() => void reload(true)} onClose={close} school={dialog.school} />
      )}
    </div>
  )
}

export default PlatformPage

import { BadgeCheck, ImageUp, Save, School, Settings, Trash2 } from 'lucide-react'
import { useCallback, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/authContext'
import { LicenseBadge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Alert, Card, CardHeader, DetailItem, ErrorState, LoadingState, PageHeader } from '../components/ui/Feedback'
import { Field, Input } from '../components/ui/Field'
import { useToast } from '../components/toast/toastContext'
import { useAsync } from '../hooks/useAsync'
import { api, ApiError } from '../lib/api'
import { formatDay } from '../lib/institution'
import { prepareLogo } from '../lib/logo'
import type { InstitutionFormData, InstitutionSettings } from '../types/institution'

function toForm(data: InstitutionSettings): InstitutionFormData {
  return {
    name: data.name,
    codigoModular: data.codigoModular ?? '',
    ruc: data.ruc ?? '',
    ugel: data.ugel,
    region: data.region,
    address: data.address,
    directorName: data.directorName,
    logo: data.logo ?? '',
  }
}

function SettingsForm({ initial, onSaved }: { initial: InstitutionSettings; onSaved: () => void }) {
  const { notify } = useToast()
  const { user, updateUser } = useAuth()
  const [values, setValues] = useState<InstitutionFormData>(() => toForm(initial))
  const [errors, setErrors] = useState<Partial<Record<keyof InstitutionFormData, string>>>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  function update<K extends keyof InstitutionFormData>(key: K, value: InstitutionFormData[K]) {
    setValues((current) => ({ ...current, [key]: value }))
    setErrors((current) => ({ ...current, [key]: undefined }))
  }

  async function chooseLogo(file: File | undefined) {
    if (!file) return
    const result = await prepareLogo(file)
    if (result.ok) update('logo', result.dataUrl)
    else setErrors((current) => ({ ...current, logo: result.message }))
  }

  function validate() {
    const next: typeof errors = {}
    if (values.name.trim().length < 3) next.name = 'Ingresa el nombre del colegio.'
    if (values.codigoModular && !/^\d{7}$/.test(values.codigoModular)) next.codigoModular = 'Tiene 7 dígitos.'
    if (values.ruc && !/^\d{11}$/.test(values.ruc)) next.ruc = 'Tiene 11 dígitos.'
    setErrors(next)
    return Object.keys(next).length === 0
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError('')
    if (!validate()) return
    setSaving(true)
    try {
      const saved = await api.updateInstitution({ ...values, name: values.name.trim() })
      if (user?.institution) updateUser({ ...user, institution: { ...user.institution, name: saved.name } })
      notify('Datos del colegio guardados. Se usarán en las actas que se emitan desde ahora.', 'success')
      onSaved()
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'No se pudieron guardar los datos.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card label="Datos del colegio">
      <CardHeader
        description="Aparecen en el encabezado de las actas. Las actas ya emitidas conservan los datos con los que se emitieron."
        icon={School}
        title="Datos institucionales"
      />
      <form className="space-y-5 p-5 sm:p-6" noValidate onSubmit={handleSubmit}>
        {formError && <Alert tone="error">{formError}</Alert>}
        <Field error={errors.name} id="inst-name" label="Nombre del colegio" required>
          <Input maxLength={160} onChange={(e) => update('name', e.target.value)} value={values.name} />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field error={errors.codigoModular} hint="Código del MINEDU (7 dígitos)." id="inst-cm" label="Código modular">
            <Input
              className="font-mono"
              inputMode="numeric"
              onChange={(e) => update('codigoModular', e.target.value.replace(/\D/g, '').slice(0, 7))}
              value={values.codigoModular}
            />
          </Field>
          <Field error={errors.ruc} id="inst-ruc" label="RUC">
            <Input
              className="font-mono"
              inputMode="numeric"
              onChange={(e) => update('ruc', e.target.value.replace(/\D/g, '').slice(0, 11))}
              value={values.ruc}
            />
          </Field>
          <Field id="inst-ugel" label="UGEL">
            <Input maxLength={120} onChange={(e) => update('ugel', e.target.value)} placeholder="UGEL 03" value={values.ugel} />
          </Field>
          <Field id="inst-region" label="Región">
            <Input maxLength={60} onChange={(e) => update('region', e.target.value)} value={values.region} />
          </Field>
        </div>
        <Field id="inst-address" label="Domicilio">
          <Input maxLength={200} onChange={(e) => update('address', e.target.value)} value={values.address} />
        </Field>
        <Field hint="Nombre de quien firma las actas como Dirección." id="inst-director" label="Director o directora">
          <Input maxLength={120} onChange={(e) => update('directorName', e.target.value)} value={values.directorName} />
        </Field>

        <Field
          error={errors.logo}
          hint="Escudo o insignia del colegio, PNG o JPG. Se reduce automáticamente. No uses la mascota de EduResuelve: va en documentos oficiales."
          id="inst-logo"
          label="Escudo institucional"
        >
          <div className="flex flex-wrap items-center gap-4">
            <span className="flex size-20 items-center justify-center overflow-hidden rounded-lg border border-line bg-white">
              {values.logo ? (
                <img alt="Escudo del colegio" className="max-h-full max-w-full object-contain" src={values.logo} />
              ) : (
                <School aria-hidden="true" className="size-8 text-slate-300" />
              )}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-ink-2 shadow-sm hover:bg-surface-2 focus-within:outline-2 focus-within:outline-emerald-600">
              <ImageUp aria-hidden="true" className="size-4" />
              {values.logo ? 'Cambiar escudo' : 'Subir escudo'}
              <input
                accept="image/png,image/jpeg"
                className="sr-only"
                onChange={(e) => {
                  void chooseLogo(e.target.files?.[0])
                  e.target.value = ''
                }}
                type="file"
              />
            </label>
            {values.logo && (
              <Button icon={Trash2} onClick={() => update('logo', '')} size="sm" variant="ghost">
                Quitar
              </Button>
            )}
          </div>
        </Field>

        <div className="flex justify-end">
          <Button icon={Save} loading={saving} type="submit">
            Guardar cambios
          </Button>
        </div>
      </form>
    </Card>
  )
}

function SettingsPage() {
  const load = useCallback(() => api.getInstitution(), [])
  const { data, error, loading, reload } = useAsync(load)

  if (loading && !data) return <LoadingState />
  if (error || !data) return <ErrorState error={error ?? new Error('Sin datos')} onRetry={() => void reload()} />

  const license = data.license
  return (
    <div className="space-y-6">
      <PageHeader
        description="Datos del colegio para las actas y estado de la licencia de EduResuelve."
        icon={Settings}
        title="Ajustes del colegio"
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <SettingsForm initial={data} key={data.updatedAt} onSaved={() => void reload(true)} />

        <Card className="self-start" label="Licencia">
          <CardHeader icon={BadgeCheck} title="Licencia" action={<LicenseBadge state={license.state} />} />
          <dl className="grid gap-4 p-5 sm:p-6">
            <DetailItem label="Código del colegio">
              <span className="font-mono">{data.prefix}</span>
            </DetailItem>
            <DetailItem label="Plan">{license.plan ?? '—'}</DetailItem>
            <DetailItem label="Vigencia">
              {formatDay(license.startsOn)} al {formatDay(license.endsOn)}
            </DetailItem>
            <DetailItem label="Usuarios activos">
              {data.activeUsers}
              {license.maxUsers ? ` de ${license.maxUsers}` : ' (sin límite)'}
            </DetailItem>
          </dl>
          <p className="border-t border-line px-5 py-4 text-xs leading-5 text-muted sm:px-6">
            Si la licencia vence, el colegio tiene 15 días de gracia. Luego el sistema queda en modo de solo consulta:
            la información y las actas nunca se borran.
          </p>
        </Card>
      </div>
    </div>
  )
}

export default SettingsPage

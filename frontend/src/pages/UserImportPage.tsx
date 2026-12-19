import {
  ArrowLeft,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  KeyRound,
  RefreshCw,
  Upload,
  UserPlus,
  XCircle,
} from 'lucide-react'
import { useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Button, ButtonLink } from '../components/ui/Button'
import { Alert, PageHeader, StatCard } from '../components/ui/Feedback'
import { useToast } from '../components/toast/toastContext'
import { api, ApiError } from '../lib/api'
import { toCsv } from '../lib/csv'
import { saveBlob } from '../lib/files'
import { formatDateTime, pluralize } from '../lib/format'
import { cn } from '../lib/ui'
import {
  chunk,
  IMPORT_CHUNK,
  importTemplate,
  readImportFile,
  sha256Hex,
  type ImportRow,
} from '../lib/userImport'
import type {
  ImportCreatedUser,
  ImportField,
  ImportPreview,
  ImportPreviewRow,
  ImportRowStatus,
} from '../types/user'

const statusInfo: Record<ImportRowStatus, { label: string; className: string }> = {
  new: { label: 'Nuevo', className: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300' },
  same: { label: 'Ya registrado', className: 'bg-slate-100 text-slate-700 dark:bg-slate-400/10 dark:text-slate-300' },
  diff: { label: 'Con diferencias', className: 'bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300' },
  error: { label: 'Con error', className: 'bg-rose-50 text-rose-800 dark:bg-rose-400/10 dark:text-rose-300' },
}

const fieldLabels: Record<ImportField, string> = {
  nombres: 'Nombres',
  apellidos: 'Apellidos',
  email: 'Correo',
  role: 'Rol',
  gradeSection: 'Grado y sección',
}

type Step =
  | { kind: 'upload' }
  | { kind: 'review'; fileName: string; hash: string; rows: ImportRow[]; preview: ImportPreview }
  | { kind: 'done'; fileName: string; created: ImportCreatedUser[]; updated: number; skipped: number; errors: number; failure?: string }

function StatusPill({ status }: { status: ImportRowStatus }) {
  const info = statusInfo[status]
  return <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap', info.className)}>{info.label}</span>
}

function downloadCredentials(created: ImportCreatedUser[], fileName: string) {
  const csv = toCsv(
    ['Fila', 'DNI', 'Nombre completo', 'Rol', 'Grado y sección', 'Contraseña temporal'],
    created.map((c) => [c.line, c.dni, c.fullName, c.role, c.gradeSection ?? '', c.password]),
  )
  const base = fileName.replace(/\.[^.]+$/, '') || 'carga'
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `contrasenas-${base}.csv`)
}

function UploadStep({ onReady }: { onReady: (step: Extract<Step, { kind: 'review' }>) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    if (!/\.(csv|txt)$/i.test(file.name)) {
      setError('Sube un archivo CSV. En Excel: Archivo → Guardar como → «CSV UTF-8 (delimitado por comas)».')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('El archivo supera 2 MB.')
      return
    }
    setLoading(true)
    try {
      const buffer = await file.arrayBuffer()
      const parsed = readImportFile(new TextDecoder('utf-8').decode(buffer))
      if (!parsed.ok) {
        setError(parsed.error)
        return
      }
      const hash = await sha256Hex(buffer)
      const preview = await api.previewUserImport(parsed.rows, hash)
      onReady({ kind: 'review', fileName: file.name, hash, rows: parsed.rows, preview })
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'No se pudo leer el archivo.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section aria-labelledby="step-template" className="rounded-xl border border-line bg-surface p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-base font-semibold text-ink" id="step-template">
          <FileSpreadsheet aria-hidden="true" className="size-5 text-emerald-700 dark:text-emerald-400" />
          1. Descarga y llena la plantilla
        </h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-6 text-ink-2">
          <li>Columnas: <strong>DNI, Nombres, Apellidos, Correo, Rol</strong> y <strong>Grado y sección</strong>.</li>
          <li>Rol: <strong>Estudiante</strong>, <strong>Docente</strong> u <strong>Orientador</strong>. Los Administradores se crean uno por uno.</li>
          <li>El correo es opcional para estudiantes. El grado y sección solo aplica a estudiantes (por ejemplo, «3.° B»).</li>
          <li>Hasta 1000 filas por archivo. Guarda en Excel como «CSV UTF-8».</li>
        </ul>
        <Button
          className="mt-4"
          icon={Download}
          onClick={() => saveBlob(new Blob([importTemplate()], { type: 'text/csv;charset=utf-8' }), 'plantilla-usuarios.csv')}
          variant="secondary"
        >
          Descargar plantilla
        </Button>
      </section>

      <section aria-labelledby="step-upload" className="rounded-xl border border-line bg-surface p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-base font-semibold text-ink" id="step-upload">
          <FileUp aria-hidden="true" className="size-5 text-emerald-700 dark:text-emerald-400" />
          2. Sube el archivo
        </h2>
        <p className="mt-3 text-sm leading-6 text-ink-2">
          Antes de guardar verás cada fila clasificada. Si vuelves a subir una lista ya cargada, solo se agregan las
          personas nuevas: el DNI identifica a cada usuario y los existentes no se modifican salvo que tú lo elijas.
        </p>
        <input accept=".csv,text/csv" aria-label="Archivo CSV de usuarios" className="sr-only" id="import-file" onChange={(e) => void handleFile(e)} ref={input} type="file" />
        <Button className="mt-4" icon={Upload} loading={loading} onClick={() => input.current?.click()}>
          Elegir archivo CSV
        </Button>
        {error && (
          <Alert className="mt-4" tone="error">
            {error}
          </Alert>
        )}
      </section>
    </div>
  )
}

function ChangeList({ row }: { row: ImportPreviewRow }) {
  if (!row.current) return null
  return (
    <ul className="mt-1 space-y-0.5 text-xs">
      {row.changes.map((field) => (
        <li key={field}>
          <span className="font-medium text-ink-2">{fieldLabels[field]}:</span>{' '}
          <span className="text-muted line-through">{row.current?.[field] || '(vacío)'}</span> →{' '}
          <span className="font-medium text-ink">{row[field] || '(vacío)'}</span>
        </li>
      ))}
    </ul>
  )
}

function ReviewStep({
  step,
  onBack,
  onDone,
}: {
  step: Extract<Step, { kind: 'review' }>
  onBack: () => void
  onDone: (done: Extract<Step, { kind: 'done' }>) => void
}) {
  const { preview } = step
  const [filter, setFilter] = useState<ImportRowStatus | ''>(() =>
    preview.counts.error > 0 ? 'error' : preview.counts.diff > 0 ? 'diff' : '',
  )
  const [update, setUpdate] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState<{ part: number; total: number } | null>(null)
  const diffs = useMemo(() => preview.rows.filter((r) => r.status === 'diff'), [preview.rows])
  const visible = useMemo(() => preview.rows.filter((r) => !filter || r.status === filter), [preview.rows, filter])
  const overLimit = preview.limit.available !== null && preview.counts.new > preview.limit.available
  const nothingToDo = preview.counts.new === 0 && update.size === 0

  function toggle(dni: string) {
    setUpdate((current) => {
      const next = new Set(current)
      if (next.has(dni)) next.delete(dni)
      else next.add(dni)
      return next
    })
  }

  async function save() {
    const parts = chunk(step.rows, IMPORT_CHUNK)
    const selected = [...update]
    const created: ImportCreatedUser[] = []
    let updated = 0
    let skipped = 0
    let errors = 0
    let importId: string | undefined
    try {
      for (const [index, rows] of parts.entries()) {
        setSaving({ part: index + 1, total: parts.length })
        const result = await api.importUsers({
          rows,
          update: selected,
          file: importId ? undefined : { name: step.fileName, hash: step.hash, totalRows: step.rows.length },
          importId,
          last: index === parts.length - 1,
        })
        importId = result.importId
        created.push(...result.created)
        updated += result.updated
        skipped += result.skipped
        errors += result.errors
      }
      onDone({ kind: 'done', fileName: step.fileName, created, updated, skipped, errors })
    } catch (caught) {
      const message = caught instanceof ApiError ? caught.message : 'Se perdió la conexión.'
      onDone({
        kind: 'done',
        fileName: step.fileName,
        created,
        updated,
        skipped,
        errors,
        failure:
          created.length + updated > 0
            ? `${message} Las partes anteriores sí se guardaron. Vuelve a subir el mismo archivo: solo se crearán los que falten.`
            : message,
      })
    } finally {
      setSaving(null)
    }
  }

  const filters: Array<{ value: ImportRowStatus | ''; label: string; count: number }> = [
    { value: '', label: 'Todas', count: preview.rows.length },
    { value: 'new', label: 'Nuevos', count: preview.counts.new },
    { value: 'diff', label: 'Con diferencias', count: preview.counts.diff },
    { value: 'same', label: 'Ya registrados', count: preview.counts.same },
    { value: 'error', label: 'Con error', count: preview.counts.error },
  ]

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Archivo <strong className="text-ink">{step.fileName}</strong> · {pluralize(preview.rows.length, 'fila', 'filas')}. Todavía no se
        guardó nada.
      </p>

      <section aria-label="Resumen de la revisión" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={UserPlus} label="Nuevos (se crearán)" value={preview.counts.new} />
        <StatCard
          icon={RefreshCw}
          label="Con diferencias"
          tone="bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-300"
          value={preview.counts.diff}
        />
        <StatCard
          icon={CheckCircle2}
          label="Ya registrados"
          tone="bg-slate-100 text-slate-700 dark:bg-slate-400/10 dark:text-slate-300"
          value={preview.counts.same}
        />
        <StatCard
          icon={XCircle}
          label="Con error (no se cargan)"
          tone="bg-rose-50 text-rose-700 dark:bg-rose-400/10 dark:text-rose-300"
          value={preview.counts.error}
        />
      </section>

      {preview.previousImports.length > 0 && (
        <Alert title="Este archivo ya se cargó antes" tone="warning">
          {preview.previousImports.map((p) => (
            <span className="block" key={p.createdAt}>
              {formatDateTime(p.createdAt)} por {p.by}: {pluralize(p.created, 'usuario nuevo', 'usuarios nuevos')}
              {p.updated > 0 ? `, ${pluralize(p.updated, 'actualizado', 'actualizados')}` : ''}.
            </span>
          ))}
          <span className="mt-1 block">Puedes continuar: solo se crearán los que todavía no existen.</span>
        </Alert>
      )}
      {overLimit && (
        <Alert title="La carga supera el límite de tu plan" tone="error">
          Tu plan permite {preview.limit.maxUsers} usuarios activos y hay {preview.limit.active}: caben{' '}
          {pluralize(preview.limit.available ?? 0, 'usuario nuevo', 'usuarios nuevos')}. Quita filas del archivo, desactiva
          cuentas que ya no se usan o comunícate con EduResuelve para ampliar el plan.
        </Alert>
      )}
      {diffs.length > 0 && (
        <Alert tone="info">
          Los usuarios con diferencias <strong>no se modifican</strong> salvo que marques «Actualizar». La carga nunca cambia
          contraseñas, no reactiva cuentas y no borra a quien no aparece en el archivo.
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtrar filas">
        {filters.map((f) => (
          <button
            aria-pressed={filter === f.value}
            className={cn(
              'rounded-full border px-3 py-1 text-sm font-medium',
              filter === f.value
                ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300'
                : 'border-line bg-surface text-ink-2 hover:bg-surface-2',
            )}
            key={f.value || 'all'}
            onClick={() => setFilter(f.value)}
            type="button"
          >
            {f.label} ({f.count})
          </button>
        ))}
        {diffs.length > 0 && (
          <Button
            className="ml-auto"
            onClick={() => setUpdate(update.size === diffs.length ? new Set() : new Set(diffs.map((d) => d.dni)))}
            size="sm"
            variant="ghost"
          >
            {update.size === diffs.length ? 'No actualizar ninguno' : 'Actualizar todos los que tienen diferencias'}
          </Button>
        )}
      </div>

      <div className="max-h-[32rem] overflow-auto rounded-xl border border-line bg-surface shadow-sm">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Filas del archivo</caption>
          <thead className="sticky top-0 bg-surface-2 text-xs font-semibold uppercase tracking-wide text-muted">
            <tr>
              <th className="px-3 py-2" scope="col">Fila</th>
              <th className="px-3 py-2" scope="col">Estado</th>
              <th className="px-3 py-2" scope="col">DNI</th>
              <th className="px-3 py-2" scope="col">Persona</th>
              <th className="px-3 py-2" scope="col">Detalle</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((row) => (
              <tr key={row.line}>
                <td className="px-3 py-2 text-muted">{row.line}</td>
                <td className="px-3 py-2"><StatusPill status={row.status} /></td>
                <td className="px-3 py-2 font-mono text-ink-2">{row.dni || '—'}</td>
                <td className="px-3 py-2">
                  <p className="font-medium text-ink">{[row.nombres, row.apellidos].filter(Boolean).join(' ') || '—'}</p>
                  <p className="text-xs text-muted">{[row.role, row.gradeSection, row.email].filter(Boolean).join(' · ')}</p>
                </td>
                <td className="px-3 py-2">
                  {row.status === 'error' && (
                    <ul className="space-y-0.5 text-xs text-rose-700 dark:text-rose-400">
                      {row.errors.map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  )}
                  {row.status === 'diff' && (
                    <>
                      <label className="inline-flex items-center gap-2 text-sm font-medium text-ink">
                        <input checked={update.has(row.dni)} className="size-4 accent-emerald-600" onChange={() => toggle(row.dni)} type="checkbox" />
                        Actualizar
                      </label>
                      <ChangeList row={row} />
                    </>
                  )}
                  {row.status === 'same' && (
                    <span className="text-xs text-muted">
                      No se modifica{row.current?.status === 'Inactivo' ? ' (cuenta inactiva)' : ''}.
                    </span>
                  )}
                  {row.status === 'new' && <span className="text-xs text-muted">Se creará con contraseña temporal.</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button disabled={saving !== null} icon={ArrowLeft} onClick={onBack} variant="secondary">
          Elegir otro archivo
        </Button>
        <Button disabled={overLimit || nothingToDo} icon={CheckCircle2} loading={saving !== null} onClick={() => void save()}>
          {saving
            ? `Guardando parte ${saving.part} de ${saving.total}…`
            : nothingToDo
              ? 'No hay cambios que guardar'
              : [
                  preview.counts.new > 0 && `Crear ${pluralize(preview.counts.new, 'usuario', 'usuarios')}`,
                  update.size > 0 && `${preview.counts.new > 0 ? 'actualizar' : 'Actualizar'} ${update.size}`,
                ]
                  .filter(Boolean)
                  .join(' y ')}
        </Button>
      </div>
    </div>
  )
}

function DoneStep({ step, onRestart }: { step: Extract<Step, { kind: 'done' }>; onRestart: () => void }) {
  const { notify } = useToast()
  const [downloaded, setDownloaded] = useState(false)
  return (
    <div className="space-y-4">
      {step.failure ? (
        <Alert title="La carga no terminó" tone="error">
          {step.failure}
        </Alert>
      ) : (
        <Alert title="Carga completada" tone="success">
          {pluralize(step.created.length, 'usuario nuevo', 'usuarios nuevos')}, {pluralize(step.updated, 'actualizado', 'actualizados')},{' '}
          {step.skipped} sin cambios y {pluralize(step.errors, 'fila con error', 'filas con error')} (no se cargaron).
        </Alert>
      )}
      {step.created.length > 0 && (
        <section aria-labelledby="credentials" className="rounded-xl border border-line bg-surface p-5 shadow-sm">
          <h2 className="flex items-center gap-2 text-base font-semibold text-ink" id="credentials">
            <KeyRound aria-hidden="true" className="size-5 text-emerald-700 dark:text-emerald-400" />
            Contraseñas temporales
          </h2>
          <p className="mt-2 text-sm leading-6 text-ink-2">
            Descarga la lista ahora: <strong>no se vuelve a mostrar</strong>. Cada persona deberá cambiar su contraseña al
            ingresar. Entrégala de forma privada y borra el archivo cuando termines. Si alguien la pierde, restablécela desde
            Usuarios.
          </p>
          <Button
            className="mt-4"
            icon={Download}
            onClick={() => {
              downloadCredentials(step.created, step.fileName)
              setDownloaded(true)
              notify('Lista de contraseñas descargada.')
            }}
            variant={downloaded ? 'secondary' : 'primary'}
          >
            Descargar contraseñas ({step.created.length})
          </Button>
        </section>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button icon={Upload} onClick={onRestart} variant="secondary">
          Cargar otro archivo
        </Button>
        <ButtonLink icon={CheckCircle2} to="/usuarios">
          Ir a Usuarios
        </ButtonLink>
      </div>
    </div>
  )
}

function UserImportPage() {
  const [step, setStep] = useState<Step>({ kind: 'upload' })
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          step.kind !== 'review' ? (
            <ButtonLink icon={ArrowLeft} to="/usuarios" variant="secondary">
              Volver a Usuarios
            </ButtonLink>
          ) : undefined
        }
        description="Crea muchas cuentas a la vez desde una lista en Excel (CSV)."
        icon={Upload}
        title="Carga masiva de usuarios"
      />
      {step.kind === 'upload' && <UploadStep onReady={setStep} />}
      {step.kind === 'review' && <ReviewStep onBack={() => setStep({ kind: 'upload' })} onDone={setStep} step={step} />}
      {step.kind === 'done' && <DoneStep onRestart={() => setStep({ kind: 'upload' })} step={step} />}
    </div>
  )
}

export default UserImportPage

import {
  Ban,
  CloudOff,
  Download,
  ExternalLink,
  Eye,
  FileImage,
  FileText,
  FileType2,
  Paperclip,
  RefreshCw,
  Trash2,
  Upload,
  UploadCloud,
  Zap,
} from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { useCurrentUser } from '../auth/authContext'
import { IncidentHeader } from '../components/incident/IncidentHeader'
import { useToast } from '../components/toast/toastContext'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Alert, Card, CardHeader, EmptyState, ErrorState, LoadingState } from '../components/ui/Feedback'
import { Field, Select, Textarea } from '../components/ui/Field'
import { Modal } from '../components/ui/Modal'
import { buttonClass } from '../components/ui/buttonClass'
import { useIncident } from '../hooks/useIncident'
import { usePendingEvidences } from '../hooks/usePendingEvidences'
import { api, ApiError } from '../lib/api'
import { requestPersistentStorage, scheduleBackgroundUpload } from '../lib/pwa'
import { downloadEvidence, isNetworkError, uploadEvidence, type EvidenceUpload } from '../lib/evidenceStorage'
import { acceptAttribute, MAX_EVIDENCES, prepareFile, saveBlob, type PreparedFile } from '../lib/files'
import {
  enqueuePending,
  OfflineQueueError,
  PENDING_EVENT,
  processPending,
  removePending,
  retryPending,
  type PendingEvidence,
} from '../lib/offlineQueue'
import { formatBytes, formatDateTime } from '../lib/format'
import { can } from '../lib/permissions'
import { cn } from '../lib/ui'
import { evidenceTypes, type Evidence, type EvidenceType } from '../types/incident'

function FileIcon({ mime, className }: { mime: string | null; className: string }) {
  if (!mime) return <UploadCloud aria-hidden="true" className={className} />
  if (mime.startsWith('image/')) return <FileImage aria-hidden="true" className={className} />
  if (mime === 'application/pdf') return <FileText aria-hidden="true" className={className} />
  return <FileType2 aria-hidden="true" className={className} />
}

type Preview = { url: string; blob: Blob; name: string; kind: 'image' | 'pdf' }

/** ¿El navegador puede mostrar PDF dentro de la página? (algunos celulares no, y lo indican aquí) */
function canShowPdfInline(): boolean {
  try {
    return navigator.pdfViewerEnabled !== false
  } catch {
    return true
  }
}

/** Visor de evidencias: imágenes en la ventana; PDF con el visor integrado del navegador. */
function EvidencePreview({ preview }: { preview: Preview }) {
  if (preview.kind === 'image') {
    return <img alt={preview.name} className="mx-auto max-h-[70vh] rounded-lg object-contain" src={preview.url} />
  }
  if (!canShowPdfInline()) {
    return (
      <Alert title="Tu navegador no muestra PDF dentro de la página" tone="info">
        Ábrelo en una pestaña nueva o descárgalo con los botones de abajo.
      </Alert>
    )
  }
  return (
    <iframe
      className="h-[70vh] w-full rounded-lg border border-line bg-white"
      src={preview.url}
      title={`Vista del documento ${preview.name}`}
    />
  )
}

function UploadForm({ code, remaining, onUploaded }: { code: string; remaining: number; onUploaded: () => void }) {
  const { notify } = useToast()
  const user = useCurrentUser()
  const inputRef = useRef<HTMLInputElement>(null)
  const [prepared, setPrepared] = useState<PreparedFile | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [fileError, setFileError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [evidenceType, setEvidenceType] = useState<EvidenceType | ''>('')
  const [description, setDescription] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [progress, setProgress] = useState<number | null>(null)
  const [formError, setFormError] = useState('')

  async function handleFile(file: File | undefined) {
    if (!file) return
    setFileError('')
    setPrepared(null)
    setPreparing(true)
    const result = await prepareFile(file)
    setPreparing(false)
    if (!result.ok) {
      setFileError(result.message)
      if (inputRef.current) inputRef.current.value = ''
      return
    }
    setPrepared(result.file)
    setErrors((current) => ({ ...current, file: '' }))
    if (!evidenceType) setEvidenceType(result.file.mimeType.startsWith('image/') ? 'Imagen' : 'Documento')
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    void handleFile(event.dataTransfer.files[0])
  }

  function reset() {
    setPrepared(null)
    setEvidenceType('')
    setDescription('')
    setErrors({})
    setProgress(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextErrors: Record<string, string> = {}
    if (!prepared) nextErrors.file = 'Selecciona un archivo.'
    if (!evidenceType) nextErrors.type = 'Selecciona el tipo de evidencia.'
    if (!description.trim()) nextErrors.description = 'Describe brevemente qué contiene el archivo.'
    setErrors(nextErrors)
    setFormError('')
    if (Object.keys(nextErrors).length > 0 || !prepared || !evidenceType) return

    const upload: EvidenceUpload = {
      incidentCode: code,
      blob: prepared.blob,
      fileName: prepared.fileName,
      mimeType: prepared.mimeType,
      originalSize: prepared.originalSize,
      compressed: prepared.compressed,
      evidenceType,
      description: description.trim(),
    }

    // Sin conexión: se guarda cifrada en el dispositivo y se sube sola al volver la señal
    async function saveOffline() {
      try {
        await enqueuePending(user.id, upload)
        void requestPersistentStorage()
        void scheduleBackgroundUpload(user.id)
        notify(`Sin conexión: "${upload.fileName}" se guardó en este dispositivo y se subirá sola al recuperar la señal.`)
        reset()
      } catch (caught) {
        setFormError(caught instanceof OfflineQueueError ? caught.message : 'No hay conexión y no se pudo guardar la evidencia en este dispositivo.')
        setProgress(null)
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await saveOffline()
      return
    }
    try {
      setProgress(0)
      await uploadEvidence(upload, setProgress)
      notify(`Evidencia "${prepared.fileName}" agregada.`)
      reset()
      onUploaded()
    } catch (caught) {
      if (isNetworkError(caught)) {
        await saveOffline()
        return
      }
      setFormError(caught instanceof ApiError ? caught.message : 'No se pudo subir el archivo. Intenta nuevamente.')
      setProgress(null)
    }
  }

  const uploading = progress !== null

  return (
    <form className="space-y-5 p-5 sm:p-6" noValidate onSubmit={handleSubmit}>
      <div>
        <p className="text-sm font-medium text-ink-2">
          Archivo <span className="text-rose-600" aria-hidden="true">*</span>
        </p>
        <div
          className={cn(
            'mt-1.5 flex flex-col items-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition',
            dragging ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-400/10' : 'border-line',
            errors.file || fileError ? 'border-rose-400' : '',
          )}
          onDragLeave={() => setDragging(false)}
          onDragOver={(event) => {
            event.preventDefault()
            setDragging(true)
          }}
          onDrop={onDrop}
        >
          <FileIcon className="size-8 text-muted" mime={prepared?.mimeType ?? null} />
          {prepared ? (
            <div className="mt-2 text-sm">
              <p className="font-medium break-all text-ink">{prepared.fileName}</p>
              <p className="mt-0.5 text-muted">
                {prepared.compressed ? (
                  <span className="inline-flex flex-wrap items-center justify-center gap-1">
                    <Zap aria-hidden="true" className="size-3.5 text-emerald-600" />
                    Comprimida: {formatBytes(prepared.originalSize)} → {formatBytes(prepared.blob.size)} (
                    {Math.round((1 - prepared.blob.size / prepared.originalSize) * 100)}% menos)
                  </span>
                ) : (
                  formatBytes(prepared.blob.size)
                )}
              </p>
            </div>
          ) : (
            <p className="mt-2 text-sm text-ink-2">
              {preparing ? 'Preparando archivo…' : 'Arrastra un archivo aquí o'}
            </p>
          )}
          <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-semibold text-ink-2 shadow-sm hover:bg-surface-2 focus-within:outline-2 focus-within:outline-emerald-600">
            <Upload aria-hidden="true" className="size-4" />
            {prepared ? 'Cambiar archivo' : 'Seleccionar archivo'}
            <input
              accept={acceptAttribute}
              aria-describedby="file-hint"
              className="sr-only"
              disabled={uploading}
              onChange={(event) => void handleFile(event.target.files?.[0])}
              ref={inputRef}
              type="file"
            />
          </label>
          <p className="mt-3 text-xs leading-5 text-muted" id="file-hint">
            PDF, JPG, PNG o DOCX · máximo 10 MB. Las imágenes se comprimen automáticamente.
          </p>
        </div>
        {(fileError || errors.file) && (
          <Alert className="mt-2" tone="error">
            {fileError || errors.file}
          </Alert>
        )}
      </div>

      <Field error={errors.type} id="evidence-type" label="Tipo de evidencia" required>
        <Select onChange={(e) => setEvidenceType(e.target.value as EvidenceType)} value={evidenceType}>
          <option value="">Selecciona el tipo</option>
          {evidenceTypes.map((type) => (
            <option key={type}>{type}</option>
          ))}
        </Select>
      </Field>

      <Field counter={[description.length, 500]} error={errors.description} id="evidence-description" label="Descripción" required>
        <Textarea
          className="min-h-20"
          maxLength={500}
          onChange={(e) => {
            setDescription(e.target.value)
            setErrors((c) => ({ ...c, description: '' }))
          }}
          placeholder="Ej.: Foto de la zona afectada tomada el día del incidente"
          value={description}
        />
      </Field>

      {formError && <Alert tone="error">{formError}</Alert>}

      {uploading && (
        <div>
          <div className="flex justify-between text-xs text-muted">
            <span>Subiendo…</span>
            <span>{progress}%</span>
          </div>
          <div
            aria-label="Progreso de carga"
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={progress ?? 0}
            className="mt-1 h-2 overflow-hidden rounded-full bg-surface-2"
            role="progressbar"
          >
            <div className="h-full rounded-full bg-emerald-600 transition-all" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted">Puedes agregar {remaining} más.</p>
        <Button disabled={preparing} icon={Upload} loading={uploading} type="submit">
          Subir evidencia
        </Button>
      </div>
    </form>
  )
}

function PendingList({ items }: { items: PendingEvidence[] }) {
  const { notify } = useToast()
  const user = useCurrentUser()
  const [busy, setBusy] = useState(false)

  async function retry(item: PendingEvidence) {
    setBusy(true)
    try {
      await retryPending(item.id)
      const result = await processPending(user.id, (data) => uploadEvidence(data))
      if (result.offline) notify('Sigues sin conexión. Se subirá cuando vuelva la señal.', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader
        description="Guardadas cifradas en este dispositivo. Se borran al subirse, al cerrar sesión o a las 72 horas."
        icon={CloudOff}
        title="Pendientes de subir"
      />
      <ul className="divide-y divide-line">
        {items.map((item) => (
          <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:px-6" key={item.id}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-300">
              <FileIcon className="size-5" mime={item.mimeType} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium break-all text-ink">{item.fileName}</p>
                <Badge className="bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-400/10 dark:text-amber-300">
                  {item.lastError ? 'Rechazada' : 'Esperando conexión'}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-ink-2">{item.description}</p>
              <p className="mt-1 text-xs text-muted">
                {formatBytes(item.size)} · guardada {formatDateTime(new Date(item.createdAt).toISOString())}
              </p>
              {item.lastError && <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">{item.lastError}</p>}
            </div>
            <div className="flex shrink-0 flex-wrap gap-1.5">
              {item.lastError && (
                <Button icon={RefreshCw} loading={busy} onClick={() => void retry(item)} size="sm" variant="secondary">
                  Reintentar
                </Button>
              )}
              <Button
                aria-label={`Descartar ${item.fileName}`}
                icon={Trash2}
                onClick={() => {
                  void removePending(item.id)
                  notify(`"${item.fileName}" se borró de este dispositivo.`)
                }}
                size="sm"
                variant="ghost"
              >
                Descartar
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function IncidentEvidencePage() {
  const { code: routeCode, data: incident, error, loading, reload } = useIncident()
  const { notify } = useToast()
  const user = useCurrentUser()
  const { items: pending } = usePendingEvidences(user.id, routeCode)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [voiding, setVoiding] = useState<Evidence | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')
  const [voidSaving, setVoidSaving] = useState(false)

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url)
    }
  }, [preview])

  // Si se sube sola una evidencia pendiente de esta incidencia, se actualiza la lista
  const code = routeCode
  useEffect(() => {
    function onPending(event: Event) {
      const detail = (event as CustomEvent<{ uploaded?: string; synced?: boolean }>).detail
      if (detail?.uploaded === code || detail?.synced) reload(true)
    }
    window.addEventListener(PENDING_EVENT, onPending)
    return () => window.removeEventListener(PENDING_EVENT, onPending)
  }, [code, reload])

  if (loading && !incident) return <LoadingState />
  // Sin conexión y sin los datos de la incidencia: igual se pueden adjuntar evidencias (se validan al subir)
  if (!incident && isNetworkError(error) && user.role !== 'Plataforma') {
    return (
      <div className="space-y-6">
        <div>
          <p className="text-sm font-medium text-muted">Incidencia {routeCode}</p>
          <h1 className="mt-1 text-2xl font-bold text-ink">Evidencias</h1>
        </div>
        <Alert title="Sin conexión" tone="warning">
          No se pueden mostrar los datos de la incidencia ahora. Puedes adjuntar evidencias: se guardan cifradas en este
          dispositivo y se suben solas al volver la señal (si la incidencia ya no las admite, se te avisará).
        </Alert>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(20rem,1fr)]">
          <div>{pending.length > 0 && <PendingList items={pending} />}</div>
          <Card>
            <CardHeader icon={UploadCloud} title="Agregar evidencia" />
            <UploadForm code={routeCode} onUploaded={() => reload(true)} remaining={MAX_EVIDENCES - pending.length} />
          </Card>
        </div>
      </div>
    )
  }
  if (error || !incident) return <ErrorState error={error ?? new Error('Incidencia no encontrada.')} onRetry={() => reload()} />

  const active = incident.evidences.filter((e) => e.status === 'Activa')
  const remaining = Math.max(0, MAX_EVIDENCES - active.length)

  async function open(evidence: Evidence, mode: 'download' | 'preview') {
    setBusyId(evidence.id)
    try {
      const blob = await downloadEvidence(evidence)
      if (mode === 'preview') {
        const kind = evidence.mimeType === 'application/pdf' ? 'pdf' : 'image'
        setPreview({ url: URL.createObjectURL(blob), blob, name: evidence.fileName, kind })
      }
      else saveBlob(blob, evidence.fileName)
    } catch (caught) {
      notify(caught instanceof ApiError ? caught.message : 'No se pudo descargar el archivo.', 'error')
    } finally {
      setBusyId(null)
    }
  }

  async function confirmVoid() {
    if (!voiding) return
    if (!voidReason.trim()) {
      setVoidError('Debe indicar el motivo de la anulación.')
      return
    }
    setVoidSaving(true)
    try {
      await api.evidenceVoid(voiding.id, voidReason)
      notify('Evidencia anulada. Se conserva en el historial.')
      setVoiding(null)
      reload(true)
    } catch (caught) {
      setVoidError(caught instanceof ApiError ? caught.message : 'No se pudo anular la evidencia.')
    } finally {
      setVoidSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <IncidentHeader incident={incident} section="Evidencias" />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(20rem,1fr)]">
        <div className="space-y-5">
        {pending.length > 0 && <PendingList items={pending} />}
        <Card>
          <CardHeader
            description={`${active.length} de ${MAX_EVIDENCES} evidencias activas`}
            icon={Paperclip}
            title="Archivos de la incidencia"
          />
          {incident.evidences.length === 0 ? (
            <div className="p-5 sm:p-6">
              <EmptyState
                description="Adjunta documentos, fotos o capturas que respalden la incidencia."
                icon={Paperclip}
                title="Sin evidencias"
              />
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {incident.evidences.map((evidence) => {
                const isVoid = evidence.status === 'Anulada'
                return (
                  <li className={cn('flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:px-6', isVoid && 'opacity-70')} key={evidence.id}>
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">
                      <FileIcon className="size-5" mime={evidence.mimeType} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className={cn('font-medium break-all text-ink', isVoid && 'line-through')}>{evidence.fileName}</p>
                        <Badge className="bg-surface-2 text-ink-2 ring-line">{evidence.evidenceType}</Badge>
                        {isVoid && (
                          <Badge className="bg-rose-50 text-rose-800 ring-rose-600/20 dark:bg-rose-400/10 dark:text-rose-300">
                            Anulada
                          </Badge>
                        )}
                        {evidence.compressed && (
                          <Badge className="bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-400/10 dark:text-emerald-300">
                            <Zap aria-hidden="true" className="size-3" /> Comprimida
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-ink-2">{evidence.description}</p>
                      <p className="mt-1 text-xs text-muted">
                        {formatBytes(evidence.sizeBytes)} · {evidence.uploadedBy?.fullName ?? '—'} · {formatDateTime(evidence.uploadedAt)}
                      </p>
                      {isVoid && (
                        <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">
                          Anulada por {evidence.voidedBy?.fullName ?? '—'} ({formatDateTime(evidence.voidedAt)}): {evidence.voidReason}
                        </p>
                      )}
                    </div>
                    {!isVoid && (
                      <div className="flex shrink-0 flex-wrap gap-1.5">
                        {(evidence.mimeType.startsWith('image/') || evidence.mimeType === 'application/pdf') && (
                          <Button
                            aria-label={`Ver ${evidence.fileName}`}
                            icon={Eye}
                            loading={busyId === evidence.id}
                            onClick={() => void open(evidence, 'preview')}
                            size="sm"
                            variant="secondary"
                          >
                            Ver
                          </Button>
                        )}
                        <Button
                          aria-label={`Descargar ${evidence.fileName}`}
                          icon={Download}
                          loading={busyId === evidence.id}
                          onClick={() => void open(evidence, 'download')}
                          size="sm"
                          variant="secondary"
                        >
                          Descargar
                        </Button>
                        {evidence.canVoid && (
                          <Button
                            aria-label={`Anular ${evidence.fileName}`}
                            icon={Ban}
                            onClick={() => {
                              setVoiding(evidence)
                              setVoidReason('')
                              setVoidError('')
                            }}
                            size="sm"
                            variant="ghost"
                          >
                            Anular
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
        </div>

        <Card>
          <CardHeader icon={UploadCloud} title="Agregar evidencia" />
          {!can(incident, 'evidence') ? (
            <div className="p-5 sm:p-6">
              <Alert tone="info">
                No se pueden agregar evidencias a incidencias {incident.status === 'Cerrado' ? 'cerradas' : 'descartadas'}.
              </Alert>
            </div>
          ) : remaining === 0 ? (
            <div className="p-5 sm:p-6">
              <Alert tone="warning">
                Se alcanzó el máximo de {MAX_EVIDENCES} evidencias activas. Anula alguna para agregar otra.
              </Alert>
            </div>
          ) : (
            <UploadForm code={incident.code} onUploaded={() => reload(true)} remaining={remaining} />
          )}
        </Card>
      </div>

      <Modal
        footer={
          preview && (
            <>
              <a
                className={buttonClass('secondary', 'md')}
                href={preview.url}
                rel="noopener"
                target="_blank"
              >
                <ExternalLink aria-hidden="true" className="size-4" />
                Abrir en pestaña nueva
              </a>
              <Button icon={Download} onClick={() => saveBlob(preview.blob, preview.name)} variant="secondary">
                Descargar
              </Button>
            </>
          )
        }
        onClose={() => setPreview(null)}
        open={preview !== null}
        size={preview?.kind === 'pdf' ? 'xl' : 'lg'}
        title={preview?.name ?? ''}
      >
        {preview && <EvidencePreview preview={preview} />}
      </Modal>

      <Modal
        description="La evidencia no se elimina: queda marcada como anulada en el historial (RN-009)."
        footer={
          <>
            <Button onClick={() => setVoiding(null)} variant="secondary">
              Cancelar
            </Button>
            <Button icon={Trash2} loading={voidSaving} onClick={() => void confirmVoid()} variant="danger">
              Anular evidencia
            </Button>
          </>
        }
        onClose={() => setVoiding(null)}
        open={voiding !== null}
        title={`Anular "${voiding?.fileName ?? ''}"`}
      >
        <Field error={voidError} id="void-reason" label="Motivo de la anulación" required>
          <Textarea
            data-autofocus
            maxLength={500}
            onChange={(e) => {
              setVoidReason(e.target.value)
              setVoidError('')
            }}
            value={voidReason}
          />
        </Field>
      </Modal>
    </div>
  )
}

export default IncidentEvidencePage

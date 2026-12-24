import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useCurrentUser } from '../auth/authContext'
import { usePendingEvidences } from '../hooks/usePendingEvidences'
import { uploadEvidence } from '../lib/evidenceStorage'
import { processPending } from '../lib/offlineQueue'
import { scheduleBackgroundUpload } from '../lib/pwa'
import { Button } from './ui/Button'
import { Alert } from './ui/Feedback'
import { useToast } from './toast/toastContext'

/**
 * Sube solas las evidencias guardadas sin conexión: al abrir la app y cada vez que vuelve la señal.
 * Mientras queden pendientes, muestra un aviso con la opción de subirlas ahora.
 */
export function PendingEvidenceSync() {
  const user = useCurrentUser()
  const { notify } = useToast()
  const { items } = usePendingEvidences(user.id)
  const [syncing, setSyncing] = useState(false)

  const sync = useCallback(
    async (manual: boolean) => {
      setSyncing(true)
      try {
        const result = await processPending(user.id, (data) => uploadEvidence(data))
        if (result.uploaded > 0) {
          notify(result.uploaded === 1 ? 'Se subió 1 evidencia guardada sin conexión.' : `Se subieron ${result.uploaded} evidencias guardadas sin conexión.`)
        }
        if (manual && result.offline) notify('Sigues sin conexión. Las evidencias se subirán cuando vuelva la señal.', 'error')
      } catch {
        if (manual) notify('No se pudieron subir las evidencias pendientes.', 'error')
      } finally {
        setSyncing(false)
      }
    },
    [notify, user.id],
  )

  useEffect(() => {
    const initial = window.setTimeout(() => void sync(false), 0)
    const onOnline = () => void sync(false)
    window.addEventListener('online', onOnline)
    return () => {
      window.clearTimeout(initial)
      window.removeEventListener('online', onOnline)
    }
  }, [sync])

  // Con pendientes, la sesión guardada para la subida en segundo plano se mantiene al día
  // (p. ej., después de volver a iniciar sesión)
  const hasPending = items.length > 0
  useEffect(() => {
    if (hasPending) void scheduleBackgroundUpload(user.id)
  }, [hasPending, user.id])

  if (items.length === 0) return null
  const waiting = items.filter((item) => item.lastError === null).length
  const rejected = items.length - waiting

  return (
    <Alert
      action={
        waiting > 0 && (
          <Button icon={RefreshCw} loading={syncing} onClick={() => void sync(true)} size="sm" variant="secondary">
            Subir ahora
          </Button>
        )
      }
      className="mb-6 print:hidden"
      title={
        waiting > 0
          ? `${waiting === 1 ? '1 evidencia espera' : `${waiting} evidencias esperan`} conexión para subirse`
          : 'Hay evidencias que no se pudieron subir'
      }
      tone="warning"
    >
      {waiting > 0 && 'Están guardadas cifradas en este dispositivo y se subirán solas al recuperar la señal (como máximo 72 horas). '}
      {rejected > 0 &&
        `${rejected === 1 ? '1 evidencia fue rechazada' : `${rejected} evidencias fueron rechazadas`} por el servidor: revísalas en la sección Evidencias de su incidencia.`}
    </Alert>
  )
}

import { useCallback, useEffect, useState } from 'react'
import { listPending, PENDING_EVENT, type PendingEvidence } from '../lib/offlineQueue'

/** Evidencias del usuario guardadas en este dispositivo a la espera de conexión. */
export function usePendingEvidences(userId: string | undefined, incidentCode?: string) {
  const [items, setItems] = useState<PendingEvidence[]>([])

  const refresh = useCallback(async () => {
    if (!userId) return
    try {
      const all = await listPending(userId)
      setItems(incidentCode ? all.filter((item) => item.incidentCode === incidentCode) : all)
    } catch {
      setItems([])
    }
  }, [userId, incidentCode])

  useEffect(() => {
    // Carga inicial asíncrona: el estado se actualiza al resolverse, no durante el efecto
    const initial = window.setTimeout(() => void refresh(), 0)
    const onChange = () => void refresh()
    window.addEventListener(PENDING_EVENT, onChange)
    return () => {
      window.clearTimeout(initial)
      window.removeEventListener(PENDING_EVENT, onChange)
    }
  }, [refresh])

  return { items, refresh }
}

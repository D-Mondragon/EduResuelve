import { RefreshCw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { applyUpdate, UPDATE_EVENT, updateAvailable } from '../lib/pwa'
import { Button } from './ui/Button'

/** Aviso de nueva versión: la app instalada no se actualiza sola a mitad de un registro. */
export function PwaUpdatePrompt() {
  const [visible, setVisible] = useState(updateAvailable)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    const show = () => {
      setVisible(true)
      setDismissed(false)
    }
    window.addEventListener(UPDATE_EVENT, show)
    return () => window.removeEventListener(UPDATE_EVENT, show)
  }, [])

  if (!visible || dismissed) return null
  return (
    <div
      aria-live="polite"
      className="fixed inset-x-3 bottom-3 z-[60] mx-auto flex max-w-md items-center gap-3 rounded-xl border border-line bg-surface p-3 shadow-xl sm:inset-x-auto sm:right-4 sm:bottom-4 print:hidden"
      role="status"
    >
      <RefreshCw aria-hidden="true" className="size-5 shrink-0 text-emerald-700 dark:text-emerald-400" />
      <p className="min-w-0 flex-1 text-sm text-ink">
        <span className="font-semibold">Hay una nueva versión de EduResuelve.</span>{' '}
        <span className="text-ink-2">Guarda lo que estés escribiendo y actualiza.</span>
      </p>
      <Button onClick={applyUpdate} size="sm">
        Actualizar
      </Button>
      <button
        aria-label="Cerrar aviso de nueva versión"
        className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
        onClick={() => setDismissed(true)}
        type="button"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  )
}

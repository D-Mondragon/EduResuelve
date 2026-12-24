import { ChevronDown, KeyRound, LogOut, Smartphone } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth, useCurrentUser } from '../auth/authContext'
import { useDismiss } from '../hooks/useDismiss'
import { useInstallApp } from '../hooks/useInstallApp'
import { usePendingEvidences } from '../hooks/usePendingEvidences'
import { initials } from '../lib/validation'
import { InstallGuideModal } from './InstallAppButton'
import { ThemeToggle } from './ThemeToggle'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'

export function UserMenu() {
  const user = useCurrentUser()
  const { logout } = useAuth()
  const [open, setOpen] = useState(false)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false))
  const { items: pending } = usePendingEvidences(user.id)
  const installApp = useInstallApp()

  return (
    <div className="relative" ref={ref}>
      <button
        aria-expanded={open}
        aria-haspopup="true"
        className="flex items-center gap-2 rounded-lg p-1 pr-2 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-emerald-600"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <span className="flex size-8 items-center justify-center rounded-full bg-emerald-700 text-xs font-bold text-white">
          {initials(user.fullName)}
        </span>
        <span className="hidden min-w-0 text-left sm:block">
          <span className="block max-w-40 truncate text-sm font-medium text-ink">{user.fullName}</span>
          <span className="block text-xs text-muted">{user.role}</span>
        </span>
        <ChevronDown aria-hidden="true" className="size-4 text-muted" />
      </button>

      {open && (
        <div className="absolute top-full right-0 z-40 mt-2 w-72 rounded-xl border border-line bg-surface p-2 shadow-xl">
          <div className="border-b border-line px-3 pt-1 pb-3">
            <p className="truncate text-sm font-semibold text-ink">{user.fullName}</p>
            <p className="text-xs text-muted">
              {user.role} · DNI {user.dni}
            </p>
          </div>
          <div className="px-1 py-3">
            <p className="mb-2 px-2 text-xs font-medium text-muted">Tema</p>
            <ThemeToggle className="w-full" />
          </div>
          <div className="border-t border-line pt-2">
            <Link
              className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink"
              onClick={() => setOpen(false)}
              to="/cambiar-contrasena"
            >
              <KeyRound aria-hidden="true" className="size-4" />
              Cambiar contraseña
            </Link>
            {installApp.available && (
              <button
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-ink-2 hover:bg-surface-2 hover:text-ink"
                onClick={() => {
                  setOpen(false)
                  void installApp.install()
                }}
                type="button"
              >
                <Smartphone aria-hidden="true" className="size-4" />
                Instalar app
              </button>
            )}
            <button
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-400/10"
              onClick={() => {
                setOpen(false)
                // Si hay evidencias guardadas sin conexión, se avisa antes de borrarlas
                if (pending.length > 0) setConfirmLogout(true)
                else void logout()
              }}
              type="button"
            >
              <LogOut aria-hidden="true" className="size-4" />
              Cerrar sesión
            </button>
          </div>
        </div>
      )}

      <InstallGuideModal onClose={installApp.closeGuide} open={installApp.guideOpen} />

      <Modal
        description="Están guardadas solo en este dispositivo y todavía no llegan al servidor."
        footer={
          <>
            <Button onClick={() => setConfirmLogout(false)} variant="secondary">
              Quedarme y subirlas
            </Button>
            <Button
              icon={LogOut}
              onClick={() => {
                setConfirmLogout(false)
                void logout()
              }}
              variant="danger"
            >
              Cerrar sesión y borrarlas
            </Button>
          </>
        }
        onClose={() => setConfirmLogout(false)}
        open={confirmLogout}
        title={pending.length === 1 ? 'Tienes 1 evidencia sin subir' : `Tienes ${pending.length} evidencias sin subir`}
      >
        <p className="text-sm leading-6 text-ink-2">
          Por seguridad, al cerrar sesión se borran de este dispositivo. Si las necesitas, quédate y súbelas cuando tengas
          conexión, o vuelve a adjuntarlas después.
        </p>
      </Modal>
    </div>
  )
}

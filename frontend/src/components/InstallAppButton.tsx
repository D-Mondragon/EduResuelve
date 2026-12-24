import { Smartphone } from 'lucide-react'
import { useInstallApp } from '../hooks/useInstallApp'
import { detectBrowser, installGuide } from '../lib/install'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'

/** Mini guía con los pasos para instalar la app en el navegador que se está usando. */
export function InstallGuideModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const guide = installGuide(detectBrowser())
  return (
    <Modal
      description="Se abre desde un ícono como cualquier app, funciona sin internet y sube las evidencias cuando vuelve la señal."
      footer={
        <Button data-autofocus onClick={onClose}>
          Entendido
        </Button>
      }
      onClose={onClose}
      open={open}
      title="Instalar EduResuelve"
    >
      <p className="text-sm font-medium text-ink">En {guide.browser}:</p>
      <ol className="mt-3 grid gap-3">
        {guide.steps.map((step, index) => (
          <li className="flex gap-3 text-sm leading-6 text-ink-2" key={step}>
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-xs font-bold text-white">
              {index + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      {guide.note && <p className="mt-4 text-xs leading-5 text-muted">{guide.note}</p>}
    </Modal>
  )
}

/** Botón "Instalar app" con su mini guía (pantalla de inicio de sesión). */
export function InstallAppButton({ className }: { className?: string }) {
  const { available, install, guideOpen, closeGuide } = useInstallApp()
  if (!available) return null
  return (
    <>
      <Button className={className} icon={Smartphone} onClick={() => void install()} size="sm" variant="secondary">
        Instalar app
      </Button>
      <InstallGuideModal onClose={closeGuide} open={guideOpen} />
    </>
  )
}

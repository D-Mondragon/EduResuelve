import { useCallback, useEffect, useState } from 'react'
import { canPromptInstall, INSTALL_EVENT, isStandalone, promptInstall, wasInstalled } from '../lib/install'

/**
 * Lógica del botón "Instalar app": abre la ventana de instalación del navegador cuando existe
 * (Chrome, Edge, Samsung Internet) y, si no, pide mostrar la mini guía con los pasos.
 * `available` es falso si la app ya está instalada y abierta desde su ícono.
 */
export function useInstallApp() {
  const [, setVersion] = useState(0)
  const [guideOpen, setGuideOpen] = useState(false)

  useEffect(() => {
    const refresh = () => setVersion((value) => value + 1)
    window.addEventListener(INSTALL_EVENT, refresh)
    return () => window.removeEventListener(INSTALL_EVENT, refresh)
  }, [])

  const install = useCallback(async () => {
    if (canPromptInstall()) await promptInstall()
    else setGuideOpen(true)
  }, [])

  return {
    available: !isStandalone() && !wasInstalled(),
    install,
    guideOpen,
    closeGuide: useCallback(() => setGuideOpen(false), []),
  }
}

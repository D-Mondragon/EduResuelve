// Instalación de la app (PWA): botón propio en lugar de depender del aviso de cada navegador.

/** Evento `beforeinstallprompt` (Chrome, Edge, Samsung Internet y otros basados en Chromium). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/** Se emite cuando cambia la posibilidad de instalar (llegó el aviso o ya se instaló). */
export const INSTALL_EVENT = 'eduresuelve:instalacion'

let deferred: InstallPromptEvent | null = null
let installed = false

function notify() {
  window.dispatchEvent(new CustomEvent(INSTALL_EVENT))
}

/** Guarda el aviso de instalación del navegador para lanzarlo desde el botón "Instalar app". */
export function listenForInstallPrompt() {
  if (typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferred = event as InstallPromptEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    installed = true
    notify()
  })
}

/** La app ya se está usando instalada (abierta desde el ícono). */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/** Se puede mostrar la ventana de instalación del navegador directamente. */
export function canPromptInstall(): boolean {
  return deferred !== null
}

export function wasInstalled(): boolean {
  return installed
}

/** Abre la ventana de instalación del navegador. Devuelve true si la persona aceptó. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred
  if (!event) return false
  deferred = null // el aviso solo se puede usar una vez
  await event.prompt()
  const { outcome } = await event.userChoice
  notify()
  return outcome === 'accepted'
}

export type BrowserKind =
  | 'ios-safari'
  | 'ios-otro'
  | 'android-brave'
  | 'android-samsung'
  | 'android-firefox'
  | 'android-chrome'
  | 'android-otro'
  | 'pc-chrome'
  | 'pc-edge'
  | 'pc-safari'
  | 'pc-firefox'
  | 'pc-otro'

/** Detecta el navegador para mostrar los pasos de instalación que corresponden. */
export function detectBrowser(userAgent = navigator.userAgent, isBrave = 'brave' in navigator): BrowserKind {
  const ua = userAgent
  // iPadOS se presenta como Mac, pero con pantalla táctil
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
  if (ios) return /CriOS|FxiOS|EdgiOS|OPiOS|Brave/.test(ua) ? 'ios-otro' : 'ios-safari'
  if (/Android/.test(ua)) {
    if (isBrave) return 'android-brave'
    if (/SamsungBrowser/.test(ua)) return 'android-samsung'
    if (/Firefox/.test(ua)) return 'android-firefox'
    if (/Chrome/.test(ua) && !/EdgA|OPR|YaBrowser/.test(ua)) return 'android-chrome'
    return 'android-otro'
  }
  if (/Edg\//.test(ua)) return 'pc-edge'
  if (/Firefox/.test(ua)) return 'pc-firefox'
  if (/Chrome/.test(ua) && !isBrave && !/OPR/.test(ua)) return 'pc-chrome'
  if (/Safari/.test(ua) && !/Chrome/.test(ua)) return 'pc-safari'
  return 'pc-otro'
}

export interface InstallGuide {
  browser: string
  steps: string[]
  note?: string
}

/** Pasos para instalar la app según el navegador. */
export function installGuide(kind: BrowserKind): InstallGuide {
  switch (kind) {
    case 'ios-safari':
      return {
        browser: 'Safari (iPhone o iPad)',
        steps: [
          'Toca el botón Compartir (el cuadrado con una flecha hacia arriba), abajo o arriba de la pantalla.',
          'Desliza hacia abajo y toca "Agregar a pantalla de inicio".',
          'Toca "Agregar". El ícono de EduResuelve aparecerá en tu pantalla de inicio.',
        ],
      }
    case 'ios-otro':
      return {
        browser: 'iPhone o iPad',
        steps: [
          'Toca el botón Compartir del navegador (en la barra de direcciones o en el menú).',
          'Toca "Agregar a pantalla de inicio" y luego "Agregar".',
        ],
        note: 'Si no aparece esa opción, abre esta página en Safari y sigue los mismos pasos.',
      }
    case 'android-brave':
      return {
        browser: 'Brave (Android)',
        steps: [
          'Toca los tres puntos ⋮ abajo a la derecha.',
          'Toca "Agregar a la pantalla de inicio" (o "Instalar app").',
          'Confirma con "Instalar" o "Agregar".',
        ],
      }
    case 'android-samsung':
      return {
        browser: 'Samsung Internet',
        steps: [
          'Toca el menú ☰ abajo a la derecha.',
          'Toca "Agregar página a" y elige "Pantalla de inicio".',
          'Confirma con "Agregar".',
        ],
      }
    case 'android-firefox':
      return {
        browser: 'Firefox (Android)',
        steps: [
          'Toca los tres puntos ⋮ del menú.',
          'Toca "Agregar a la pantalla de inicio" (o "Instalar").',
          'Confirma con "Agregar".',
        ],
      }
    case 'android-chrome':
      return {
        browser: 'Chrome (Android)',
        steps: [
          'Toca los tres puntos ⋮ arriba a la derecha.',
          'Toca "Instalar app" (o "Agregar a la pantalla principal").',
          'Confirma con "Instalar".',
        ],
      }
    case 'android-otro':
      return {
        browser: 'Android',
        steps: [
          'Abre el menú del navegador (normalmente ⋮ o ☰).',
          'Busca "Instalar app" o "Agregar a la pantalla de inicio" y confírmalo.',
        ],
        note: 'Si tu navegador no tiene esa opción, abre esta página en Chrome.',
      }
    case 'pc-chrome':
      return {
        browser: 'Chrome (computadora)',
        steps: [
          'Haz clic en el ícono de instalar (una pantalla con una flecha) a la derecha de la barra de direcciones.',
          'Si no lo ves: menú ⋮ → "Transmitir, guardar y compartir" → "Instalar página como app".',
          'Confirma con "Instalar".',
        ],
      }
    case 'pc-edge':
      return {
        browser: 'Microsoft Edge',
        steps: [
          'Haz clic en el ícono de instalar a la derecha de la barra de direcciones.',
          'Si no lo ves: menú ⋯ → "Aplicaciones" → "Instalar este sitio como una aplicación".',
          'Confirma con "Instalar".',
        ],
      }
    case 'pc-safari':
      return {
        browser: 'Safari (Mac)',
        steps: ['En la barra de menú, elige Archivo → "Agregar al Dock".', 'Confirma con "Agregar".'],
      }
    case 'pc-firefox':
      return {
        browser: 'Firefox (computadora)',
        steps: ['Firefox en computadora no permite instalar apps web. Abre esta página en Chrome o Edge para instalarla.'],
        note: 'También puedes seguir usando EduResuelve desde el navegador con normalidad.',
      }
    default:
      return {
        browser: 'tu navegador',
        steps: [
          'Abre el menú del navegador.',
          'Busca "Instalar app" o "Agregar a la pantalla de inicio" y confírmalo.',
        ],
        note: 'Si no aparece, usa Chrome o Edge.',
      }
  }
}

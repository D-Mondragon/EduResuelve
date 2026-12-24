import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectBrowser, listenForInstallPrompt } from '../lib/install'
import { InstallAppButton } from './InstallAppButton'

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  windowsFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
}

describe('Instalar app (PWA)', () => {
  afterEach(cleanup)

  it('CP-PWA-02: reconoce el navegador para elegir los pasos de instalación', () => {
    expect(detectBrowser(UA.iphone, false)).toBe('ios-safari')
    expect(detectBrowser(UA.iphoneChrome, false)).toBe('ios-otro')
    expect(detectBrowser(UA.androidChrome, false)).toBe('android-chrome')
    // Brave usa el mismo user agent que Chrome: se distingue por navigator.brave
    expect(detectBrowser(UA.androidChrome, true)).toBe('android-brave')
    expect(detectBrowser(UA.samsung, false)).toBe('android-samsung')
    expect(detectBrowser(UA.windowsEdge, false)).toBe('pc-edge')
    expect(detectBrowser(UA.windowsChrome, false)).toBe('pc-chrome')
    expect(detectBrowser(UA.windowsFirefox, false)).toBe('pc-firefox')
  })

  it('CP-PWA-03: sin aviso del navegador, el botón muestra la mini guía', async () => {
    render(<InstallAppButton />)
    await userEvent.click(screen.getByRole('button', { name: 'Instalar app' }))
    expect(screen.getByRole('dialog', { name: 'Instalar EduResuelve' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Entendido' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('CP-PWA-04: con aviso del navegador, el botón abre la instalación y luego desaparece', async () => {
    listenForInstallPrompt()
    const prompt = vi.fn().mockResolvedValue(undefined)
    render(<InstallAppButton />)
    act(() => {
      const event = Object.assign(new Event('beforeinstallprompt'), {
        prompt,
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      })
      window.dispatchEvent(event)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Instalar app' }))
    expect(prompt).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => {
      window.dispatchEvent(new Event('appinstalled'))
    })
    expect(screen.queryByRole('button', { name: 'Instalar app' })).toBeNull()
  })
})

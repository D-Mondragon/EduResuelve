import { expect, test } from '@playwright/test'
import { login, USERS } from './helpers'

// La PWA solo existe en el build de producción (el servidor de desarrollo no registra el service worker).
// Ejecutar con E2E_PROD=1 (así corre en CI).
test.skip(process.env.E2E_PROD !== '1', 'La PWA se prueba sobre el build de producción (E2E_PROD=1)')
test.use({ serviceWorkers: 'allow' })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

test.describe('PWA', () => {
  test('E2E-PWA-01: se puede instalar (manifiesto con íconos y service worker activo)', async ({ page }) => {
    await page.goto('/login')
    const href = await page.locator('link[rel="manifest"]').getAttribute('href')
    expect(href).toBe('/manifest.webmanifest')
    const manifest = await (await page.request.get(href as string)).json()
    expect(manifest).toMatchObject({ name: 'EduResuelve', display: 'standalone', start_url: '/' })
    expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']))
    for (const icon of manifest.icons as { src: string }[]) {
      expect((await page.request.get(icon.src)).status()).toBe(200)
    }
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  })

  test('E2E-PWA-02: sin internet la app abre con la sesión y permite adjuntar evidencias que se suben al volver la señal', async ({
    page,
    context,
  }) => {
    await login(page, USERS.admin.dni)
    // La primera visita instala el service worker y guarda la app
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)

    await context.setOffline(true)
    await page.reload()
    await expect(page.getByText('Sin conexión.', { exact: false }).first()).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Navegación principal' })).toBeVisible()

    // Abrir directamente las evidencias de una incidencia sin conexión
    await page.goto('/incidencias/ER-2026-0003/evidencias')
    await expect(page.getByRole('heading', { name: 'Evidencias' })).toBeVisible()
    await page.locator('input[type=file]').setInputFiles({ name: 'sin-senal.png', mimeType: 'image/png', buffer: PNG })
    await page.getByLabel('Descripción').fill('Foto tomada en el patio sin internet')
    await page.getByRole('button', { name: 'Subir evidencia' }).click()
    await expect(page.getByText(/Sin conexión: ".+" se guardó en este dispositivo/)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Pendientes de subir' })).toBeVisible()

    // Vuelve la señal: se sube sola y la incidencia se muestra completa
    await context.setOffline(false)
    await expect(page.getByText('Se subió 1 evidencia guardada sin conexión.')).toBeVisible()
    await expect(page.getByText('Foto tomada en el patio sin internet')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Pendientes de subir' })).toBeHidden()
  })
})

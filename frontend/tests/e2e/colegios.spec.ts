import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'
import { PASSWORD } from './helpers'

// Cuenta de plataforma del emulador local (scripts/local-api.mjs)
const PLATFORM_DNI = '70000099'
// La misma persona dirige dos colegios nuevos (no afecta a los usuarios demo del colegio ER)
const ADMIN_DNI = '71000001'

async function platformLogin(page: Page) {
  await page.goto('/login')
  await page.getByLabel('DNI').fill(PLATFORM_DNI)
  await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Ingresar' }).click()
  await expect(page).toHaveURL(/\/plataforma$/)
}

async function createSchool(page: Page, prefix: string, name: string, endsOn: string) {
  await page.getByRole('button', { name: 'Nuevo colegio' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nuevo colegio' })
  await dialog.getByLabel('Código del colegio').fill(prefix)
  await dialog.getByLabel('Nombre del colegio').fill(name)
  await dialog.getByLabel('Gestión').selectOption('Pública')
  await dialog.getByLabel('DNI').fill(ADMIN_DNI)
  await dialog.getByLabel('Correo').fill(`direccion.${prefix.toLowerCase()}@example.com`)
  await dialog.getByLabel('Nombres').fill('Rosa')
  await dialog.getByLabel('Apellidos').fill('Directora')
  await dialog.getByLabel('Contraseña temporal').fill('Temporal2027')
  await dialog.getByLabel('Inicio').fill('2025-01-01')
  await dialog.getByLabel('Fin').fill(endsOn)
  await dialog.getByRole('button', { name: 'Registrar colegio' }).click()
  const created = page.getByRole('dialog', { name: 'Colegio registrado' })
  await expect(created).toContainText('Temporal2027')
  await created.getByRole('button', { name: 'Entendido' }).click()
  await expect(page.getByRole('row', { name: new RegExp(name) })).toBeVisible()
}

test.describe.serial('Multi-colegio y licencias', () => {
  test('E2E-COL-01: la plataforma da de alta colegios y no ve incidencias', async ({ page }) => {
    await platformLogin(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Colegios y licencias')
    const nav = page.getByRole('navigation', { name: 'Navegación principal' })
    await expect(nav.getByRole('link')).toHaveText(['Colegios y licencias', 'Calidad del servicio'])
    // Intentar abrir incidencias lleva de vuelta a la plataforma
    await page.goto('/incidencias')
    await expect(page).toHaveURL(/\/plataforma$/)

    await createSchool(page, 'PRU', 'Colegio Prueba Vencido', '2025-12-31')
    await createSchool(page, 'QRS', 'Colegio Prueba Activo', '2099-12-31')
    await expect(page.getByRole('row', { name: /Colegio Prueba Vencido/ })).toContainText('Solo lectura')
  })

  test('E2E-COL-02: el mismo DNI en dos colegios pide el código; el colegio vencido queda en solo consulta', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('DNI').fill(ADMIN_DNI)
    await page.getByLabel('Contraseña', { exact: true }).fill('Temporal2027')
    await page.getByRole('button', { name: 'Ingresar' }).click()
    await expect(page.getByRole('alert')).toContainText('más de un colegio')
    await page.getByLabel('Código del colegio').fill('pru')
    await page.getByRole('button', { name: 'Ingresar' }).click()
    await expect(page).toHaveURL(/\/cambiar-contrasena$/)
    await page.getByLabel('Contraseña actual').fill('Temporal2027')
    await page.getByRole('textbox', { name: 'Nueva contraseña', exact: true }).fill('Directora2027')
    await page.getByLabel('Confirmar nueva contraseña').fill('Directora2027')
    await page.getByRole('button', { name: 'Guardar contraseña' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)

    await expect(page.getByText('Modo de solo consulta')).toBeVisible()
    const nav = page.getByRole('navigation', { name: 'Navegación principal' })
    await expect(nav.getByRole('link', { name: 'Registrar incidencia' })).toHaveCount(0)
    await expect(page.getByText('Colegio Prueba Vencido').first()).toBeVisible()
    // No ve las incidencias del colegio ER
    await page.goto('/incidencias/ER-2026-0001')
    await expect(page.getByRole('alert')).toBeVisible()
  })

  test('E2E-COL-03: Ajustes del colegio; el enlace /c/<código> precarga el colegio', async ({ page }) => {
    await page.goto('/c/QRS')
    await expect(page.getByLabel('Código del colegio')).toHaveValue('QRS')
    await page.getByLabel('DNI').fill(ADMIN_DNI)
    await page.getByLabel('Contraseña', { exact: true }).fill('Temporal2027')
    await page.getByRole('button', { name: 'Ingresar' }).click()
    await page.getByLabel('Contraseña actual').fill('Temporal2027')
    await page.getByRole('textbox', { name: 'Nueva contraseña', exact: true }).fill('Directora2027')
    await page.getByLabel('Confirmar nueva contraseña').fill('Directora2027')
    await page.getByRole('button', { name: 'Guardar contraseña' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByText('Modo de solo consulta')).toHaveCount(0)

    await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Ajustes del colegio' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ajustes del colegio')
    await page.getByLabel('Nombre del colegio').fill('I.E. N.° 1234 Prueba Activo')
    await page.getByLabel('Código modular').fill('1234567')
    await page.getByLabel('UGEL').fill('UGEL 05')
    await page.getByRole('button', { name: 'Guardar cambios' }).click()
    await expect(page.getByText('Datos del colegio guardados')).toBeVisible()
    await expect(page.getByText('I.E. N.° 1234 Prueba Activo').first()).toBeVisible()
  })

  test('E2E-COL-04: la plataforma renueva la licencia y el colegio vuelve a registrar', async ({ page }) => {
    await platformLogin(page)
    const row = page.getByRole('row', { name: /Colegio Prueba Vencido/ })
    await row.getByRole('button', { name: 'Renovar' }).click()
    const dialog = page.getByRole('dialog', { name: 'Renovar o cambiar plan' })
    await dialog.getByLabel('Fin').fill('2099-12-31')
    await dialog.getByLabel('Referencia de pago').fill('OP-0001')
    await dialog.getByRole('button', { name: 'Registrar licencia' }).click()
    await expect(row).toContainText('Activa')

    // Otra persona en este equipo: se borra la sesión de la plataforma
    await page.evaluate(() => localStorage.clear())
    await page.goto('/c/PRU')
    await page.getByLabel('DNI').fill(ADMIN_DNI)
    await page.getByLabel('Contraseña', { exact: true }).fill('Directora2027')
    await page.getByRole('button', { name: 'Ingresar' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByText('Modo de solo consulta')).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Registrar incidencia' }))
      .toBeVisible()
  })

  test('E2E-COL-05: la plataforma agrega un Administrador y restablece su contraseña', async ({ page }) => {
    await platformLogin(page)
    await page.getByRole('row', { name: /Prueba Activo/ }).getByRole('button', { name: /Administradores de/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Administradores del colegio' })
    await expect(dialog).toContainText(ADMIN_DNI)

    await dialog.getByRole('button', { name: 'Agregar Administrador' }).click()
    await dialog.getByLabel('DNI').fill('71000002')
    await dialog.getByLabel('Correo').fill('subdireccion.qrs@example.com')
    await dialog.getByLabel('Nombres').fill('Luis')
    await dialog.getByLabel('Apellidos').fill('Subdirector')
    await dialog.getByLabel('Contraseña temporal').fill('Temporal2027')
    await dialog.getByRole('button', { name: 'Crear Administrador' }).click()
    await expect(dialog.getByRole('status').filter({ hasText: 'Temporal2027' })).toBeVisible()
    await expect(dialog.getByRole('listitem').filter({ hasText: 'Luis Subdirector' })).toBeVisible()

    await dialog.getByRole('listitem').filter({ hasText: 'Luis Subdirector' })
      .getByRole('button', { name: 'Restablecer contraseña' }).click()
    await expect(dialog.getByRole('status').filter({ hasText: 'Luis Subdirector' })).not.toContainText('Temporal2027')
    const temporary = (await dialog.locator('p.font-mono').textContent())?.trim() ?? ''
    expect(temporary.length).toBeGreaterThanOrEqual(10)

    // El nuevo Administrador ingresa con la clave restablecida
    await page.evaluate(() => localStorage.clear())
    await page.goto('/c/QRS')
    await page.getByLabel('DNI').fill('71000002')
    await page.getByLabel('Contraseña', { exact: true }).fill(temporary)
    await page.getByRole('button', { name: 'Ingresar' }).click()
    await expect(page).toHaveURL(/\/cambiar-contrasena$/)
  })
})

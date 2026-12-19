import { readFile } from 'node:fs/promises'
import { expect, test } from './fixtures'
import { login, USERS } from './helpers'

const header = 'DNI;Nombres;Apellidos;Correo;Rol;Grado y sección'

function csv(lines: string[]) {
  return { name: 'lista-3B.csv', mimeType: 'text/csv', buffer: Buffer.from('\uFEFF' + [header, ...lines].join('\r\n'), 'utf-8') }
}

test.describe.serial('Carga masiva de usuarios', () => {
  test('E2E-IMP-01: revisa, crea los nuevos y entrega las contraseñas temporales', async ({ page }) => {
    await login(page, USERS.admin.dni)
    await page.goto('/usuarios')
    await page.getByRole('link', { name: 'Carga masiva' }).click()
    await expect(page.getByRole('heading', { name: 'Carga masiva de usuarios' })).toBeVisible()

    const template = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Descargar plantilla' }).click()
    expect((await template).suggestedFilename()).toBe('plantilla-usuarios.csv')

    await page.locator('#import-file').setInputFiles(
      csv([
        '74000001;Lucía;Ramos Vega;;Estudiante;3.° B',
        '74000002;Mateo;Ríos Paz;;Estudiante;3.° B',
        '123;Sin;DNI;;Estudiante;',
      ]),
    )
    await expect(page.getByText('Todavía no se guardó nada.')).toBeVisible()
    await expect(page.getByText('El DNI debe tener 8 dígitos.')).toBeVisible()
    await page.getByRole('button', { name: /Todas/ }).click()
    await expect(page.getByRole('row')).toHaveCount(4)

    await page.getByRole('button', { name: 'Crear 2 usuarios' }).click()
    await expect(page.getByText('Carga completada')).toBeVisible()
    await expect(page.getByText(/2 usuarios nuevos/)).toBeVisible()

    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Descargar contraseñas (2)' }).click()
    const file = await download
    const content = await readFile((await file.path())!, 'utf-8')
    expect(content).toContain('74000001')
    expect(content).toMatch(/Contraseña temporal/)
  })

  test('E2E-IMP-02: al volver a subir la lista con uno más solo crea el nuevo; las diferencias se eligen', async ({ page }) => {
    await login(page, USERS.admin.dni)
    await page.goto('/usuarios/carga')
    await page.locator('#import-file').setInputFiles(
      csv([
        '74000001;Lucía;Ramos Vega;;Estudiante;3.° B',
        '74000002;Mateo;Ríos Paz;;Estudiante;4.° A',
        '74000003;Sofía;León Cruz;;Estudiante;3.° B',
      ]),
    )
    await expect(page.getByText('Este archivo ya se cargó antes')).toHaveCount(0)
    await expect(page.getByText(/Grado y sección:/)).toBeVisible()
    await page.getByLabel('Actualizar').check()
    await page.getByRole('button', { name: 'Crear 1 usuario y actualizar 1' }).click()
    await expect(page.getByText(/1 usuario nuevo, 1 actualizado, 1 sin cambios/)).toBeVisible()

    await page.goto('/usuarios')
    await page.getByLabel('Grado y sección').selectOption('3.° B')
    await expect(page.getByText('Sofía León Cruz').first()).toBeVisible()
    await expect(page.getByText('Mateo Ríos Paz')).toHaveCount(0)
  })
})

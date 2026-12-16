import { expect, test, type Page } from './fixtures'
import { login, platformLogin, USERS } from './helpers'

/**
 * Los reportes impresos ("Guardar como PDF") no deben desbordar la hoja.
 * Se simula el ancho útil de una hoja A4 (vertical: 182 mm ≈ 688 px; horizontal: 273 mm ≈ 1032 px).
 */
const A4_VERTICAL = 688
const A4_HORIZONTAL = 1032
// Acta: A4 con márgenes de 30 mm (izq.) y 25 mm (der.) → 155 mm de ancho útil ≈ 586 px
const A4_ACTA = 586

async function expectFitsPrintedPage(page: Page, width: number) {
  await page.setViewportSize({ width, height: 1000 })
  await page.emulateMedia({ media: 'print' })
  const measure = () =>
    page.evaluate(() => {
      const limit = document.documentElement.clientWidth + 1
      const tables = [...document.querySelectorAll('table')]
        .filter((t) => t.getBoundingClientRect().width > 0)
        .map((t) => Math.round(t.getBoundingClientRect().right))
      return { page: document.documentElement.scrollWidth, limit, tablesOutside: tables.filter((r) => r > limit) }
    })
  // Se espera a que el navegador termine de reacomodar la página tras pasar a modo impresión (Firefox tarda más)
  await expect.poll(async () => {
    const o = await measure()
    return o.tablesOutside.length === 0 && o.page <= o.limit
  }).toBe(true)
  const overflow = await measure()
  expect(overflow.tablesOutside, `tablas fuera de la hoja (límite ${overflow.limit}px)`).toEqual([])
  expect(overflow.page).toBeLessThanOrEqual(overflow.limit)
  await page.emulateMedia({ media: 'screen' })
}

test.describe('Impresión de reportes (PDF)', () => {
  test('E2E-PRINT-01: la calidad del servicio cabe en una hoja A4 vertical', async ({ page }) => {
    await platformLogin(page)
    await page.goto('/plataforma/calidad')
    await page.getByRole('region', { name: 'Calidad de los datos' }).waitFor()
    await expectFitsPrintedPage(page, A4_VERTICAL)
  })

  test('E2E-PRINT-02: la auditoría se imprime en horizontal y su tabla cabe completa', async ({ page }) => {
    await login(page, USERS.admin.dni)
    await page.goto('/auditoria')
    await expect(page.getByRole('table')).toBeVisible()
    // La página de Auditoría usa la hoja horizontal (CSS @page)
    expect(await page.locator('.print-landscape').count()).toBe(1)
    await expectFitsPrintedPage(page, A4_HORIZONTAL)
    await page.emulateMedia({ media: 'print' })
    await expect(page.getByRole('columnheader', { name: 'Descripción' })).toBeVisible()
  })

  test('E2E-PRINT-04: los reportes se imprimen en horizontal y caben en la hoja', async ({ page }) => {
    await login(page, USERS.admin.dni)
    await page.goto('/reportes')
    await page.getByRole('button', { name: 'Todo' }).click()
    await expect(page).toHaveURL(/periodo=todo/)
    await expect(page.getByText('Preparando el reporte…')).toHaveCount(0)
    await expect(page.getByRole('table', { name: 'Reporte de incidencias' })).toBeVisible()
    expect(await page.locator('.print-landscape').count()).toBe(1)
    await expectFitsPrintedPage(page, A4_HORIZONTAL)
  })

  test('E2E-PRINT-03: el acta cabe en una hoja A4 vertical', async ({ page }) => {
    await login(page, USERS.admin.dni)
    await page.goto('/incidencias/ER-2026-0004/acta/ACT-2026-0004-02')
    await page.getByRole('article').waitFor()
    await expectFitsPrintedPage(page, A4_ACTA)
  })

  test('E2E-PRINT-05: el acta usa texto justificado y una hoja A4 con márgenes de documento formal', async ({ page, browserName }) => {
    await login(page, USERS.admin.dni)
    await page.goto('/incidencias/ER-2026-0004/acta/ACT-2026-0004-02')
    const acta = page.getByRole('article')
    await expect(acta).toHaveAttribute('lang', 'es')
    await expect(acta.getByText(/^Se deja constancia/)).toHaveCSS('text-align', 'justify')
    await expect(acta.getByText('La familia solicitó orientación', { exact: false })).toHaveCSS('text-align', 'justify')
    // La regla @page del acta: A4, 25 mm y 30 mm a la izquierda, con numeración de páginas
    const rule = await page.evaluate(() => {
      for (const sheet of document.styleSheets) {
        const find = (rules: CSSRuleList): string | null => {
          for (const r of rules) {
            if (r instanceof CSSPageRule && r.selectorText === 'acta') return r.cssText
            if ('cssRules' in r && (r as CSSGroupingRule).cssRules) {
              const found = find((r as CSSGroupingRule).cssRules)
              if (found) return found
            }
          }
          return null
        }
        const found = find(sheet.cssRules)
        if (found) return found
      }
      return null
    })
    expect(rule?.toLowerCase()).toContain('size: a4')
    expect(rule).toContain('margin: 25mm 25mm 25mm 30mm')
    // "Página X de Y" usa los márgenes de página de CSS (@bottom-right), que solo implementan Chrome y Edge.
    // Limitación conocida y documentada: en Firefox y Safari el acta se imprime sin numeración de páginas.
    if (browserName === 'chromium') expect(rule).toContain('counter(pages)')
    else test.info().annotations.push({ type: 'limitación', description: `${browserName}: sin numeración de páginas al imprimir` })
  })
})

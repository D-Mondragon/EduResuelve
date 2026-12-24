import { defineConfig, devices } from '@playwright/test'

const API_PORT = 54330
const WEB_PORT = 5180
const PROD = process.env.E2E_PROD === '1'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  // En CI se permite 1 reintento: una prueba que pasa al reintentar queda marcada como "flaky" en el informe
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  // En CI, el reporter "github" publica cada falla como anotación visible en el run
  reporter: process.env.CI
    ? [['github'], ['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    locale: 'es-PE',
    timezoneId: 'America/Lima',
    trace: 'retain-on-failure',
    // El service worker (PWA) solo se activa en pwa.spec.ts: en el resto guardaría la app entre pruebas
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
  },
  // E2E_BROWSER=firefox|webkit|edge ejecuta toda la suite de escritorio en ese navegador (compatibilidad).
  // Se usa desde scripts/e2e-browsers.mjs: cada navegador corre con una base de datos nueva.
  projects: process.env.E2E_BROWSER
    ? [
        {
          name: process.env.E2E_BROWSER,
          use:
            process.env.E2E_BROWSER === 'firefox'
              ? { ...devices['Desktop Firefox'] }
              : process.env.E2E_BROWSER === 'webkit'
                ? { ...devices['Desktop Safari'] }
                : { ...devices['Desktop Edge'], channel: 'msedge' },
          testIgnore: /responsive\.spec\.ts/,
        },
      ]
    : [
        { name: 'escritorio', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive\.spec\.ts/ },
        { name: 'movil', use: { ...devices['Pixel 7'] }, testMatch: /responsive\.spec\.ts/ },
      ],
  webServer: [
    {
      // API local en memoria: cada ejecución parte de los datos demo
      command: `node scripts/local-api.mjs --memory`,
      env: { LOCAL_API_PORT: String(API_PORT) },
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // E2E_PROD=1 (CI): build de producción servido con las mismas cabeceras que Vercel, incluida la CSP.
      // Sin la variable: servidor de desarrollo (más rápido para trabajar en local).
      command: PROD
        ? `npx vite build --outDir dist-e2e --emptyOutDir && npx vite preview --outDir dist-e2e --port ${WEB_PORT} --strictPort`
        : `npx vite --port ${WEB_PORT} --strictPort`,
      env: {
        VITE_SUPABASE_URL: `http://localhost:${API_PORT}`,
        VITE_SUPABASE_ANON_KEY: 'e2e-key',
        // Servicio de evidencias (en producción lo atiende el Worker en el mismo origen)
        VITE_STORAGE_URL: `http://localhost:${API_PORT}`,
      },
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: PROD ? 180_000 : 60_000,
    },
  ],
})

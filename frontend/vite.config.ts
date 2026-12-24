import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'

const PRODUCTION_API = 'https://wppxrarbapuseglglptm.supabase.co'

/**
 * Cabeceras de seguridad de producción (vercel.json) para `vite preview`, así las pruebas E2E
 * sobre el build (E2E_PROD=1) usan la misma política CSP que el sitio publicado.
 * Solo se adapta el origen de la API (local en las pruebas) y se omite el paso a https.
 */
function productionHeaders(apiUrl: string | undefined): Record<string, string> {
  const vercel = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf-8')) as {
    headers: { source: string; headers: { key: string; value: string }[] }[]
  }
  const all = vercel.headers.find((h) => h.source === '/(.*)')?.headers ?? []
  const headers = Object.fromEntries(all.map((h) => [h.key, h.value]))
  const csp = headers['Content-Security-Policy']
  if (csp && apiUrl) {
    headers['Content-Security-Policy'] = csp
      .replace(PRODUCTION_API, new URL(apiUrl).origin)
      .replace(/;\s*upgrade-insecure-requests/, '')
  }
  return headers
}

/** Archivos del build que la app guarda para abrir sin conexión (no se incluyen las cabeceras ni el SW). */
function listBuildFiles(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return listBuildFiles(path, base)
    const file = relative(base, path).replaceAll('\\', '/')
    return /^(sw\.js|_headers|robots\.txt)$/.test(file) || file.endsWith('.map') ? [] : [file]
  })
}

/**
 * Service worker de la PWA (src/sw/sw.ts): se compila al final del build y se le antepone la lista
 * de archivos de la app y una versión derivada de su contenido. Si cambia cualquier archivo, cambia
 * sw.js y el navegador ofrece la actualización.
 */
function serviceWorker(): Plugin {
  let root = process.cwd()
  let outDir = 'dist'
  return {
    name: 'eduresuelve-sw',
    apply: 'build',
    configResolved(config) {
      root = config.root
      outDir = resolve(config.root, config.build.outDir)
    },
    async closeBundle() {
      const files = listBuildFiles(outDir).sort()
      const hash = createHash('sha256')
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)))
      const version = hash.digest('hex').slice(0, 12)
      const { build } = await import('rolldown')
      const output = join(outDir, 'sw.js')
      await build({
        input: resolve(root, 'src/sw/sw.ts'),
        platform: 'browser',
        logLevel: 'warn',
        output: { file: output, format: 'iife', minify: true },
      })
      const precache = ['/index.html', ...files.filter((file) => file !== 'index.html').map((file) => `/${file}`)]
      const header = `self.__VERSION=${JSON.stringify(version)};self.__PRECACHE=${JSON.stringify(precache)};\n`
      writeFileSync(output, header + readFileSync(output, 'utf-8'))
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env }
  return {
    plugins: [react(), tailwindcss(), serviceWorker()],
    preview: { headers: productionHeaders(env.VITE_SUPABASE_URL) },
  }
})

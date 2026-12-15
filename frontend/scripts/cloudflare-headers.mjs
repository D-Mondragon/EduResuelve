// Genera dist/_headers (formato de Cloudflare) a partir de las cabeceras de vercel.json,
// que sigue siendo la única fuente: la usan las pruebas, `vite preview` y Vercel.
// Uso: node scripts/cloudflare-headers.mjs  (después de `vite build`)
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Convierte un patrón de Vercel ("/(.*)", "/assets/(.*)") al de Cloudflare ("/*", "/assets/*"). */
export function toCloudflarePattern(source) {
  const pattern = source.replaceAll('(.*)', '*')
  if (/[()[\]?+^$|\\]/.test(pattern)) {
    throw new Error(`Patrón de vercel.json no convertible a _headers: ${source}`)
  }
  return pattern
}

/** Devuelve el contenido del archivo _headers para la configuración de Vercel dada. */
export function toCloudflareHeaders(vercel) {
  const seen = new Map()
  const blocks = (vercel.headers ?? []).map(({ source, headers }) => {
    const pattern = toCloudflarePattern(source)
    for (const { key } of headers) {
      // Cloudflare une con comas una cabecera repetida en dos reglas que coinciden: lo evitamos
      const name = key.toLowerCase()
      if (seen.has(name) && seen.get(name) !== pattern) {
        throw new Error(`La cabecera ${key} aparece en dos reglas (${seen.get(name)} y ${pattern})`)
      }
      seen.set(name, pattern)
    }
    return [pattern, ...headers.map(({ key, value }) => `  ${key}: ${value}`)].join('\n')
  })
  return blocks.join('\n\n') + '\n'
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = new URL('../', import.meta.url)
  const dist = new URL('dist/', root)
  if (!existsSync(dist)) {
    console.error('No existe dist/: ejecuta primero `vite build`.')
    process.exit(1)
  }
  const vercel = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf-8'))
  writeFileSync(new URL('_headers', dist), toCloudflareHeaders(vercel))
  console.log('dist/_headers generado desde vercel.json')
}

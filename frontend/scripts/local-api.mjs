// Emulador local de la API RPC de Supabase (PostgREST) sobre PGlite.
// Permite desarrollar y probar sin conexión a Supabase.
//   npm run api:local          → inicia en http://localhost:54321
//   npm run api:local -- --reset → borra la base local y vuelve a sembrar
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleEvidenceRequest, RpcError } from '../worker/storage.ts'
import { callRpc, createDatabase, readSql } from './pglite-db.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const dataDir = resolve(here, '../.local-db')
const port = Number(process.env.LOCAL_API_PORT ?? 54321)
const inMemory = process.argv.includes('--memory')

if (process.argv.includes('--reset') && !inMemory) {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(resolve(here, '../.local-db-evidencias'), { recursive: true, force: true })
  console.log('Base local eliminada; se volverá a crear con los datos demo.')
}

const db = await createDatabase(inMemory ? {} : { dataDir })

// --demo: agrega las 40 incidencias simuladas de 04_demo_ampliado.sql (idempotente; 12 de convivencia)
if (process.argv.includes('--demo')) {
  await db.exec(readSql('04_demo_ampliado.sql'))
  console.log('Datos de demostración ampliados cargados (40 incidencias simuladas, 12 de convivencia).')
}

// Cuenta de la plataforma (administra colegios y licencias). SOLO en el emulador local:
// no está en 03_seed.sql para que nunca llegue a producción con una contraseña conocida.
const LOCAL_PLATFORM_DNI = '70000099'
const platform = await db.query('select 1 from app.users where dni = $1 and institution_id is null', [LOCAL_PLATFORM_DNI])
if (platform.rows.length === 0) {
  await db.query(
    `select app.create_platform_user($1, 'Equipo', 'EduResuelve', 'plataforma@example.com', 'EduResuelve2026')`,
    [LOCAL_PLATFORM_DNI],
  )
  await db.query('update app.users set must_change_password = false where dni = $1 and institution_id is null', [LOCAL_PLATFORM_DNI])
}
console.log(`Cuenta de plataforma local: DNI ${LOCAL_PLATFORM_DNI} · contraseña EduResuelve2026`)

// Servicio de evidencias local: el mismo código del Worker con un bucket en memoria
// (--memory) o en .local-db-evidencias/. Igual que R2, rechaza un archivo cuya huella no coincide.
const bucketDir = inMemory ? null : resolve(here, '../.local-db-evidencias')
const memoryBucket = new Map()
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')
const bucket = {
  async put(key, value, options) {
    const bytes = Buffer.from(value)
    if (sha256Hex(bytes) !== options.sha256) throw new Error('La huella SHA-256 no coincide')
    if (bucketDir) {
      const file = resolve(bucketDir, key)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
    } else memoryBucket.set(key, bytes)
  },
  async get(key) {
    let bytes = memoryBucket.get(key)
    if (bucketDir && existsSync(resolve(bucketDir, key))) bytes = readFileSync(resolve(bucketDir, key))
    if (!bytes) return null
    return { body: new Blob([bytes]).stream(), size: bytes.length }
  },
}
// Clave del servicio local (cambia en cada inicio); en producción es el secreto STORAGE_SECRET del Worker
const storageSecret = randomBytes(32).toString('hex')
await db.query(
  `insert into app.service_secrets (name, secret_hash) values ('storage', $1)
   on conflict (name) do update set secret_hash = excluded.secret_hash`,
  [sha256Hex(storageSecret)],
)

function statusFor(code) {
  if (typeof code === 'string' && /^PT\d{3}$/.test(code)) return Number(code.slice(2))
  if (code === 'P0001' || /^2[23]/.test(code ?? '')) return 400
  if (code === 'PGRST202') return 404
  return 500
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// Serializa las llamadas: PGlite es de una sola conexión
let queue = Promise.resolve()

function serialRpc(fn, args) {
  const run = queue.then(async () => {
    try {
      return await callRpc(db, fn, args)
    } catch (error) {
      throw new RpcError(error.message, error.code ?? 'XX000', statusFor(error.code))
    }
  })
  queue = run.catch(() => undefined)
  return run
}

async function serveEvidence(req, res) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]]),
    body: req.method === 'PUT' ? body : undefined,
  })
  const response = await handleEvidenceRequest(request, {
    bucket,
    rpc: serialRpc,
    secret: storageSecret,
    cors: { ...corsHeaders, 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Expose-Headers': 'X-Evidence-SHA256' },
  })
  if (!response) {
    res.writeHead(404, { ...corsHeaders, 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: 'PGRST202', message: 'Ruta no encontrada' }))
    return
  }
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
  console.log(`${response.status} ${req.method} ${req.url}`)
}

const server = createServer((req, res) => {
  if (req.url?.startsWith('/api/evidencias/')) {
    serveEvidence(req, res).catch((error) => {
      res.writeHead(500, { ...corsHeaders, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 'XX000', message: error.message }))
    })
    return
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders)
    res.end()
    return
  }
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json' })
    res.end('{"ok":true}')
    return
  }
  const match = req.url?.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/)
  if (req.method !== 'POST' || !match) {
    res.writeHead(404, { ...corsHeaders, 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: 'PGRST202', message: 'Ruta no encontrada' }))
    return
  }

  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    queue = queue.then(async () => {
      const started = Date.now()
      try {
        const args = body ? JSON.parse(body) : {}
        const result = await callRpc(db, match[1], args)
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json' })
        res.end(JSON.stringify(result ?? null))
        console.log(`200 ${match[1]} ${Date.now() - started}ms`)
      } catch (error) {
        const status = statusFor(error.code)
        res.writeHead(status, { ...corsHeaders, 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: error.code ?? 'XX000', message: error.message, details: null, hint: null }))
        console.log(`${status} ${match[1]} ${error.code}: ${error.message}`)
      }
    })
  })
})

server.listen(port, () => {
  console.log(`API local de EduResuelve en http://localhost:${port} (${inMemory ? 'memoria' : dataDir})`)
  console.log('Usuarios demo: DNI 70000001 … 70000008 · contraseña EduResuelve2026')
})

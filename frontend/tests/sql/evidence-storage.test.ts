import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { handleEvidenceRequest, matchesSignature, RpcError, statusForCode, type EvidenceBucket } from '../../worker/storage'
import { PNG_BASE64, setupDb, type TestDb } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */

// El código del Worker (worker/storage.ts) contra la base de datos real, con un bucket simulado
// que, como R2, rechaza un archivo cuya huella SHA-256 no coincide.
const SECRET = 'clave-del-servicio-de-pruebas-0123456789abcdef'
const PNG = Buffer.from(PNG_BASE64, 'base64')
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

class FakeBucket implements EvidenceBucket {
  objects = new Map<string, Uint8Array>()
  async put(key: string, value: ArrayBuffer, options: { sha256: string }) {
    const bytes = new Uint8Array(value)
    if (sha(bytes) !== options.sha256) throw new Error('La huella no coincide')
    this.objects.set(key, bytes)
  }
  async get(key: string) {
    const bytes = this.objects.get(key)
    return bytes ? { body: new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), size: bytes.length } : null
  }
}

describe('Servicio de evidencias (Worker + R2)', () => {
  let t: TestDb
  let admin: string
  let bucket: FakeBucket

  const deps = () => ({
    bucket,
    secret: SECRET,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      try {
        return await t.rpc(fn, args)
      } catch (error: any) {
        throw new RpcError(error.message, error.code, statusForCode(error.code, 500))
      }
    },
  })

  const call = (method: string, id: number, token: string, body?: Uint8Array) =>
    handleEvidenceRequest(
      new Request(`https://eduresuelve.test/api/evidencias/${id}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Length': String(body.length) } : {}) },
        body: body as Uint8Array<ArrayBuffer> | undefined,
      }),
      deps(),
    ) as Promise<Response>

  async function begin(bytes: Uint8Array, mimeType = 'image/png', code = 'ER-2026-0003') {
    const { id } = await t.rpc('evidence_begin', {
      p_token: admin, p_code: code,
      p_meta: { fileName: 'foto.png', mimeType, sizeBytes: bytes.length, evidenceType: 'Imagen', description: 'Foto', sha256: sha(bytes) },
    })
    return id as number
  }

  beforeEach(async () => {
    t = await setupDb()
    admin = await t.login('greta')
    bucket = new FakeBucket()
    await t.db.query(`insert into app.service_secrets (name, secret_hash) values ('storage', encode(extensions.digest($1, 'sha256'), 'hex'))`, [SECRET])
  })

  it('CP-STO-01: sube el archivo al bucket, lo confirma y lo entrega a quien puede verlo', async () => {
    const id = await begin(PNG)
    const put = await call('PUT', id, admin, PNG)
    expect(put.status).toBe(200)
    expect(bucket.objects.size).toBe(1)
    const [key] = bucket.objects.keys()
    expect(key).toMatch(/^00000000-0000-4000-b000-000000000001\/ER-2026-0003\//)

    const get = await call('GET', id, admin)
    expect(get.status).toBe(200)
    expect(get.headers.get('Content-Type')).toBe('image/png')
    expect(get.headers.get('Cache-Control')).toBe('private, no-store')
    expect(get.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect(Buffer.from(await get.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('CP-STO-02: rechaza el archivo si su contenido no coincide con el tipo y descarta la carga', async () => {
    const fake = new TextEncoder().encode('esto no es un png')
    const id = await begin(fake)
    const put = await call('PUT', id, admin, fake)
    expect(put.status).toBe(400)
    expect((await put.json()).message).toContain('no coincide con su tipo')
    expect(bucket.objects.size).toBe(0)
    expect((await t.db.query('select 1 from app.evidences where id = $1', [id])).rows).toHaveLength(0)
  })

  it('CP-STO-03: si el archivo llega alterado (huella distinta), R2 lo rechaza', async () => {
    const id = await begin(PNG)
    const altered = Uint8Array.from(PNG)
    altered[altered.length - 1] ^= 0xff
    const put = await call('PUT', id, admin, altered)
    expect(put.status).toBe(400)
    expect((await put.json()).message).toContain('huella')
    expect(bucket.objects.size).toBe(0)
  })

  it('CP-STO-04: sin sesión, con otra sesión o sin permiso de ver, no sube ni entrega nada', async () => {
    const id = await begin(PNG)
    expect((await call('PUT', id, '', PNG)).status).toBe(401)
    const student = await t.login('bruno')
    expect((await call('PUT', id, student, PNG)).status).toBe(404)
    expect(bucket.objects.size).toBe(0)

    expect((await call('PUT', id, admin, PNG)).status).toBe(200)
    expect((await call('GET', id, student)).status).toBe(404)
    expect((await call('GET', id, 'token-inventado')).status).toBe(401)
  })

  it('CP-STO-05: tamaño distinto al declarado o mayor a 10 MB', async () => {
    const id = await begin(PNG)
    expect((await call('PUT', id, admin, PNG.subarray(0, 10))).status).toBe(400)
    const big = new Uint8Array(10 * 1024 * 1024 + 1)
    expect((await call('PUT', id, admin, big)).status).toBe(413)
  })

  it('CP-STO-06: rutas y métodos ajenos al servicio', async () => {
    expect(await handleEvidenceRequest(new Request('https://eduresuelve.test/api/otra'), deps())).toBeNull()
    expect((await call('DELETE', 1, admin)).status).toBe(405)
  })

  it('CP-STO-07: reconoce la firma real de cada tipo permitido', () => {
    expect(matchesSignature('application/pdf', new TextEncoder().encode('%PDF-1.7'))).toBe(true)
    expect(matchesSignature('image/jpeg', Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toBe(true)
    expect(matchesSignature('image/png', PNG.subarray(0, 8))).toBe(true)
    expect(matchesSignature('application/vnd.openxmlformats-officedocument.wordprocessingml.document', Uint8Array.of(0x50, 0x4b, 3, 4))).toBe(true)
    expect(matchesSignature('image/png', Uint8Array.of(0xff, 0xd8, 0xff))).toBe(false)
    expect(matchesSignature('application/zip', Uint8Array.of(0x50, 0x4b, 3, 4))).toBe(false)
  })
})

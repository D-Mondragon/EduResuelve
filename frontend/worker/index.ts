// Worker de Cloudflare: sirve la app (archivos estáticos) y el servicio de evidencias en /api/*.
// Solo las rutas /api/* llegan aquí (run_worker_first en wrangler.jsonc); el resto lo sirve
// directamente Cloudflare desde dist/ con las cabeceras de dist/_headers.
import { handleEvidenceRequest, supabaseRpc, type EvidenceBucket } from './storage.ts'

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> }
  EVIDENCIAS: EvidenceBucket
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
  STORAGE_SECRET: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname.startsWith('/api/')) {
      if (!env.STORAGE_SECRET || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
        return new Response(JSON.stringify({ code: 'CONFIG', message: 'El servicio de evidencias no está configurado.' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        })
      }
      const response = await handleEvidenceRequest(request, {
        bucket: env.EVIDENCIAS,
        rpc: supabaseRpc(env.SUPABASE_URL, env.SUPABASE_ANON_KEY),
        secret: env.STORAGE_SECRET,
      })
      return (
        response ??
        new Response(JSON.stringify({ code: 'PGRST202', message: 'Ruta no encontrada' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        })
      )
    }
    return env.ASSETS.fetch(request)
  },
}

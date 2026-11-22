/**
 * Art of Matcha — Cloudflare Worker entry.
 *
 * One Worker serves the whole site:
 *   /api/*   → this code (wrangler.jsonc: assets.run_worker_first = ["/api/*"])
 *   anything else → the built React app in dist/ via the ASSETS binding (unchanged behaviour,
 *                   including the single-page-application fallback)
 */

import { loadConfig, type Env } from './env';
import { ApiError } from './http/errors';
import { checkCors } from './http/cors';
import { errorResponse, withHeaders } from './http/respond';
import { Router, type RequestContext } from './http/router';
import { createLogger, type LogSink } from './lib/log';
import { catalogImport, catalogPreview } from './routes/catalogDev';
import { squareDiagnostics } from './routes/diagnostics';
import { health } from './routes/health';
import { cartQuote, menu } from './routes/menu';

export const router = new Router()
  .get('/api/health', health)
  .get('/api/menu', menu)
  .post('/api/cart/quote', cartQuote)
  .get('/api/dev/square', squareDiagnostics)
  .get('/api/dev/catalog/preview', catalogPreview)
  .post('/api/dev/catalog/import', catalogImport);
// Future (not implemented yet — see worker/services/): orders, checkout, newsletter, reservations.

export interface WorkerDeps {
  fetch?: typeof fetch;
  logSink?: LogSink;
}

export function createWorker(deps: WorkerDeps = {}) {
  const outbound: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));

  async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
    const requestId = request.headers.get('cf-ray') ?? crypto.randomUUID();
    const config = loadConfig(env);
    const log = createLogger({ requestId, env: config.appEnv }, deps.logSink);
    const started = Date.now();
    let cors: Record<string, string> = {};
    let res: Response;
    try {
      const decision = checkCors(request, url, config.allowedOrigins);
      cors = decision.headers;
      if (decision.preflight) res = decision.preflight;
      else {
        const handler = router.resolve(request.method, url.pathname);
        const ctx: RequestContext = { request, url, env, config, requestId, log, fetch: outbound };
        res = await handler(ctx);
      }
    } catch (e) {
      if (e instanceof ApiError) {
        res = errorResponse(e, requestId);
        if (e.status >= 500) log.warn('api_error', { code: e.code, status: e.status });
      } else {
        log.error('unhandled_error', { errorName: (e as Error)?.name, errorMessage: (e as Error)?.message });
        res = errorResponse(new ApiError(500, 'internal_error', 'Something went wrong. Please try again.'), requestId);
      }
    }
    // Path only — query strings may carry personal data.
    log.info('request', { method: request.method, path: url.pathname, status: res.status, durationMs: Date.now() - started });
    return withHeaders(res, { ...cors, 'X-Request-Id': requestId });
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handleApi(request, env, url);
      return env.ASSETS.fetch(request);
    },
  };
}

export default createWorker();

import { ApiError } from './errors';

/**
 * CORS: the website calls the API from its own origin, which is always allowed. Other origins
 * (e.g. the Vite dev server, a staging domain) must be listed in ALLOWED_ORIGINS. Requests from
 * anywhere else are rejected before any route runs. No cookies/credentials are ever allowed.
 */

const ALLOW_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
const ALLOW_HEADERS = 'Content-Type, Authorization, Idempotency-Key, X-Order-Token, X-Reservation-Token';

export interface CorsDecision {
  /** Headers to add to the response (empty for same-origin / no Origin). */
  headers: Record<string, string>;
  /** A complete response for preflight requests. */
  preflight?: Response;
}

export function checkCors(request: Request, url: URL, allowedOrigins: string[]): CorsDecision {
  const origin = request.headers.get('Origin');
  const isPreflight = request.method === 'OPTIONS' && request.headers.has('Access-Control-Request-Method');

  // No Origin header: same-origin navigation, curl, server-to-server. Nothing to add.
  if (!origin) {
    if (isPreflight) throw new ApiError(403, 'forbidden_origin', 'Cross-origin request not allowed.');
    return { headers: {} };
  }
  const allowed = origin === url.origin || allowedOrigins.includes(origin);
  if (!allowed) throw new ApiError(403, 'forbidden_origin', 'This origin is not allowed to use the API.', undefined, { Vary: 'Origin' });

  const headers: Record<string, string> = origin === url.origin ? {} : { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  if (isPreflight) {
    return {
      headers,
      preflight: new Response(null, {
        status: 204,
        headers: { ...headers, 'Access-Control-Allow-Methods': ALLOW_METHODS, 'Access-Control-Allow-Headers': ALLOW_HEADERS, 'Access-Control-Max-Age': '600' },
      }),
    };
  }
  return { headers };
}

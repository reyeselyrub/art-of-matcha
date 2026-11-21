import { ApiError, notFound } from '../http/errors';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { SquareApiError, SquareClient, SquareNetworkError } from '../square/client';

/**
 * GET /api/dev/square — development-only Square Sandbox connectivity check.
 *
 * - Exists only when APP_ENV=development AND SQUARE_ENVIRONMENT=sandbox; otherwise it is a 404,
 *   indistinguishable from any unknown path.
 * - Requires `Authorization: Bearer <DIAGNOSTICS_TOKEN>`.
 * - Calls ListLocations (read-only): proves the access token authenticates, then confirms the
 *   configured SQUARE_LOCATION_ID belongs to that account and is active. No payments, no writes.
 * - Responses never include the access token or the diagnostics token.
 */
export async function squareDiagnostics(ctx: RequestContext): Promise<Response> {
  const { config, request, log } = ctx;
  if (config.appEnv !== 'development' || config.square.environment !== 'sandbox') throw notFound();

  if (!config.diagnosticsToken)
    throw new ApiError(503, 'diagnostics_disabled', 'Set DIAGNOSTICS_TOKEN in .dev.vars to enable this check.');
  const auth = request.headers.get('Authorization') ?? '';
  const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!supplied || !timingSafeEqual(supplied, config.diagnosticsToken))
    throw new ApiError(401, 'unauthorized', 'Missing or wrong diagnostics token.', undefined, { 'WWW-Authenticate': 'Bearer' });

  if (config.issues.length)
    throw new ApiError(503, 'square_not_configured', 'Square credentials are missing or invalid.', {
      issues: config.issues.map(({ key, problem, message }) => ({ key, problem, message })),
    });

  const { accessToken, locationId } = config.square as Required<typeof config.square>;
  const square = new SquareClient({ environment: 'sandbox', accessToken, fetch: ctx.fetch });
  const base = { environment: square.environment, apiHost: new URL(square.baseUrl).host, apiVersion: square.apiVersion };

  let locations;
  const started = Date.now();
  try {
    locations = await square.listLocations();
  } catch (e) {
    if (e instanceof SquareApiError) {
      log.warn('square_check_failed', { status: e.status, squareCode: e.code });
      if (e.isAuthError)
        throw new ApiError(502, 'square_unauthorized', 'Square rejected the access token. Check SQUARE_ACCESS_TOKEN is the Sandbox token for this application.', { square: { ...base, authenticated: false, status: e.status, code: e.code } });
      if (e.status === 403)
        throw new ApiError(502, 'square_forbidden', 'The token is valid but lacks permission to read locations (MERCHANT_PROFILE_READ).', { square: { ...base, authenticated: true, status: e.status, code: e.code } });
      throw new ApiError(502, 'square_error', 'Square returned an error.', { square: { ...base, status: e.status, code: e.code } });
    }
    if (e instanceof SquareNetworkError) {
      log.warn('square_check_unreachable', { reason: e.reason });
      throw new ApiError(504, 'square_unreachable', e.message + '.', { square: base });
    }
    throw e;
  }
  const latencyMs = Date.now() - started;

  const loc = locations.find((l) => l.id === locationId);
  if (!loc) {
    log.warn('square_location_not_found', { locationCount: locations.length });
    return json(
      {
        ok: false,
        code: 'location_not_found',
        message: 'Authenticated, but SQUARE_LOCATION_ID is not one of this account’s locations.',
        square: { ...base, authenticated: true, latencyMs, availableLocations: locations.map((l) => ({ id: l.id, name: l.name, status: l.status })) },
      },
      422,
    );
  }
  const active = loc.status === 'ACTIVE';
  log.info('square_check_ok', { latencyMs, locationActive: active });
  return json(
    {
      ok: active,
      ...(active ? {} : { code: 'location_inactive', message: 'The configured location exists but is not ACTIVE.' }),
      square: {
        ...base,
        authenticated: true,
        latencyMs,
        location: { id: loc.id, name: loc.name, status: loc.status, country: loc.country, currency: loc.currency, timezone: loc.timezone },
        locationCount: locations.length,
      },
    },
    active ? 200 : 422,
  );
}

/** Constant-time string comparison (avoids leaking the token through response timing). */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

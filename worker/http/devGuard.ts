import type { AppConfig } from '../env';
import { ApiError, notFound } from './errors';
import type { RequestContext } from './router';

/**
 * Gate for development-only endpoints (/api/dev/*):
 *   - exist only when APP_ENV=development AND SQUARE_ENVIRONMENT=sandbox (otherwise a plain 404)
 *   - require `Authorization: Bearer <DIAGNOSTICS_TOKEN>` (constant-time comparison)
 *   - require complete Square configuration
 * Returns the validated Square settings.
 */
export function requireDevAccess(ctx: RequestContext): Required<AppConfig['square']> {
  const { config, request } = ctx;
  if (config.appEnv !== 'development' || config.square.environment !== 'sandbox') throw notFound();

  if (!config.diagnosticsToken)
    throw new ApiError(503, 'diagnostics_disabled', 'Set DIAGNOSTICS_TOKEN in .dev.vars to enable development endpoints.');
  const auth = request.headers.get('Authorization') ?? '';
  const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!supplied || !timingSafeEqual(supplied, config.diagnosticsToken))
    throw new ApiError(401, 'unauthorized', 'Missing or wrong diagnostics token.', undefined, { 'WWW-Authenticate': 'Bearer' });

  if (config.issues.length)
    throw new ApiError(503, 'square_not_configured', 'Square credentials are missing or invalid.', {
      issues: config.issues.map(({ key, problem, message }) => ({ key, problem, message })),
    });
  return config.square as Required<AppConfig['square']>;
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

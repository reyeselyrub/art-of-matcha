import { json } from '../http/respond';
import type { RequestContext } from '../http/router';

/**
 * GET /api/health — public liveness check. Reports whether configuration is complete, never
 * any values. In development it also names missing/invalid variables to speed up setup.
 */
export function health({ config, env }: RequestContext): Response {
  const complete = config.issues.length === 0;
  return json({
    status: 'ok',
    service: 'art-of-matcha-api',
    environment: config.appEnv,
    publicDemoMode: config.publicDemoMode,
    time: new Date().toISOString(),
    checks: {
      config: complete ? 'ok' : 'incomplete',
      square: complete ? 'configured' : 'not_configured',
      kv: env.CHECKOUT_STORE ? 'configured' : 'missing',
      reservationsLedger: env.RESERVATION_LEDGER ? 'configured' : 'missing',
      ...(config.appEnv === 'development' && !complete
        ? { issues: config.issues.map(({ key, problem }) => ({ key, problem })) }
        : {}),
    },
  });
}

import { json } from '../http/respond';
import type { RequestContext } from '../http/router';

/**
 * GET /api/health — public liveness check. Reports whether configuration is complete, never
 * any values. In development it also names missing/invalid variables to speed up setup.
 */
export function health({ config }: RequestContext): Response {
  const complete = config.issues.length === 0;
  return json({
    status: 'ok',
    service: 'art-of-matcha-api',
    environment: config.appEnv,
    time: new Date().toISOString(),
    checks: {
      config: complete ? 'ok' : 'incomplete',
      square: complete ? 'configured' : 'not_configured',
      ...(config.appEnv === 'development' && !complete
        ? { issues: config.issues.map(({ key, problem }) => ({ key, problem })) }
        : {}),
    },
  });
}

import { redact } from '../../worker/lib/log';
import { router } from '../../worker/index';
import { devEnv, setup, TEST_DIAG, TEST_TOKEN } from './helpers';

describe('health check', () => {
  it('returns safe JSON with no-store caching', async () => {
    const { call } = setup();
    const { res, body, text } = await call('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Request-Id')).toBeTruthy();
    expect(body).toMatchObject({ status: 'ok', environment: 'development', checks: { config: 'ok', square: 'configured' } });
    expect(text.includes(TEST_TOKEN)).toBe(false);
    expect(text.includes(TEST_DIAG)).toBe(false);
    expect(text.includes('sandbox-sq0idb')).toBe(false);
  });

  it('names missing variables in development only', async () => {
    const { call } = setup();
    const dev = await call('/api/health', {}, devEnv({ SQUARE_ACCESS_TOKEN: undefined }));
    expect(dev.body.checks).toMatchObject({ config: 'incomplete', square: 'not_configured' });
    expect(dev.body.checks.issues).toEqual([{ key: 'SQUARE_ACCESS_TOKEN', problem: 'missing' }]);

    const prod = await call('/api/health', {}, devEnv({ APP_ENV: 'production', SQUARE_ENVIRONMENT: 'production', SQUARE_ACCESS_TOKEN: undefined }));
    expect(prod.res.status).toBe(200);
    expect(prod.body.environment).toBe('production');
    expect(prod.body.checks.issues).toBe(undefined);
  });
});

describe('routing and error handling', () => {
  it('returns a JSON 404 for unknown API paths (not the website HTML)', async () => {
    const { call } = setup();
    const { res, body } = await call('/api/nope');
    expect(res.status).toBe(404);
    expect(body.error.code).toBe('not_found');
    expect(body.error.requestId).toBeTruthy();
  });

  it('returns 405 with an Allow header for the wrong method', async () => {
    const { call } = setup();
    const { res, body } = await call('/api/health', { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET');
    expect(body.error.code).toBe('method_not_allowed');
  });

  it('turns unexpected exceptions into a generic 500 and logs without secrets', async () => {
    router.get('/api/__test_throw', () => {
      throw new Error(`boom Bearer ${TEST_TOKEN}`);
    });
    const { call, logs } = setup();
    const { res, body, text } = await call('/api/__test_throw');
    expect(res.status).toBe(500);
    expect(body.error).toMatchObject({ code: 'internal_error', message: 'Something went wrong. Please try again.' });
    expect(text.includes('boom')).toBe(false);
    expect(logs.some((l) => l.includes('unhandled_error'))).toBe(true);
    expect(logs.join('\n').includes(TEST_TOKEN)).toBe(false);
  });

  it('serves the website for non-API paths through the assets binding', async () => {
    const { call } = setup();
    const { res, text } = await call('/menu');
    expect(res.headers.get('Content-Type')).toBe('text/html');
    expect(text.includes('<title>site</title>')).toBe(true);
  });

  it('logs one line per request with path only (no query string)', async () => {
    const { call, logs } = setup();
    await call('/api/health?email=someone@example.com');
    const line = JSON.parse(logs[logs.length - 1]);
    expect(line).toMatchObject({ level: 'info', event: 'request', method: 'GET', path: '/api/health', status: 200 });
    expect(logs.join('').includes('someone@example.com')).toBe(false);
  });
});

describe('CORS', () => {
  it('allows the configured dev origin, including preflight', async () => {
    const { call } = setup();
    const pre = await call('/api/health', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'GET' } });
    expect(pre.res.status).toBe(204);
    expect(pre.res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    expect(pre.res.headers.get('Access-Control-Allow-Credentials')).toBe(null);
    const get = await call('/api/health', { headers: { Origin: 'http://localhost:5173' } });
    expect(get.res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    expect(get.res.headers.get('Vary')).toBe('Origin');
  });

  it('always allows the site’s own origin', async () => {
    const { call } = setup();
    const { res } = await call('/api/health', { headers: { Origin: 'https://aom.example' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(null);
  });

  it('rejects other origins before any route runs', async () => {
    const { call } = setup();
    for (const origin of ['https://evil.example', 'null']) {
      const { res, body } = await call('/api/health', { headers: { Origin: origin } });
      expect(res.status).toBe(403);
      expect(body.error.code).toBe('forbidden_origin');
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(null);
    }
  });
});

describe('log redaction', () => {
  it('masks sensitive keys and token-looking strings', () => {
    const out = redact({ accessToken: 'x', Authorization: 'Bearer abc', email: 'a@b.c', nested: { msg: `auth Bearer abc.def and ${TEST_TOKEN}` }, path: '/api' }) as Record<string, any>;
    expect(out.accessToken).toBe('[redacted]');
    expect(out.Authorization).toBe('[redacted]');
    expect(out.email).toBe('[redacted]');
    expect(out.nested.msg).toBe('auth Bearer [redacted] and [redacted]');
    expect(out.path).toBe('/api');
  });
});

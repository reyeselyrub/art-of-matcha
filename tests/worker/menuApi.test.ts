import { loadConfig } from '../../worker/env';
import { clearMenuCache, getMenu, MENU_STALE_MS, MENU_TTL_MS } from '../../worker/catalog/menuService';
import { devEnv, setup, TEST_DIAG, TEST_TOKEN } from './helpers';
import { fakeSquareApi, importedCatalog } from './catalogHelpers';

const auth = { Authorization: `Bearer ${TEST_DIAG}` };
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

describe('GET /api/menu', () => {
  beforeEach(() => clearMenuCache());

  it('returns Square prices and availability, cached briefly, without secrets', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });
    const { res, body, text } = await call('/api/menu');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=30');
    expect(body).toMatchObject({ source: 'square', environment: 'sandbox', currency: 'USD', stale: false });
    expect(body.products).toHaveLength(11);
    expect(body.products[0]).toMatchObject({ id: 'strawberry-cloud', available: true, price: 750 });
    expect(text.includes(TEST_TOKEN)).toBe(false);
    const squareCalls = api.calls.length;
    await call('/api/menu');
    expect(api.calls.length).toBe(squareCalls); // served from cache
  });

  it('returns 503 with Retry-After when Square fails and nothing is cached', async () => {
    const api = fakeSquareApi({ objects: [], fail: { status: 500 } });
    const { call, logs } = setup({ fetch: api.fetch });
    const { res, body } = await call('/api/menu');
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('30');
    expect(body.error.code).toBe('menu_unavailable');
    expect(logs.some((l) => l.includes('menu_load_failed'))).toBe(true);
  });

  it('returns 503 when Square is not configured', async () => {
    const { call } = setup();
    const { res } = await call('/api/menu', {}, devEnv({ SQUARE_LOCATION_ID: undefined }));
    expect(res.status).toBe(503);
  });

  it('serves the last good menu (stale) during a Square outage, then gives up', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const config = loadConfig(devEnv());
    let t = 1_000_000;
    const now = () => t;
    expect((await getMenu(config, api.fetch, now)).stale).toBe(false);
    api.state.fail = 'network';
    t += MENU_TTL_MS + 1;
    const stale = await getMenu(config, api.fetch, now);
    expect(stale.stale).toBe(true);
    expect(stale.products).toHaveLength(11);
    t += MENU_STALE_MS;
    let err: unknown;
    try {
      await getMenu(config, api.fetch, now);
    } catch (e) {
      err = e;
    }
    expect((err as Error)?.name).toBe('SquareNetworkError');
  });

  it('shares one Square read between concurrent requests', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const config = loadConfig(devEnv());
    await Promise.all([getMenu(config, api.fetch), getMenu(config, api.fetch), getMenu(config, api.fetch)]);
    expect(api.calls.filter((c) => c.path.startsWith('/v2/catalog/list')).length).toBe(1);
  });
});

describe('POST /api/cart/quote', () => {
  beforeEach(() => clearMenuCache());

  it('prices a valid basket from Square data', async () => {
    const { call } = setup({ fetch: fakeSquareApi({ objects: await importedCatalog() }).fetch });
    const { res, body } = await call('/api/cart/quote', post({ lines: [{ pid: 'strawberry-cloud', qty: 2, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } }, { pid: 'melt-cookie', qty: 1 }] }));
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, currency: 'USD', subtotal: 2 * (750 + 75 + 150) + 375, issues: [] });
  });

  it('returns 422 with issues for invalid lines', async () => {
    const { call } = setup({ fetch: fakeSquareApi({ objects: await importedCatalog() }).fetch });
    const { res, body } = await call('/api/cart/quote', post({ lines: [{ pid: 'everyday', qty: 1, config: { milk: 'soy' } }] }));
    expect(res.status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.issues[0].code).toBe('invalid_option');
  });

  it('validates the request body', async () => {
    const { call } = setup({ fetch: fakeSquareApi({ objects: await importedCatalog() }).fetch });
    expect((await call('/api/cart/quote', post('{nope'))).res.status).toBe(400);
    expect((await call('/api/cart/quote', post({ items: [] }))).res.status).toBe(400);
    expect((await call('/api/cart/quote', { method: 'POST', body: '{}', headers: { 'Content-Type': 'text/plain' } })).res.status).toBe(415);
    expect((await call('/api/cart/quote', post({ lines: [], pad: 'x'.repeat(40_000) }))).res.status).toBe(413);
    expect((await call('/api/cart/quote')).res.status).toBe(405);
  });
});

describe('development catalog endpoints', () => {
  beforeEach(() => clearMenuCache());

  it('do not exist in production and require the diagnostics token', async () => {
    const api = fakeSquareApi({ objects: [] });
    const { call } = setup({ fetch: api.fetch });
    const prod = devEnv({ APP_ENV: 'production', SQUARE_ENVIRONMENT: 'production' });
    expect((await call('/api/dev/catalog/preview', { headers: auth }, prod)).res.status).toBe(404);
    expect((await call('/api/dev/catalog/import', post({ confirm: 'a'.repeat(64) }, auth), prod)).res.status).toBe(404);
    expect((await call('/api/dev/catalog/preview')).res.status).toBe(401);
    expect((await call('/api/dev/catalog/import', post({ confirm: 'a'.repeat(64) }))).res.status).toBe(401);
    expect(api.calls).toHaveLength(0);
  });

  it('previews, refuses unconfirmed or outdated imports, then imports exactly the preview', async () => {
    const api = fakeSquareApi({ objects: [] });
    const { call } = setup({ fetch: api.fetch });
    const preview = (await call('/api/dev/catalog/preview', { headers: auth })).body;
    expect(preview.summary.create).toBe(53);
    expect(preview.objectsToCreate).toBe(preview.objects.length);
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true); // preview is read-only

    expect((await call('/api/dev/catalog/import', post({}, auth))).res.status).toBe(400);
    const stale = await call('/api/dev/catalog/import', post({ confirm: 'b'.repeat(64) }, auth));
    expect(stale.res.status).toBe(409);
    expect(stale.body.error.currentHash).toBe(preview.hash);

    const ok = await call('/api/dev/catalog/import', post({ confirm: preview.hash }, auth));
    expect(ok.res.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, hash: preview.hash });
    const upsert = api.calls.find((c) => c.path === '/v2/catalog/batch-upsert')!;
    expect((JSON.stringify(upsert.body).match(/"id":"[^"]+"/g) ?? []).every((s) => s.startsWith('"id":"#'))).toBe(true);

    const menu = await call('/api/menu');
    expect(menu.body.products.every((p: { available: boolean }) => p.available)).toBe(true);
    const after = (await call('/api/dev/catalog/preview', { headers: auth })).body;
    expect(after.summary).toMatchObject({ create: 0, mapped: 53 });
  });

  it('reports Square errors without leaking credentials', async () => {
    const api = fakeSquareApi({ objects: [], fail: { status: 401, code: 'UNAUTHORIZED' } });
    const { call } = setup({ fetch: api.fetch });
    const { res, body, text } = await call('/api/dev/catalog/preview', { headers: auth });
    expect(res.status).toBe(502);
    expect(body.error.square.code).toBe('UNAUTHORIZED');
    expect(text.includes(TEST_TOKEN)).toBe(false);
  });
});

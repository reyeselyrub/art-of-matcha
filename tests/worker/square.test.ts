import { SQUARE_API_VERSION, SquareApiError, SquareClient, SquareNetworkError } from '../../worker/square/client';
import { devEnv, fakeSquare, LOCATIONS_OK, setup, TEST_DIAG, TEST_LOCATION, TEST_TOKEN } from './helpers';

const auth = { headers: { Authorization: `Bearer ${TEST_DIAG}` } };

describe('Square client', () => {
  it('calls the Sandbox host with the bearer token and pinned Square-Version', async () => {
    const sq = fakeSquare({ body: LOCATIONS_OK });
    const client = new SquareClient({ environment: 'sandbox', accessToken: TEST_TOKEN, fetch: sq.fetch });
    const locations = await client.listLocations();
    expect(locations).toHaveLength(2);
    expect(sq.calls[0].url).toBe('https://connect.squareupsandbox.com/v2/locations');
    expect(sq.calls[0].method).toBe('GET');
    expect(sq.calls[0].headers.authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(sq.calls[0].headers['square-version']).toBe(SQUARE_API_VERSION);
  });

  it('uses the production host only when configured for production', () => {
    expect(new SquareClient({ environment: 'production', accessToken: 'x' }).baseUrl).toBe('https://connect.squareup.com');
  });

  it('maps a 401 to an authentication error without the token in the message', async () => {
    const sq = fakeSquare({ status: 401, body: { errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED', detail: 'This request could not be authorized.' }] } });
    const client = new SquareClient({ environment: 'sandbox', accessToken: TEST_TOKEN, fetch: sq.fetch });
    let err: unknown;
    try {
      await client.listLocations();
    } catch (e) {
      err = e;
    }
    expect(err instanceof SquareApiError).toBe(true);
    expect((err as SquareApiError).isAuthError).toBe(true);
    expect((err as SquareApiError).code).toBe('UNAUTHORIZED');
    expect(String((err as Error).message).includes(TEST_TOKEN)).toBe(false);
  });

  it('maps network failures to SquareNetworkError', async () => {
    const client = new SquareClient({
      environment: 'sandbox',
      accessToken: TEST_TOKEN,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    let err: unknown;
    try {
      await client.listLocations();
    } catch (e) {
      err = e;
    }
    expect(err instanceof SquareNetworkError).toBe(true);
    expect((err as SquareNetworkError).reason).toBe('network');
  });
});

describe('GET /api/dev/square (Sandbox connectivity check)', () => {
  it('confirms authentication and the configured location', async () => {
    const sq = fakeSquare({ body: LOCATIONS_OK });
    const { call } = setup({ fetch: sq.fetch });
    const { res, body, text } = await call('/api/dev/square', auth);
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.square).toMatchObject({ environment: 'sandbox', apiHost: 'connect.squareupsandbox.com', authenticated: true, location: { id: TEST_LOCATION, status: 'ACTIVE' } });
    expect(text.includes(TEST_TOKEN)).toBe(false);
    expect(text.includes(TEST_DIAG)).toBe(false);
    expect(sq.calls).toHaveLength(1);
    expect(sq.calls[0].method).toBe('GET'); // read-only: nothing is created, no payments
  });

  it('is a 404 in production, even with the right token', async () => {
    const sq = fakeSquare({ body: LOCATIONS_OK });
    const { call } = setup({ fetch: sq.fetch });
    const prod = await call('/api/dev/square', auth, devEnv({ APP_ENV: 'production', SQUARE_ENVIRONMENT: 'production' }));
    expect(prod.res.status).toBe(404);
    const unset = await call('/api/dev/square', auth, devEnv({ APP_ENV: undefined }));
    expect(unset.res.status).toBe(404);
    expect(sq.calls).toHaveLength(0);
  });

  it('requires the diagnostics token', async () => {
    const sq = fakeSquare({ body: LOCATIONS_OK });
    const { call } = setup({ fetch: sq.fetch });
    expect((await call('/api/dev/square')).res.status).toBe(401);
    expect((await call('/api/dev/square', { headers: { Authorization: 'Bearer wrong' } })).res.status).toBe(401);
    const off = await call('/api/dev/square', auth, devEnv({ DIAGNOSTICS_TOKEN: undefined }));
    expect(off.res.status).toBe(503);
    expect(off.body.error.code).toBe('diagnostics_disabled');
    expect(sq.calls).toHaveLength(0);
  });

  it('reports missing credentials by name without calling Square', async () => {
    const sq = fakeSquare({ body: LOCATIONS_OK });
    const { call } = setup({ fetch: sq.fetch });
    const { res, body } = await call('/api/dev/square', auth, devEnv({ SQUARE_ACCESS_TOKEN: undefined, SQUARE_LOCATION_ID: undefined }));
    expect(res.status).toBe(503);
    expect(body.error.code).toBe('square_not_configured');
    expect(body.error.issues.map((i: { key: string }) => i.key)).toEqual(['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID']);
    expect(sq.calls).toHaveLength(0);
  });

  it('explains invalid Square credentials (401 from Square)', async () => {
    const sq = fakeSquare({ status: 401, body: { errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED' }] } });
    const { call, logs } = setup({ fetch: sq.fetch });
    const { res, body, text } = await call('/api/dev/square', auth);
    expect(res.status).toBe(502);
    expect(body.error.code).toBe('square_unauthorized');
    expect(body.error.square.authenticated).toBe(false);
    expect(text.includes(TEST_TOKEN)).toBe(false);
    expect(logs.join('\n').includes(TEST_TOKEN)).toBe(false);
  });

  it('flags a location ID that is not on the account', async () => {
    const sq = fakeSquare({ body: { locations: [LOCATIONS_OK.locations[0]] } });
    const { call } = setup({ fetch: sq.fetch });
    const { res, body } = await call('/api/dev/square', auth);
    expect(res.status).toBe(422);
    expect(body).toMatchObject({ ok: false, code: 'location_not_found' });
    expect(body.square.availableLocations[0].id).toBe('LOTHER0000001');
  });

  it('flags an inactive location', async () => {
    const sq = fakeSquare({ body: { locations: [{ ...LOCATIONS_OK.locations[1], status: 'INACTIVE' }] } });
    const { call } = setup({ fetch: sq.fetch });
    const { res, body } = await call('/api/dev/square', auth);
    expect(res.status).toBe(422);
    expect(body.code).toBe('location_inactive');
  });

  it('reports Square outages and unreachable network as gateway errors', async () => {
    const down = setup({ fetch: fakeSquare({ status: 503, body: { errors: [{ category: 'API_ERROR', code: 'SERVICE_UNAVAILABLE' }] } }).fetch });
    const r1 = await down.call('/api/dev/square', auth);
    expect(r1.res.status).toBe(502);
    expect(r1.body.error.code).toBe('square_error');

    const offline = setup({ fetch: fakeSquare(() => { throw new TypeError('fetch failed'); }).fetch });
    const r2 = await offline.call('/api/dev/square', auth);
    expect(r2.res.status).toBe(504);
    expect(r2.body.error.code).toBe('square_unreachable');
  });
});

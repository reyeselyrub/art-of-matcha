import {
  buildInitialShowcaseAudit,
  buildShowcaseMe,
  buildShowcaseReservations,
  SHOWCASE_ROSTER,
} from '../../src/data/demoStaffData';
import {
  detectDemoMode,
  demoModeStore,
  resetDemoModeForTest,
} from '../../src/store/demoMode';
import { loadConfig, squareReady } from '../../worker/env';
import { createWorker } from '../../worker/index';
import { devEnv, fakeKvNamespace, TEST_DIAG, TEST_STAFF_TOKEN } from './helpers';

describe('Public Portfolio Demo Mode (PUBLIC_DEMO_MODE=true) — Isolation & Zero Side Effects', () => {
  beforeEach(() => {
    resetDemoModeForTest();
  });

  it('1. serves synchronized menu, quote, locations, pickup slots & stateless reservation availability with ZERO external API, KV, or DO calls', async () => {
    let outboundFetchCalls = 0;
    const forbiddenFetch: typeof fetch = (async () => {
      outboundFetchCalls++;
      throw new Error('PUBLIC_DEMO_MODE must NEVER make outbound network calls!');
    }) as typeof fetch;

    const kv = fakeKvNamespace();
    let doCalls = 0;
    const forbiddenDo = {
      idFromName: () => {
        doCalls++;
        return 'forbidden';
      },
      get: () => {
        doCalls++;
        return { fetch: async () => new Response('forbidden', { status: 500 }) };
      },
    };

    // Even if secrets and bindings are accidentally present in env, PUBLIC_DEMO_MODE must ignore them!
    const demoEnv = devEnv({
      APP_ENV: 'production',
      PUBLIC_DEMO_MODE: 'true',
      CHECKOUT_STORE: kv,
      RESERVATION_LEDGER: forbiddenDo as any,
    });

    const cfg = loadConfig(demoEnv);
    expect(cfg.publicDemoMode).toBe(true);
    expect(cfg.appEnv).toBe('production');
    expect(cfg.issues).toHaveLength(0);
    expect(squareReady(cfg)).toBe(false);
    expect(cfg.square.accessToken).toBeUndefined();
    expect(cfg.email.resendApiKey).toBeUndefined();
    expect(cfg.diagnosticsToken).toBeUndefined();

    const worker = createWorker({ fetch: forbiddenFetch });
    const call = async (path: string, init?: RequestInit) => {
      const res = await worker.fetch(new Request(`https://demo.artofmatcha.example${path}`, init), demoEnv);
      return { res, body: await res.json().catch(() => null) };
    };

    // Health reports isolated public demo mode
    const health = await call('/api/health');
    expect(health.res.status).toBe(200);
    expect(health.body).toMatchObject({
      status: 'ok',
      environment: 'demo',
      publicDemoMode: true,
      checks: {
        config: 'ok',
        square: 'demo_isolated',
        kv: 'demo_isolated',
        reservationsLedger: 'demo_isolated',
      },
    });

    // Menu returns all 11 synchronized prices (8 updated + 3 excluded)
    const menu = await call('/api/menu');
    expect(menu.res.status).toBe(200);
    expect(menu.body.products).toHaveLength(11);
    expect(menu.body.products.find((p: any) => p.id === 'strawberry-cloud').price).toBe(700);
    expect(menu.body.products.find((p: any) => p.id === 'blueberry-dream').price).toBe(775);
    expect(menu.body.products.find((p: any) => p.id === 'everyday').price).toBe(650);
    expect(menu.body.products.find((p: any) => p.id === 'matcha-cheesecake').price).toBe(650);

    // Server-side cart quote calculates exact synchronized totals
    const quote = await call('/api/cart/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lines: [
          { pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } },
          { pid: 'pink-croissant', qty: 1 },
        ],
      }),
    });
    expect(quote.res.status).toBe(200);
    expect(quote.body.subtotal).toBe(700 + 75 + 150 + 600);
    expect(quote.body.demoMode).toBe(true);

    // Locations return fictional Dallas demos with directions disabled
    const locs = await call('/api/locations');
    expect(locs.res.status).toBe(200);
    expect(locs.body.allAddressesApproved).toBe(false);
    expect(locs.body.locations.every((l: any) => l.directionsUrl === null)).toBe(true);

    // Pickup availability works without Square
    const pickup = await call('/api/pickup/config?locationId=blush&itemCount=2');
    expect(pickup.res.status).toBe(200);
    expect(pickup.body.demoMode).toBe(true);

    // Reservation locations & stateless availability work without Durable Objects
    const resLocs = await call('/api/reservations/locations');
    expect(resLocs.res.status).toBe(200);
    expect(resLocs.body.locations).toHaveLength(2);

    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const openDate = tomorrow === '2026-11-26' || tomorrow === '2026-12-25' ? '2026-11-28' : tomorrow;
    const avail = await call(`/api/reservations/availability?locationId=blush&date=${openDate}&partySize=2`);
    expect(avail.res.status).toBe(200);
    expect(avail.body.demoMode).toBe(true);
    expect(avail.body.slots.length).toBeGreaterThan(0);

    // Club signup validates input and previews locally with ZERO email or Square side effects
    const badClub = await call('/api/club/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'visitor@example.com', consent: false }),
    });
    expect(badClub.res.status).toBe(422);

    const okClub = await call('/api/club/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'visitor@example.com', consent: true }),
    });
    expect(okClub.res.status).toBe(200);
    expect(okClub.body.demoMode).toBe(true);
    expect(okClub.body.welcomeEmailStatus).toBe('demo_skipped');

    // Cron scheduled handler is a safe no-op
    await worker.scheduled({}, demoEnv);

    // Verify ZERO outbound API calls, ZERO DO touches, ZERO KV writes
    expect(outboundFetchCalls).toBe(0);
    expect(doCalls).toBe(0);
    expect(kv.map.size).toBe(0);
  });

  it('2. blocks all real checkout, order, webhook, reservation-write, staff, and dev endpoints (403/401/404)', async () => {
    let outboundFetchCalls = 0;
    const worker = createWorker({
      fetch: (async () => {
        outboundFetchCalls++;
        throw new Error('Should never fetch in PUBLIC_DEMO_MODE');
      }) as typeof fetch,
    });
    const demoEnv = devEnv({ PUBLIC_DEMO_MODE: 'true' });

    const call = async (path: string, init?: RequestInit) => {
      const res = await worker.fetch(new Request(`https://demo.artofmatcha.example${path}`, init), demoEnv);
      return { res, body: await res.json().catch(() => null) };
    };

    // Real commerce / payment / reservation mutation endpoints → 403 demo_mode_read_only
    for (const [method, path, body] of [
      ['POST', '/api/orders', { lines: [{ pid: 'everyday', qty: 1 }] }],
      ['POST', '/api/checkout', { lines: [{ pid: 'everyday', qty: 1 }] }],
      ['POST', '/api/webhooks/square', { type: 'payment.updated' }],
      ['POST', '/api/reservations', { locationId: 'blush', date: '2026-11-25', partySize: 2 }],
      ['PATCH', '/api/reservations/RES-1', { partySize: 4 }],
      ['POST', '/api/reservations/RES-1/cancel', {}],
    ] as const) {
      const r = await call(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(r.res.status).toBe(403);
      expect(r.body.error.code).toBe('demo_mode_read_only');
    }

    // Protected Staff APIs → 401/403 (even when presenting legacy bearer token!)
    const staffMe = await call('/api/staff/me', {
      headers: { Authorization: `Bearer ${TEST_STAFF_TOKEN}` },
    });
    expect(staffMe.res.status).toBe(401);
    expect(staffMe.body.error.code).toBe('demo_mode_protected');
    expect(staffMe.body.error.demoShowcaseAvailable).toBe(true);
    expect(staffMe.body.error.devPreviewAvailable).toBe(false);

    const staffList = await call('/api/staff/reservations?locationId=blush', {
      headers: { Authorization: `Bearer ${TEST_STAFF_TOKEN}` },
    });
    expect(staffList.res.status).toBe(403);
    expect(staffList.body.error.code).toBe('demo_mode_protected');

    // Privileged dev endpoints & dev-login → hard 404 (indistinguishable from unknown routes)
    for (const [method, path] of [
      ['GET', '/api/dev/square'],
      ['GET', '/api/dev/catalog/preview'],
      ['GET', '/api/dev/catalog/prices/preview'],
      ['POST', '/api/dev/catalog/prices/apply'],
      ['GET', '/api/dev/club/summary'],
      ['POST', '/api/staff/dev-login'],
    ] as const) {
      const r = await call(path, {
        method,
        headers: { Authorization: `Bearer ${TEST_DIAG}`, 'Content-Type': 'application/json' },
      });
      expect(r.res.status).toBe(404);
    }

    expect(outboundFetchCalls).toBe(0);
  });

  it('3. frontend detectDemoMode auto-activates from /api/health and synthetic Staff Showcase enforces 5-role RBAC using only fictional @example.invalid guests', async () => {
    const demoEnv = devEnv({ PUBLIC_DEMO_MODE: 'true' });
    const worker = createWorker();
    const demoFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      worker.fetch(new Request(new URL(String(input), 'https://demo.artofmatcha.example').toString(), init), demoEnv)) as typeof fetch;

    await detectDemoMode(demoFetch);
    expect(demoModeStore.get()).toEqual({ active: true, checked: true });

    // Synthetic Staff Showcase uses 5 fictional roles & strictly @example.invalid guests
    expect(SHOWCASE_ROSTER).toHaveLength(5);
    expect(SHOWCASE_ROSTER.every((m) => m.email.endsWith('@artofmatcha.example'))).toBe(true);

    expect(buildShowcaseMe('owner').actor.permissions.manageSettings).toBe(true);
    expect(buildShowcaseMe('manager').actor.permissions.manageBlockedDates).toBe(true);
    expect(buildShowcaseMe('manager').actor.permissions.manageSettings).toBe(false);
    expect(buildShowcaseMe('host').actor.permissions.updateReservationStatus).toBe(true);
    expect(buildShowcaseMe('host').actor.permissions.manageBlockedDates).toBe(false);
    expect(buildShowcaseMe('barista').actor.permissions.updateReservationStatus).toBe(false);

    const bookings = buildShowcaseReservations('2026-11-25');
    const allGuests = [...bookings.blush, ...bookings.greenhouse];
    expect(allGuests.length).toBeGreaterThanOrEqual(6);
    expect(allGuests.every((g) => g.guestEmail.endsWith('@example.invalid'))).toBe(true);
    expect(buildInitialShowcaseAudit().length).toBeGreaterThanOrEqual(2);
  });
});

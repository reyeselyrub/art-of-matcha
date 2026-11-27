import { DRINKS } from '../../src/data/catalog';
import { clearMenuCache } from '../../worker/catalog/menuService';
import { clearCheckoutStore } from '../../worker/checkout/store';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { clearSandboxEmailLog } from '../../worker/notifications/sandboxEmailLog';
import { clearNotificationStore } from '../../worker/notifications/service';
import { clearIdempotencyLedger } from '../../worker/orders/idempotency';
import { buildDefaultSandboxReservationPolicies } from '../../worker/reservations/policy';
import { clearRecordedRefundCache } from '../../worker/staff/operationsService';
import { fakeSquareApi, importedCatalog } from './catalogHelpers';
import {
  createSqliteDurableObjectNamespace,
  devEnv,
  fakeKvNamespace,
  setup,
  TEST_DIAG,
} from './helpers';

const NOW_ISO = '2026-12-01T17:00:00.000Z'; // Tue Dec 1, 2026 11:00 AM CST
const TOMORROW_DATE = '2026-12-02'; // Wed Dec 2, 2026

describe('Business Owner Acceptance Test Regressions (Phases A, C, D)', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearSandboxEmailLog();
    clearRateLimits();
    clearRecordedRefundCache();
  });

  it('A1 + A4 + A6: exposes authoritative Square order timestamps + location timezone, persists KV refund immediately despite Square indexing lag, prevents duplicate refunds, and reports sandbox_sink provider', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.0 });
    const kv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: kv });

    // Wrap Square fetch to simulate Square ListPaymentRefunds indexing lag (returns empty refunds array)
    const laggedFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/v2/refunds') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ refunds: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return api.fetch(input, init);
    };

    const { call } = setup({ fetch: laggedFetch });

    const ownerLogin = await call(
      '/api/staff/dev-login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'owner' }),
      },
      env,
    );
    expect(ownerLogin.res.status).toBe(200);
    const ownerCookie = (ownerLogin.res.headers.get('Set-Cookie') ?? '').split(';')[0];

    const created = await call(
      '/api/checkout',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'accept-a1-a4-001',
          'X-Debug-Now': NOW_ISO,
        },
        body: JSON.stringify({
          lines: [{ pid: 'strawberry-cloud', qty: 1 }],
          customer: { name: 'Claire Cho', email: 'claire@example.com' },
          pickup: { mode: 'asap', locationId: 'blush' },
        }),
      },
      env,
    );
    expect(created.res.status).toBe(201);
    const { orderNo, accessToken } = created.body;

    // Complete payment
    const paid = await call(
      `/api/dev/checkout/${orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(paid.res.status).toBe(200);

    // A1: Staff orders endpoint includes authoritative placedDate, placedTime, timezone, timezoneShort, pickupDateTime
    const ordersBefore = await call('/api/staff/orders', { headers: { Cookie: ownerCookie } }, env);
    expect(ordersBefore.res.status).toBe(200);
    const ord = ordersBefore.body.orders.find((o: any) => o.orderNo === orderNo);
    expect(ord).toBeTruthy();
    expect(ord.timezone).toBe('America/Chicago');
    expect(ord.timezoneShort).toMatch(/C[SD]T/);
    expect(ord.placedDate).toMatch(/\w+ \d+, \d{4}/);
    expect(ord.placedTime).toMatch(/\d{1,2}:\d{2}\s?[AP]M/);
    expect(ord.pickupDateTime).toBeTruthy();
    expect(ord.paymentVerified).toBe(true);
    expect(ord.refundStatus).toBe('none');

    // A6: Order notification summary explicitly exposes provider = 'sandbox_sink'
    const orderStatus = await call(
      `/api/checkout/${orderNo}?token=${encodeURIComponent(accessToken)}`,
      {},
      env,
    );
    expect(orderStatus.res.status).toBe(200);
    expect(orderStatus.body.notifications?.confirmationEmail?.provider).toBe('sandbox_sink');

    // A4: Owner issues refund -> persists in KV immediately even though laggedFetch returns [] for GET /v2/refunds
    const refunded = await call(
      `/api/staff/orders/${orderNo}/refund`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ reason: 'Acceptance test refund' }),
      },
      env,
    );
    expect(refunded.res.status).toBe(200);
    expect(refunded.body.refund.id).toBeTruthy();

    // Immediately list orders again — KV record guarantees refund shows right away without lag
    const ordersAfter = await call('/api/staff/orders', { headers: { Cookie: ownerCookie } }, env);
    expect(ordersAfter.res.status).toBe(200);
    const refundedOrd = ordersAfter.body.orders.find((o: any) => o.orderNo === orderNo);
    expect(refundedOrd.refundStatus).toBe('full');
    expect(refundedOrd.refundedCents).toBe(refundedOrd.totalCents);
    expect(refundedOrd.refunds.length).toBeGreaterThanOrEqual(1);
    expect(refundedOrd.refunds[0].id).toBe(refunded.body.refund.id);
    expect(['PENDING', 'COMPLETED']).toContain(refundedOrd.latestRefundStatus);

    // Duplicate refund is strictly rejected with 409
    const dupRefund = await call(
      `/api/staff/orders/${orderNo}/refund`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ reason: 'Accidental double click' }),
      },
      env,
    );
    expect(dupRefund.res.status).toBe(409);
  });

  it('A2 + Phase C: verifies Blush/Greenhouse table baselines (Fern Nook 1 = gh-t1), shows tomorrow reservation in upcoming 30-day staff view, and expands Greenhouse 24 -> 28 seats with live availability update', async () => {
    // Verify baseline table inventories directly from policy defaults
    const defaults = buildDefaultSandboxReservationPolicies();
    const blushPolicy = defaults.find((p) => p.locationId === 'blush')!;
    const ghPolicy = defaults.find((p) => p.locationId === 'greenhouse')!;

    expect(blushPolicy.tables.length).toBe(8);
    expect(blushPolicy.tables.reduce((s, t) => s + t.maxSeats, 0)).toBe(26);

    expect(ghPolicy.tables.length).toBe(7);
    expect(ghPolicy.tables.reduce((s, t) => s + t.maxSeats, 0)).toBe(24);
    expect(ghPolicy.tables[0]).toMatchObject({
      id: 'gh-t1',
      label: 'Fern Nook 1',
      minSeats: 1,
      maxSeats: 2,
      active: true,
    });

    const ledger = await createSqliteDurableObjectNamespace();
    const kv = fakeKvNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger, CHECKOUT_STORE: kv });
    const { call } = setup();

    const loginAs = async (role: string) => {
      const r = await call(
        '/api/staff/dev-login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role }),
        },
        env,
      );
      expect(r.res.status).toBe(200);
      return (r.res.headers.get('Set-Cookie') ?? '').split(';')[0];
    };

    const ownerCookie = await loginAs('owner');
    const hostCookie = await loginAs('host');
    const baristaCookie = await loginAs('barista');

    // Check baseline availability for 4 guests at Greenhouse tomorrow (3×4-top + 1×6-top = 4 tables)
    const availBefore4 = await call(
      `/api/reservations/availability?locationId=greenhouse&date=${TOMORROW_DATE}&partySize=4&now=${encodeURIComponent(NOW_ISO)}`,
      {},
      env,
    );
    expect(availBefore4.res.status).toBe(200);
    const slot11Before = availBefore4.body.slots.find((s: any) => s.localTime === '11:00 AM');
    expect(slot11Before.remainingTables).toBe(4);

    // Guest books 2 guests at Greenhouse tomorrow -> assigned Fern Nook 1 (gh-t1)
    const avail2 = await call(
      `/api/reservations/availability?locationId=greenhouse&date=${TOMORROW_DATE}&partySize=2&now=${encodeURIComponent(NOW_ISO)}`,
      {},
      env,
    );
    const slot10 = avail2.body.slots.find((s: any) => s.localTime === '10:00 AM');
    const booked = await call(
      '/api/reservations',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'accept-gh-fern-001',
          'X-Debug-Now': NOW_ISO,
        },
        body: JSON.stringify({
          locationId: 'greenhouse',
          date: TOMORROW_DATE,
          startsAt: slot10.startsAt,
          partySize: 2,
          guestName: 'Hannah Park',
          guestEmail: 'hannah@example.com',
          guestPhone: '+1 (214) 555-0199',
        }),
      },
      env,
    );
    expect(booked.res.status).toBe(201);
    expect(booked.body.reservation.tableId).toBe('gh-t1');
    expect(booked.body.reservation.tableLabel).toBe('Fern Nook 1');
    const ref = booked.body.reservation.reference;

    // A2: Staff Upcoming (30 Days) query from today (2026-12-01..2026-12-31) immediately returns tomorrow's booking
    const upcoming = await call(
      `/api/staff/reservations?locationId=greenhouse&from=2026-12-01&to=2026-12-31`,
      { headers: { Cookie: ownerCookie } },
      env,
    );
    expect(upcoming.res.status).toBe(200);
    expect(upcoming.body.reservations.some((r: any) => r.reference === ref)).toBe(true);

    // Host can seat and complete the reservation; Barista cannot
    const baristaSeat = await call(
      `/api/staff/reservations/${ref}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
        body: JSON.stringify({ status: 'seated' }),
      },
      env,
    );
    expect(baristaSeat.res.status).toBe(403);

    const hostSeat = await call(
      `/api/staff/reservations/${ref}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
        body: JSON.stringify({ status: 'seated' }),
      },
      env,
    );
    expect(hostSeat.res.status).toBe(200);
    expect(hostSeat.body.reservation.status).toBe('seated');

    const hostComplete = await call(
      `/api/staff/reservations/${ref}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
        body: JSON.stringify({ status: 'completed' }),
      },
      env,
    );
    expect(hostComplete.res.status).toBe(200);
    expect(hostComplete.body.reservation.status).toBe('completed');

    // Phase C: Host cannot modify table inventory (403 RBAC preserved)
    const hostPatch = await call(
      '/api/staff/reservations/greenhouse/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
        body: JSON.stringify({ tables: ghPolicy.tables }),
      },
      env,
    );
    expect(hostPatch.res.status).toBe(403);

    // Owner adds a new 4-person table to The Greenhouse -> capacity increases from 7 tables / 24 seats to 8 tables / 28 seats
    const expandedTables = [
      ...ghPolicy.tables,
      { id: 'gh-t8', label: 'Sunroom Table 8', minSeats: 2, maxSeats: 4, active: true },
    ];
    const ownerPatch = await call(
      '/api/staff/reservations/greenhouse/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ tables: expandedTables }),
      },
      env,
    );
    expect(ownerPatch.res.status).toBe(200);
    expect(ownerPatch.body.tables.length).toBe(8);
    expect(ownerPatch.body.tables.reduce((s: number, t: any) => s + t.maxSeats, 0)).toBe(28);

    // Live customer availability for 4 guests at 11:00 AM rises immediately from 4 -> 5 tables!
    const availAfter4 = await call(
      `/api/reservations/availability?locationId=greenhouse&date=${TOMORROW_DATE}&partySize=4&now=${encodeURIComponent(NOW_ISO)}`,
      {},
      env,
    );
    expect(availAfter4.res.status).toBe(200);
    const slot11After = availAfter4.body.slots.find((s: any) => s.localTime === '11:00 AM');
    expect(slot11After.remainingTables).toBe(5);
  });

  it('D2: Whisked Into Wonderland drink list includes all 7 existing matcha drinks with live Square menu pricing', async () => {
    expect(DRINKS.length).toBe(7);
    const ids = DRINKS.map((d) => d.id);
    expect(ids).toEqual([
      'strawberry-cloud',
      'blueberry-dream',
      'vanilla-cloud',
      'everyday',
      'honey-glow',
      'coconut-kiss',
      'dirty-little',
    ]);
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });
    const menuRes = await call('/api/menu', {}, env);
    expect(menuRes.res.status).toBe(200);
    const liveIds = new Set(menuRes.body.products.map((p: any) => p.id));
    for (const drink of DRINKS) {
      expect(liveIds.has(drink.id)).toBe(true);
    }
  });

  it('Phase 1.2 & 1.3: returns config-driven holiday closure reasons (Thanksgiving/Christmas) and distinguishes café hours vs reservation hours & last start on Nov 28, 2026', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const kv = fakeKvNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger, CHECKOUT_STORE: kv });
    const { call } = setup();

    const nov25Now = '2026-11-25T16:00:00.000Z';

    // Thanksgiving Day 2026-11-26 -> "Closed for Thanksgiving."
    const thanksgiving = await call(
      `/api/reservations/availability?locationId=blush&date=2026-11-26&partySize=2&now=${encodeURIComponent(nov25Now)}`,
      {},
      env,
    );
    expect(thanksgiving.res.status).toBe(200);
    expect(thanksgiving.body.closed).toBe(true);
    expect(thanksgiving.body.closedReason).toBe('Closed for Thanksgiving.');

    // Christmas Day 2026-12-25 -> "Closed for Christmas."
    const christmas = await call(
      `/api/reservations/availability?locationId=greenhouse&date=2026-12-25&partySize=2&now=${encodeURIComponent('2026-12-10T16:00:00.000Z')}`,
      {},
      env,
    );
    expect(christmas.res.status).toBe(200);
    expect(christmas.body.closed).toBe(true);
    expect(christmas.body.closedReason).toBe('Closed for Christmas.');

    // Saturday Nov 28, 2026 at The Blush House:
    // Café open 8:00 AM–7:00 PM; reservations 9:00 AM–6:00 PM.
    // 2 guests (60m): last start 5:00 PM. 4 guests (90m): last start 4:30 PM (5:00 PM excluded).
    const blushSat2 = await call(
      `/api/reservations/availability?locationId=blush&date=2026-11-28&partySize=2&now=${encodeURIComponent(nov25Now)}`,
      {},
      env,
    );
    expect(blushSat2.res.status).toBe(200);
    expect(blushSat2.body.closed).toBe(false);
    expect(blushSat2.body.schedule.lastSeatingTime).toBe('5:00 PM');
    expect(blushSat2.body.schedule.policyNote).toContain('9:00 AM–6:00 PM');
    expect(blushSat2.body.schedule.policyNote).toContain('7:00 PM');
    expect(blushSat2.body.slots.some((s: any) => s.localTime === '5:00 PM')).toBe(true);

    const blushSat4 = await call(
      `/api/reservations/availability?locationId=blush&date=2026-11-28&partySize=4&now=${encodeURIComponent(nov25Now)}`,
      {},
      env,
    );
    expect(blushSat4.res.status).toBe(200);
    expect(blushSat4.body.schedule.lastSeatingTime).toBe('4:30 PM');
    expect(blushSat4.body.slots.some((s: any) => s.localTime === '5:00 PM')).toBe(false);

    // Saturday Nov 28, 2026 at The Greenhouse:
    // Café open 8:00 AM–6:00 PM; reservations 9:00 AM–5:00 PM -> last start 4:00 PM (2 guests).
    const ghSat2 = await call(
      `/api/reservations/availability?locationId=greenhouse&date=2026-11-28&partySize=2&now=${encodeURIComponent(nov25Now)}`,
      {},
      env,
    );
    expect(ghSat2.res.status).toBe(200);
    expect(ghSat2.body.schedule.lastSeatingTime).toBe('4:00 PM');
    expect(ghSat2.body.schedule.policyNote).toContain('9:00 AM–5:00 PM');
    expect(ghSat2.body.schedule.policyNote).toContain('6:00 PM');
    expect(ghSat2.body.slots.some((s: any) => s.localTime === '5:00 PM')).toBe(false);
  });

  it('Phase 5, 6, 7 & 9: enforces honest Sandbox Sink club copy + honeypot guard, owner-configurable business contact, and Greenhouse location consistency across order confirmation & directions', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.0 });
    const kv = fakeKvNamespace();

    // 1. Default fictional contact placeholders (all unverified & disabled)
    const defaultEnv = devEnv({ CHECKOUT_STORE: kv });
    const { call } = setup({ fetch: api.fetch });

    const locDefault = await call('/api/locations', {}, defaultEnv);
    expect(locDefault.res.status).toBe(200);
    expect(locDefault.body.contact.isDemoPlaceholder).toBe(true);
    expect(locDefault.body.contact.supportEmailVerified).toBe(false);
    expect(locDefault.body.contact.phoneHref).toBeNull();
    expect(locDefault.body.contact.socials.every((s: any) => s.verified === false && s.url === null)).toBe(true);

    // 2. Owner-configured CAFE_CONTACT_JSON + CAFE_LOCATIONS_JSON (verified Greenhouse address)
    const configuredEnv = devEnv({
      CHECKOUT_STORE: kv,
      CAFE_CONTACT_JSON: JSON.stringify({
        supportEmail: 'hello@cafe.example.com',
        supportEmailVerified: true,
        phone: '(214) 555-0142',
        phoneVerified: true,
        socials: {
          instagram: { handle: '@realmatchacafe', url: 'https://instagram.com/realmatchacafe', verified: true },
        },
      }),
      CAFE_LOCATIONS_JSON: JSON.stringify([
        {
          id: 'blush',
          name: 'The Blush House',
          address: '100 Blush Ave, Dallas, TX 75201',
          addressApproved: true,
          operational: true,
        },
        {
          id: 'greenhouse',
          name: 'The Greenhouse',
          address: '200 Greenhouse Way, Dallas, TX 75202',
          addressApproved: true,
          operational: true,
        },
      ]),
    });

    const locConfigured = await call('/api/locations', {}, configuredEnv);
    expect(locConfigured.res.status).toBe(200);
    expect(locConfigured.body.contact.isDemoPlaceholder).toBe(false);
    expect(locConfigured.body.contact.supportEmail).toBe('hello@cafe.example.com');
    expect(locConfigured.body.contact.supportEmailVerified).toBe(true);
    expect(locConfigured.body.contact.phoneVerified).toBe(true);
    expect(locConfigured.body.contact.phoneHref).toBe('tel:2145550142');
    expect(locConfigured.body.contact.socials.find((s: any) => s.platform === 'instagram').verified).toBe(true);

    // 3. Checkout at The Greenhouse preserves Greenhouse across Checkout -> Order Confirmation -> Directions URL
    const created = await call(
      '/api/checkout',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'accept-gh-order-001',
          'X-Debug-Now': NOW_ISO,
        },
        body: JSON.stringify({
          lines: [{ pid: 'everyday', qty: 1 }],
          customer: { name: 'Maya Lin', email: 'maya@example.com' },
          pickup: { mode: 'asap', locationId: 'greenhouse' },
        }),
      },
      configuredEnv,
    );
    expect(created.res.status).toBe(201);
    const { orderNo, accessToken } = created.body;

    const paid = await call(
      `/api/dev/checkout/${orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      configuredEnv,
    );
    expect(paid.res.status).toBe(200);

    const conf = await call(
      `/api/checkout/${orderNo}?token=${encodeURIComponent(accessToken)}`,
      {},
      configuredEnv,
    );
    expect(conf.res.status).toBe(200);
    expect(conf.body.pickup.siteLocationId).toBe('greenhouse');
    expect(conf.body.pickup.locationName).toBe('The Greenhouse');
    expect(conf.body.pickup.directionsUrl).toContain('200+Greenhouse+Way');
    expect(conf.body.pickup.directionsUrl).not.toContain('Blush');

    // 4. Phase 5 & 6: Matcha Club sandbox_sink message is honest & honeypot remains enforced
    const clubRes = await call(
      '/api/club/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({
          email: 'honest.club@example.com',
          firstName: 'Honest',
          consent: true,
          source: 'club',
        }),
      },
      defaultEnv,
    );
    expect(clubRes.res.status).toBe(201);
    expect(clubRes.body.welcomeEmailProvider).toBe('sandbox_sink');
    expect(clubRes.body.message).toContain('Sandbox Sink');
    expect(clubRes.body.message).not.toContain('Check your inbox');

    const botRes = await call(
      '/api/club/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.78' },
        body: JSON.stringify({
          email: 'bot@example.com',
          consent: true,
          website: 'https://spam.example',
        }),
      },
      defaultEnv,
    );
    expect(botRes.res.status).toBe(400);
  });
});

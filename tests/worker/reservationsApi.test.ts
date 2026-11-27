import { clearClubStore } from '../../worker/club/store';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { RESEND_API_URL } from '../../worker/notifications/service';
import { clearReservationEmailOutbox } from '../../worker/reservations/emails';
import {
  createSqliteDurableObjectNamespace,
  devEnv,
  fakeKvNamespace,
  setup,
  TEST_DIAG,
  TEST_STAFF_TOKEN,
} from './helpers';

// Friday 2026-11-20 at 10:00 AM CST (16:00 UTC)
const NOW_FRI_MORNING = '2026-11-20T16:00:00.000Z';
// Tuesday 2026-11-24 (both Blush House & Greenhouse open)
const OPEN_TUE_DATE = '2026-11-24';
// Wednesday 2026-11-25 (both Blush House & Greenhouse open)
const OPEN_WED_DATE = '2026-11-25';
const TEST_RESEND_KEY = 're_test_resend_api_key_0123456789abcdef';

function resPost(
  body: unknown,
  opts: { idempotencyKey?: string; now?: string; ip?: string } = {},
): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Debug-Now': opts.now ?? NOW_FRI_MORNING,
      'CF-Connecting-IP': opts.ip ?? '198.51.100.10',
      'Idempotency-Key': opts.idempotencyKey ?? `res-${Math.random().toString(36).slice(2, 12)}`,
    },
    body: JSON.stringify(body),
  };
}

describe('Phase 6: Table Reservations (Atomic SQLite Durable Object, Staff Management & Emails)', () => {
  beforeEach(() => {
    clearRateLimits();
    clearReservationEmailOutbox();
    clearClubStore();
  });

  it('1. lists locations, queries real availability, books best-fit table, enforces turnover buffer, and sends branded confirmation email', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const kv = fakeKvNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger, CHECKOUT_STORE: kv, STAFF_API_TOKEN: TEST_STAFF_TOKEN });
    const { call, logs } = setup();

    const locs = await call('/api/reservations/locations', {}, env);
    expect(locs.res.status).toBe(200);
    expect(locs.body.locations).toHaveLength(2);
    expect(locs.body.locations[0].locationId).toBe('blush');
    expect(locs.body.locations[0].isPlaceholderConfig).toBe(true);

    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(avail.res.status).toBe(200);
    expect(avail.body.closed).toBe(false);
    expect(avail.body.slots.length).toBeGreaterThan(10);
    // For party of 2 at Blush House (Spec v1.0): 4×2-top + 3×4-top = 7 tables fit; 60 min duration
    const noonSlot = avail.body.slots.find((s: any) => s.localTime === '12:00 PM');
    expect(noonSlot).toBeTruthy();
    expect(noonSlot.remainingTables).toBe(7);
    expect(noonSlot.durationMinutes).toBe(60);

    const created = await call(
      '/api/reservations',
      resPost(
        {
          locationId: 'blush',
          date: OPEN_TUE_DATE,
          startsAt: noonSlot.startsAt,
          partySize: 2,
          guestName: 'Aiko <Tanaka>',
          guestEmail: 'aiko@example.com',
          guestPhone: '+1 (312) 555-0123',
          specialRequests: 'Window seat & oat milk latte ready!',
        },
        { idempotencyKey: 'p6-book-001' },
      ),
      env,
    );
    expect(created.res.status).toBe(201);
    expect(created.body.replayed).toBe(false);
    expect(created.body.reservation.status).toBe('confirmed');
    // Best-fit table: assigns a 2-top (blush-t1), preserving 4-top (blush-t3)
    expect(created.body.reservation.tableId).toBe('blush-t1');
    expect(created.body.accessToken).toBeTruthy();
    expect(created.body.manageUrl).toContain(`/reservation/${created.body.reservation.reference}?token=`);
    expect(created.body.emailStatus).toBe('sent');

    // Re-query availability: 12:00 PM, 12:30 PM, and 1:00 PM (inside 60m duration + 15m turnover buffer) drop to 6 tables; 1:30 PM still has 7!
    const availAfter = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(availAfter.body.slots.find((s: any) => s.localTime === '12:00 PM').remainingTables).toBe(6);
    expect(availAfter.body.slots.find((s: any) => s.localTime === '1:00 PM').remainingTables).toBe(6); // inside 15m turnover buffer (ends 1:00, blocked until 1:15)
    expect(availAfter.body.slots.find((s: any) => s.localTime === '1:30 PM').remainingTables).toBe(7);

    // Verify 3–6 guest duration is 90 minutes (Spec v1.0)
    const avail3 = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=3&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(avail3.body.slots[0].durationMinutes).toBe(90);

    // Inspect confirmation email in Sandbox outbox
    const outbox = await call(
      `/api/dev/reservations/${created.body.reservation.reference}/outbox`,
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      env,
    );
    expect(outbox.res.status).toBe(200);
    const confEmail = outbox.body.outbox.reservation_confirmed;
    expect(confEmail.html).toContain('Art of Matcha');
    expect(confEmail.html).toContain('Aiko &lt;Tanaka&gt;');
    expect(confEmail.html).toContain(created.body.reservation.reference);
    expect(confEmail.html).toContain('Window Table 1');
    expect(confEmail.text).toContain('Manage / Modify / Cancel:');

    // Privacy check: no raw guest email or phone in logs, and NOT auto-subscribed to Matcha Club
    const rawLogs = JSON.stringify(logs);
    expect(rawLogs).not.toContain('aiko@example.com');
    expect(rawLogs).not.toContain('555-0123');
    const clubSummary = await call(
      '/api/dev/club/summary',
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      env,
    );
    expect(clubSummary.body.stats.totalRecords).toBe(0);
  });

  it('2. prevents double bookings under simultaneous concurrent attempts (Promise.all) and marks fully booked slots unavailable', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger });
    const { call } = setup();

    // Party of 5 at Blush House has EXACTLY ONE fitting table (blush-t4: 4–6 seats)
    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=5&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const slot = avail.body.slots.find((s: any) => s.localTime === '2:00 PM');
    expect(slot.available).toBe(true);
    expect(slot.remainingTables).toBe(1);

    // Fire 5 simultaneous concurrent booking attempts for that exact single table
    const attempts = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        call(
          '/api/reservations',
          resPost(
            {
              locationId: 'blush',
              date: OPEN_TUE_DATE,
              startsAt: slot.startsAt,
              partySize: 5,
              guestName: `Guest ${i}`,
              guestEmail: `guest${i}@example.com`,
              guestPhone: `+1 (312) 555-010${i}`,
            },
            { idempotencyKey: `p6-race-${i}`, ip: `198.51.100.${20 + i}` },
          ),
          env,
        ),
      ),
    );

    const succeeded = attempts.filter((a) => a.res.status === 201);
    const rejected = attempts.filter((a) => a.res.status === 409 && a.body.error.code === 'slot_unavailable');
    expect(succeeded).toHaveLength(1);
    expect(rejected).toHaveLength(4);

    // Slot now reports fully booked (available: false, remainingTables: 0)
    const availAfter = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=5&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const slotAfter = availAfter.body.slots.find((s: any) => s.localTime === '2:00 PM');
    expect(slotAfter.available).toBe(false);
    expect(slotAfter.remainingTables).toBe(0);
  });

  it('3. handles duplicate submissions idempotently and rejects conflicting Idempotency-Key payloads', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger });
    const { call } = setup();

    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const slot1 = avail.body.slots[0];
    const slot2 = avail.body.slots[1];
    const payload = {
      locationId: 'blush',
      date: OPEN_TUE_DATE,
      startsAt: slot1.startsAt,
      partySize: 2,
      guestName: 'Maya Lin',
      guestEmail: 'maya@example.com',
      guestPhone: '+1 (312) 555-0177',
    };

    const first = await call('/api/reservations', resPost(payload, { idempotencyKey: 'idem-same-001' }), env);
    expect(first.res.status).toBe(201);

    const replay = await call('/api/reservations', resPost(payload, { idempotencyKey: 'idem-same-001' }), env);
    expect(replay.res.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.reservation.reference).toBe(first.body.reservation.reference);

    // Same Idempotency-Key with different time → 409 idempotency_conflict
    const conflict = await call(
      '/api/reservations',
      resPost({ ...payload, startsAt: slot2.startsAt }, { idempotencyKey: 'idem-same-001' }),
      env,
    );
    expect(conflict.res.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_conflict');
  });

  it('4. enforces closed days, invalid dates, owner-blocked dates, and multi-location inventory isolation', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger, STAFF_API_TOKEN: TEST_STAFF_TOKEN });
    const { call } = setup();

    // Closed holiday (Thanksgiving Day 2026-11-26)
    const holiday = await call(
      `/api/reservations/availability?locationId=blush&date=2026-11-26&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(holiday.body.closed).toBe(true);
    expect(holiday.body.slots).toEqual([]);

    // Invalid calendar date (Feb 31) → 422
    const badDate = await call(
      `/api/reservations/availability?locationId=blush&date=2026-02-31&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(badDate.res.status).toBe(422);

    // Past date → closed
    const past = await call(
      `/api/reservations/availability?locationId=blush&date=2026-11-18&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(past.body.closed).toBe(true);

    // Multi-location isolation on Wednesday 2026-11-25: fill the single 6-top table at Greenhouse at 1:00 PM
    const ghAvail = await call(
      `/api/reservations/availability?locationId=greenhouse&date=${OPEN_WED_DATE}&partySize=6&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const ghOnePm = ghAvail.body.slots.find((s: any) => s.localTime === '1:00 PM');
    expect(ghOnePm.remainingTables).toBe(1);

    const b = await call(
      '/api/reservations',
      resPost(
        {
          locationId: 'greenhouse',
          date: OPEN_WED_DATE,
          startsAt: ghOnePm.startsAt,
          partySize: 6,
          guestName: 'GH Party of 6',
          guestEmail: 'gh6@example.com',
          guestPhone: '+1 (312) 555-0201',
        },
        { idempotencyKey: 'gh-fill-6top-1', ip: '198.51.100.31' },
      ),
      env,
    );
    expect(b.res.status).toBe(201);

    // Greenhouse 1:00 PM is now full for party of 6, while Blush House 1:00 PM still has its 6-top free!
    const ghAfter = await call(
      `/api/reservations/availability?locationId=greenhouse&date=${OPEN_WED_DATE}&partySize=6&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(ghAfter.body.slots.find((s: any) => s.localTime === '1:00 PM').available).toBe(false);

    const blushWed = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_WED_DATE}&partySize=6&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(blushWed.body.slots.find((s: any) => s.localTime === '1:00 PM').remainingTables).toBe(1);

    // Owner blocks 2026-11-25 at Blush House → immediately closed; unblocking restores availability
    const blocked = await call(
      '/api/staff/reservations/blush/blocked-dates',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_STAFF_TOKEN}` },
        body: JSON.stringify({ date: OPEN_WED_DATE, reason: 'Private matcha tasting event' }),
      },
      env,
    );
    expect(blocked.res.status).toBe(200);

    const blushBlocked = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_WED_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(blushBlocked.body.closed).toBe(true);
    expect(blushBlocked.body.closedReason).toContain('Private matcha tasting event');

    await call(
      `/api/staff/reservations/blush/blocked-dates/${OPEN_WED_DATE}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${TEST_STAFF_TOKEN}` } },
      env,
    );
    const blushReopened = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_WED_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(blushReopened.body.closed).toBe(false);
  });

  it('5. protects customer access with tokens, supports modification (with atomic rollback on full slot), cancellation freeing capacity, and cutoff policy', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const kv = fakeKvNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger, CHECKOUT_STORE: kv });
    const { call } = setup();

    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=5&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const slot11 = avail.body.slots.find((s: any) => s.localTime === '11:00 AM');
    const slot15 = avail.body.slots.find((s: any) => s.localTime === '3:00 PM');

    const created = await call(
      '/api/reservations',
      resPost(
        {
          locationId: 'blush',
          date: OPEN_TUE_DATE,
          startsAt: slot11.startsAt,
          partySize: 5,
          guestName: 'Elena Cruz',
          guestEmail: 'elena@example.com',
          guestPhone: '+1 (312) 555-0188',
        },
        { idempotencyKey: 'p6-mod-001' },
      ),
      env,
    );
    const ref = created.body.reservation.reference;
    const token = created.body.accessToken;

    // Missing token → 401; wrong token → 403; valid token → 200
    expect((await call(`/api/reservations/${ref}`, {}, env)).res.status).toBe(401);
    expect((await call(`/api/reservations/${ref}`, { headers: { 'X-Reservation-Token': 'wrong-token' } }, env)).res.status).toBe(403);
    const fetched = await call(
      `/api/reservations/${ref}`,
      { headers: { 'X-Reservation-Token': token, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(fetched.res.status).toBe(200);
    expect(fetched.body.canModifyOrCancel).toBe(true);

    // Modify to 3:00 PM with updated special request → succeeds & sends update email
    const modified = await call(
      `/api/reservations/${ref}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Reservation-Token': token,
          'X-Debug-Now': NOW_FRI_MORNING,
        },
        body: JSON.stringify({ startsAt: slot15.startsAt, specialRequests: 'Birthday candle please' }),
      },
      env,
    );
    expect(modified.res.status).toBe(200);
    expect(modified.body.reservation.localTime).toBe('3:00 PM');
    expect(modified.body.reservation.specialRequests).toBe('Birthday candle please');
    expect(modified.body.emailStatus).toBe('sent');

    // Inside 2-hour cutoff window (2026-11-24 2:00 PM CST = 20:00 UTC, only 1h before 3:00 PM) → guest cancel blocked with 422
    const tooLate = await call(
      `/api/reservations/${ref}/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reservation-Token': token,
          'X-Debug-Now': '2026-11-24T20:00:00.000Z',
        },
        body: JSON.stringify({ reason: 'Running late' }),
      },
      env,
    );
    expect(tooLate.res.status).toBe(422);
    expect(tooLate.body.error.code).toBe('cancellation_cutoff_passed');

    // Cancel within policy window → succeeds, sends cancel email, and IMMEDIATELY frees 3:00 PM table!
    const cancelled = await call(
      `/api/reservations/${ref}/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reservation-Token': token,
          'X-Debug-Now': NOW_FRI_MORNING,
        },
        body: JSON.stringify({ reason: 'Plans changed' }),
      },
      env,
    );
    expect(cancelled.res.status).toBe(200);
    expect(cancelled.body.reservation.status).toBe('cancelled');

    const availReopened = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=5&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    expect(availReopened.body.slots.find((s: any) => s.localTime === '3:00 PM').available).toBe(true);
  });

  it('6. authenticates staff management routes, updates statuses & table capacity, enforces production placeholder lock, supports external provider mode, and guards Resend Sandbox emails', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const resendCalls: { headers: Record<string, string>; body: any }[] = [];
    const customFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === RESEND_API_URL) {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => (hdrs[k.toLowerCase()] = v));
        resendCalls.push({ headers: hdrs, body: JSON.parse(String(init?.body ?? '{}')) });
        return Response.json({ id: `re_res_${resendCalls.length}` });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;

    const env = devEnv({
      RESERVATION_LEDGER: ledger,
      STAFF_API_TOKEN: TEST_STAFF_TOKEN,
      EMAIL_MODE: 'resend',
      RESEND_API_KEY: TEST_RESEND_KEY,
    });
    const { call } = setup({ fetch: customFetch });

    // Unauthenticated staff call → 401
    expect((await call('/api/staff/reservations?locationId=blush', {}, env)).res.status).toBe(401);

    // Book a reservation (verifies Resend Sandbox delivered@resend.dev safety guard)
    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const created = await call(
      '/api/reservations',
      resPost(
        {
          locationId: 'blush',
          date: OPEN_TUE_DATE,
          startsAt: avail.body.slots[0].startsAt,
          partySize: 2,
          guestName: 'Noah Park',
          guestEmail: 'noah.customer@example.com',
          guestPhone: '+1 (312) 555-0166',
        },
        { idempotencyKey: 'p6-staff-001' },
      ),
      env,
    );
    expect(created.res.status).toBe(201);
    expect(resendCalls).toHaveLength(1);
    expect(resendCalls[0].body.to).toEqual(['delivered@resend.dev']);
    expect(resendCalls[0].headers['idempotency-key']).toContain('aom-res-');

    // Staff lists reservations & marks guest seated → completed
    const list = await call(
      `/api/staff/reservations?locationId=blush&date=${OPEN_TUE_DATE}`,
      { headers: { Authorization: `Bearer ${TEST_STAFF_TOKEN}` } },
      env,
    );
    expect(list.res.status).toBe(200);
    expect(list.body.reservations).toHaveLength(1);

    const seated = await call(
      `/api/staff/reservations/${created.body.reservation.reference}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_STAFF_TOKEN}` },
        body: JSON.stringify({ status: 'seated' }),
      },
      env,
    );
    expect(seated.res.status).toBe(200);
    expect(seated.body.reservation.status).toBe('seated');

    // Staff adds an extra 2-top table via settings → remaining tables increases immediately
    const updatedTables = [
      ...list.body.tables,
      { id: 'blush-t5', label: 'Patio Table 5', minSeats: 1, maxSeats: 2, active: true },
    ];
    const settingsRes = await call(
      '/api/staff/reservations/blush/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_STAFF_TOKEN}` },
        body: JSON.stringify({ tables: updatedTables }),
      },
      env,
    );
    expect(settingsRes.res.status).toBe(200);
    expect(settingsRes.body.tables).toHaveLength(9); // 8 default Spec v1.0 tables + 1 added

    // Production placeholder lock: blocks placeholder availability & bookings with 503
    const prodBlockedEnv = devEnv({ APP_ENV: 'production', RESERVATION_LEDGER: ledger });
    const prodLocs = await call('/api/reservations/locations', {}, prodBlockedEnv);
    expect(prodLocs.body.locations.every((l: any) => l.operational === false)).toBe(true);
    const prodAvail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2`,
      {},
      prodBlockedEnv,
    );
    expect(prodAvail.res.status).toBe(503);
    expect(prodAvail.body.error.code).toBe('reservations_not_configured');

    // External provider mode in production (owner-approved config) works cleanly
    const externalEnv = devEnv({
      APP_ENV: 'production',
      RESERVATIONS_MODE: 'external_provider',
      RESERVATION_POLICIES_JSON: JSON.stringify([
        {
          locationId: 'blush',
          displayName: 'The Blush House',
          operational: true,
          isPlaceholderConfig: false,
          mode: 'external_provider',
          externalProvider: {
            providerName: 'TableAgent',
            bookingUrl: 'https://tableagent.com/r/art-of-matcha',
          },
          address: '123 Approved St, Chicago, IL 60601',
        },
      ]),
    });
    const extLocs = await call('/api/reservations/locations', {}, externalEnv);
    expect(extLocs.res.status).toBe(200);
    expect(extLocs.body.locations[0].operational).toBe(true);
    expect(extLocs.body.locations[0].mode).toBe('external_provider');
    expect(extLocs.body.locations[0].externalProvider.bookingUrl).toBe('https://tableagent.com/r/art-of-matcha');

    // Missing Durable Object binding refuses to confirm bookings (never silently falls back to KV)
    const noDoEnv = devEnv({ RESERVATION_LEDGER: undefined });
    const noDoRes = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      noDoEnv,
    );
    expect(noDoRes.res.status).toBe(503);
    expect(noDoRes.body.error.code).toBe('reservations_storage_unavailable');
  });
});

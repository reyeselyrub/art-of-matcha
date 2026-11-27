import { clearMenuCache } from '../../worker/catalog/menuService';
import { clearCheckoutStore } from '../../worker/checkout/store';
import { clearClubStore } from '../../worker/club/store';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { buildGoogleMapsDirectionsUrl } from '../../worker/locations/config';
import { clearNotificationStore } from '../../worker/notifications/service';
import { clearIdempotencyLedger } from '../../worker/orders/idempotency';
import { clearReservationEmailOutbox } from '../../worker/reservations/emails';
import { fakeSquareApi, importedCatalog } from './catalogHelpers';
import {
  createSqliteDurableObjectNamespace,
  devEnv,
  fakeKvNamespace,
  setup,
  TEST_DIAG,
  TEST_STAFF_TOKEN,
} from './helpers';

const OPEN_NOW = '2026-11-20T18:00:00.000Z';

const TWO_APPROVED_LOCATIONS = JSON.stringify([
  {
    id: 'blush',
    name: 'The Blush House',
    area: 'West Loop',
    operational: true,
    addressApproved: true,
    address: '214 N Green St, Chicago, IL 60607',
    googleMapsPlaceId: 'ChIJBlushPlaceId001',
    contactPhone: '+1 (312) 555-0101',
    contactEmail: 'blush@artofmatcha.example',
    hours: [{ d: 'Monday–Sunday', t: '8 AM–7 PM' }],
  },
  {
    id: 'greenhouse',
    name: 'The Greenhouse',
    area: 'Lincoln Park',
    operational: true,
    addressApproved: true,
    address: '920 W Armitage Ave, Chicago, IL 60614',
    googleMapsPlaceId: 'ChIJGreenhousePlaceId002',
    contactPhone: '+1 (312) 555-0202',
    contactEmail: 'greenhouse@artofmatcha.example',
    hours: [{ d: 'Wednesday–Sunday', t: '9 AM–6 PM' }],
  },
]);

describe('Phase 7: Google Maps Directions, Multi-Location Accuracy & Security Hardening', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearClubStore();
    clearReservationEmailOutbox();
    clearRateLimits();
  });

  it('1. never invents addresses when unapproved, and generates exact official Google Maps Directions URLs per location when owner-approved', async () => {
    expect(buildGoogleMapsDirectionsUrl({ address: null, googleMapsPlaceId: null })).toBeNull();
    expect(
      buildGoogleMapsDirectionsUrl({
        address: '214 N Green St, Chicago, IL 60607',
        googleMapsPlaceId: 'ChIJBlushPlaceId001',
      }),
    ).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=214+N+Green+St%2C+Chicago%2C+IL+60607&destination_place_id=ChIJBlushPlaceId001',
    );

    const { call } = setup();

    // Default unapproved config: neither location claims to be operational or exposes a fake address
    const unapproved = await call('/api/locations', {}, devEnv());
    expect(unapproved.res.status).toBe(200);
    expect(unapproved.body.locations).toHaveLength(2);
    for (const loc of unapproved.body.locations) {
      expect(loc.addressApproved).toBe(false);
      expect(loc.operational).toBe(false);
      expect(loc.address).toBeNull();
      expect(loc.directionsUrl).toBeNull();
    }

    // Owner-approved config: each location returns its own official Google Maps Directions URL
    const approved = await call(
      '/api/locations',
      {},
      devEnv({ CAFE_LOCATIONS_JSON: TWO_APPROVED_LOCATIONS }),
    );
    expect(approved.res.status).toBe(200);
    const blush = approved.body.locations.find((l: any) => l.id === 'blush');
    const greenhouse = approved.body.locations.find((l: any) => l.id === 'greenhouse');
    expect(blush.directionsUrl).toContain('https://www.google.com/maps/dir/?api=1&destination=');
    expect(blush.directionsUrl).toContain('ChIJBlushPlaceId001');
    expect(greenhouse.directionsUrl).toContain('https://www.google.com/maps/dir/?api=1&destination=');
    expect(greenhouse.directionsUrl).toContain('ChIJGreenhousePlaceId002');
    expect(blush.directionsUrl).not.toBe(greenhouse.directionsUrl);
  });

  it('2. order confirmation uses the selected pickup location directions URL (never a hardcoded default) and never stores raw accessToken in KV idempotency entries', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    const env = devEnv({
      CHECKOUT_STORE: kv,
      CAFE_LOCATIONS_JSON: TWO_APPROVED_LOCATIONS,
    });
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Debug-Now': OPEN_NOW,
            'Idempotency-Key': 'p7-greenhouse-directions-001',
          },
          body: JSON.stringify({
            lines: [{ pid: 'everyday', qty: 1, config: { milk: 'oat', sweet: 'Regular', extras: {} } }],
            customer: { name: 'Rina Sato', email: 'rina@example.com', phone: '+1 (312) 555-0144' },
            pickup: { mode: 'asap', locationId: 'greenhouse' },
          }),
        },
        env,
      )
    ).body;

    // Security audit check: KV must NEVER store the plaintext customer accessToken
    for (const [k, v] of kv.map.entries()) {
      expect(v, `KV key ${k} must not contain raw accessToken`).not.toContain(created.accessToken);
    }

    // Pay and verify confirmation returns The Greenhouse's exact official Google Maps Directions URL
    const paid = await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(paid.res.status).toBe(200);
    expect(paid.body.confirmation.pickup.siteLocationId).toBe('greenhouse');
    expect(paid.body.confirmation.pickup.locationAddress).toBe('920 W Armitage Ave, Chicago, IL 60614');
    expect(paid.body.confirmation.pickup.directionsUrl).toContain('https://www.google.com/maps/dir/?api=1');
    expect(paid.body.confirmation.pickup.directionsUrl).toContain('ChIJGreenhousePlaceId002');
    expect(paid.body.confirmation.pickup.directionsUrl).not.toContain('Blush');
  });

  it('3. enforces durable KV in production for Matcha Club, reports storage bindings in /api/health, and exports CSV reservations safely against formula injection', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const { call } = setup();

    // Production Matcha Club signup without KV binding → 503 storage_unavailable
    const prodNoKv = devEnv({ APP_ENV: 'production', CHECKOUT_STORE: undefined });
    const clubFail = await call(
      '/api/club/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'prod@example.com', consent: true, source: 'club' }),
      },
      prodNoKv,
    );
    expect(clubFail.res.status).toBe(503);
    expect(clubFail.body.error.code).toBe('storage_unavailable');

    // Health endpoint reports kv and reservationsLedger status cleanly
    const healthOk = await call('/api/health', {}, devEnv({ RESERVATION_LEDGER: ledger }));
    expect(healthOk.body.checks.kv).toBe('configured');
    expect(healthOk.body.checks.reservationsLedger).toBe('configured');

    // Create a reservation with spreadsheet formula characters in specialRequests & export CSV
    const env = devEnv({ RESERVATION_LEDGER: ledger, STAFF_API_TOKEN: TEST_STAFF_TOKEN });
    const avail = await call(
      '/api/reservations/availability?locationId=blush&date=2026-11-24&partySize=2&now=2026-11-20T16:00:00.000Z',
      {},
      env,
    );
    await call(
      '/api/reservations',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Debug-Now': '2026-11-20T16:00:00.000Z',
          'Idempotency-Key': 'p7-csv-export-001',
        },
        body: JSON.stringify({
          locationId: 'blush',
          date: '2026-11-24',
          startsAt: avail.body.slots[0].startsAt,
          partySize: 2,
          guestName: '=CMD()',
          guestEmail: 'csv@example.com',
          guestPhone: '+1 (312) 555-0190',
          specialRequests: '+SUM(A1:A5)',
        }),
      },
      env,
    );

    // Unauthenticated export → 401
    expect((await call('/api/staff/reservations/export?locationId=blush&format=csv', {}, env)).res.status).toBe(401);

    // Authenticated CSV export neutralizes leading = and + with leading single quote
    const exported = await call(
      '/api/staff/reservations/export?locationId=blush&format=csv',
      { headers: { Authorization: `Bearer ${TEST_STAFF_TOKEN}` } },
      env,
    );
    expect(exported.res.status).toBe(200);
    expect(exported.res.headers.get('Content-Type')).toContain('text/csv');
    expect(exported.text).toContain('"\'=CMD()"');
    expect(exported.text).toContain('"\'+SUM(A1:A5)"');
  });
});

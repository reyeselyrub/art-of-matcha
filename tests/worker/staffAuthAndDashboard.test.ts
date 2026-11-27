import { vi } from 'vitest';
import {
  devPreviewSignIn,
  fetchStaffMe,
  StaffApiError,
} from '../../src/services/staffReservationService';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { clearReservationEmailOutbox } from '../../worker/reservations/emails';
import { clearAccessJwksCache } from '../../worker/staff/auth';
import {
  createSqliteDurableObjectNamespace,
  devEnv,
  setup,
} from './helpers';

const TEAM_DOMAIN = 'artofmatcha.cloudflareaccess.com';
const ISSUER = `https://${TEAM_DOMAIN}`;
const CERTS_URL = `${ISSUER}/cdn-cgi/access/certs`;
const AUD_TAG = 'aom-staff-app-aud-0123456789abcdef';
const OWNER_EMAIL = 'owner@artofmatcha.example';
const HOST_EMAIL = 'host@artofmatcha.example';
const REVOKED_EMAIL = 'former.employee@artofmatcha.example';

const NOW_FRI_MORNING = '2026-11-20T16:00:00.000Z';
const OPEN_TUE_DATE = '2026-11-24';

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generateRsaFixture(kid: string) {
  const kp = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const publicJwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey & {
    kid?: string;
    alg?: string;
    use?: string;
  };
  publicJwk.kid = kid;
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  const signJwt = async (
    payload: Record<string, unknown>,
    headerOverrides: Record<string, unknown> = {},
  ) => {
    const header = { alg: 'RS256', typ: 'JWT', kid, ...headerOverrides };
    const hB64 = toBase64Url(JSON.stringify(header));
    const pB64 = toBase64Url(JSON.stringify(payload));
    const sigBuf = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      kp.privateKey,
      new TextEncoder().encode(`${hB64}.${pB64}`),
    );
    return `${hB64}.${pB64}.${toBase64Url(new Uint8Array(sigBuf))}`;
  };

  return { publicJwk, signJwt };
}

describe('Production Preparation 1: Secure Staff Reservation Dashboard (Cloudflare Access JWT + RBAC + Audit Log)', () => {
  beforeEach(() => {
    clearRateLimits();
    clearReservationEmailOutbox();
    clearAccessJwksCache();
  });

  it('1. verifies RS256 Cloudflare Access JWTs (signature, iss, aud, exp, alg) and rejects tampered, expired, or unlisted accounts', async () => {
    const primary = await generateRsaFixture('kid-primary-1');
    const rogue = await generateRsaFixture('kid-primary-1'); // Same kid, different private key!
    const nowSec = Math.floor(Date.parse(NOW_FRI_MORNING) / 1000);

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === CERTS_URL) {
        return Response.json({ keys: [primary.publicJwk] });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;

    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({
      RESERVATION_LEDGER: ledger,
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD_TAG,
      STAFF_OWNER_EMAILS: OWNER_EMAIL,
      STAFF_HOST_EMAILS: HOST_EMAIL,
    });
    const { call } = setup({ fetch: mockFetch });

    // 1a. Unauthenticated → 401
    expect((await call('/api/staff/me', { headers: { 'X-Debug-Now': NOW_FRI_MORNING } }, env)).res.status).toBe(401);

    // 1b. Valid Owner JWT via Cf-Access-Jwt-Assertion header → 200 owner
    const ownerJwt = await primary.signJwt({
      iss: ISSUER,
      aud: [AUD_TAG],
      email: OWNER_EMAIL,
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });
    const ownerMe = await call(
      '/api/staff/me',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(ownerMe.res.status).toBe(200);
    expect(ownerMe.body.actor.email).toBe(OWNER_EMAIL);
    expect(ownerMe.body.actor.role).toBe('owner');
    expect(ownerMe.body.actor.authMethod).toBe('cloudflare_access');
    expect(ownerMe.body.actor.permissions.manageSettings).toBe(true);

    // 1c. Valid Host JWT via CF_Authorization cookie → 200 host (least-privilege permissions)
    const hostJwt = await primary.signJwt({
      iss: ISSUER,
      aud: [AUD_TAG],
      email: HOST_EMAIL,
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });
    const hostMe = await call(
      '/api/staff/me',
      { headers: { Cookie: `CF_Authorization=${hostJwt}`, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(hostMe.res.status).toBe(200);
    expect(hostMe.body.actor.role).toBe('host');
    expect(hostMe.body.actor.permissions.viewReservations).toBe(true);
    expect(hostMe.body.actor.permissions.updateReservationStatus).toBe(true);
    expect(hostMe.body.actor.permissions.manageBlockedDates).toBe(false);
    expect(hostMe.body.actor.permissions.manageSettings).toBe(false);
    expect(hostMe.body.actor.permissions.exportData).toBe(false);
    expect(hostMe.body.actor.permissions.viewAuditLog).toBe(false);

    // 1d. Valid JWT for revoked / unlisted employee → 403 staff_role_denied
    const revokedJwt = await primary.signJwt({
      iss: ISSUER,
      aud: [AUD_TAG],
      email: REVOKED_EMAIL,
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });
    const revokedRes = await call(
      '/api/staff/me',
      { headers: { 'Cf-Access-Jwt-Assertion': revokedJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(revokedRes.res.status).toBe(403);
    expect(revokedRes.body.error.code).toBe('staff_role_denied');

    // 1e. Forged signature (signed with rogue key) → 401
    const forgedJwt = await rogue.signJwt({
      iss: ISSUER,
      aud: [AUD_TAG],
      email: OWNER_EMAIL,
      exp: nowSec + 3600,
    });
    expect(
      (
        await call(
          '/api/staff/me',
          { headers: { 'Cf-Access-Jwt-Assertion': forgedJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
          env,
        )
      ).res.status,
    ).toBe(401);

    // 1f. Tampered payload (host JWT payload swapped to owner email without re-signing) → 401
    const [hPart, , sPart] = hostJwt.split('.');
    const tamperedPayload = toBase64Url(
      JSON.stringify({ iss: ISSUER, aud: [AUD_TAG], email: OWNER_EMAIL, exp: nowSec + 3600 }),
    );
    expect(
      (
        await call(
          '/api/staff/me',
          {
            headers: {
              'Cf-Access-Jwt-Assertion': `${hPart}.${tamperedPayload}.${sPart}`,
              'X-Debug-Now': NOW_FRI_MORNING,
            },
          },
          env,
        )
      ).res.status,
    ).toBe(401);

    // 1g. Wrong issuer → 401
    const wrongIss = await primary.signJwt({
      iss: 'https://evil-team.cloudflareaccess.com',
      aud: [AUD_TAG],
      email: OWNER_EMAIL,
      exp: nowSec + 3600,
    });
    expect(
      (
        await call(
          '/api/staff/me',
          { headers: { 'Cf-Access-Jwt-Assertion': wrongIss, 'X-Debug-Now': NOW_FRI_MORNING } },
          env,
        )
      ).res.status,
    ).toBe(401);

    // 1h. Wrong audience → 401
    const wrongAud = await primary.signJwt({
      iss: ISSUER,
      aud: ['some-other-app-aud'],
      email: OWNER_EMAIL,
      exp: nowSec + 3600,
    });
    expect(
      (
        await call(
          '/api/staff/me',
          { headers: { 'Cf-Access-Jwt-Assertion': wrongAud, 'X-Debug-Now': NOW_FRI_MORNING } },
          env,
        )
      ).res.status,
    ).toBe(401);

    // 1i. Expired JWT → 401 access_jwt_expired
    const expiredJwt = await primary.signJwt({
      iss: ISSUER,
      aud: [AUD_TAG],
      email: OWNER_EMAIL,
      exp: nowSec - 120,
    });
    const expRes = await call(
      '/api/staff/me',
      { headers: { 'Cf-Access-Jwt-Assertion': expiredJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(expRes.res.status).toBe(401);
    expect(expRes.body.error.code).toBe('access_jwt_expired');

    // 1j. Algorithm confusion (alg: "none") → 401
    const noneJwt = `${toBase64Url(JSON.stringify({ alg: 'none', kid: 'kid-primary-1' }))}.${toBase64Url(JSON.stringify({ iss: ISSUER, aud: [AUD_TAG], email: OWNER_EMAIL, exp: nowSec + 3600 }))}.`;
    expect(
      (
        await call(
          '/api/staff/me',
          { headers: { 'Cf-Access-Jwt-Assertion': noneJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
          env,
        )
      ).res.status,
    ).toBe(401);
  });

  it('2. enforces least-privilege RBAC across Host and Owner actions and records persistent SQLite audit logs', async () => {
    const primary = await generateRsaFixture('kid-rbac-1');
    const nowSec = Math.floor(Date.parse(NOW_FRI_MORNING) / 1000);
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === CERTS_URL) return Response.json({ keys: [primary.publicJwk] });
      return Response.json({}, { status: 404 });
    }) as typeof fetch;

    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({
      RESERVATION_LEDGER: ledger,
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD_TAG,
      STAFF_OWNER_EMAILS: OWNER_EMAIL,
      STAFF_HOST_EMAILS: HOST_EMAIL,
    });
    const { call } = setup({ fetch: mockFetch });

    const ownerJwt = await primary.signJwt({ iss: ISSUER, aud: [AUD_TAG], email: OWNER_EMAIL, exp: nowSec + 3600 });
    const hostJwt = await primary.signJwt({ iss: ISSUER, aud: [AUD_TAG], email: HOST_EMAIL, exp: nowSec + 3600 });

    // Create a real booking in SQLite Durable Object
    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const created = await call(
      '/api/reservations',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Debug-Now': NOW_FRI_MORNING,
          'Idempotency-Key': 'staff-rbac-book-001',
        },
        body: JSON.stringify({
          locationId: 'blush',
          date: OPEN_TUE_DATE,
          startsAt: avail.body.slots[0].startsAt,
          partySize: 2,
          guestName: 'Mina Park',
          guestEmail: 'mina@example.com',
          guestPhone: '+1 (312) 555-0133',
        }),
      },
      env,
    );
    const ref = created.body.reservation.reference;

    // HOST can list reservations & mark guest seated
    const hostList = await call(
      `/api/staff/reservations?locationId=blush&date=${OPEN_TUE_DATE}`,
      { headers: { 'Cf-Access-Jwt-Assertion': hostJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(hostList.res.status).toBe(200);
    expect(hostList.body.reservations).toHaveLength(1);

    const hostSeat = await call(
      `/api/staff/reservations/${ref}/status`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': hostJwt,
          'X-Debug-Now': NOW_FRI_MORNING,
        },
        body: JSON.stringify({ status: 'seated' }),
      },
      env,
    );
    expect(hostSeat.res.status).toBe(200);
    expect(hostSeat.body.reservation.status).toBe('seated');

    // HOST is DENIED (403) on all Owner-only endpoints
    const hostBlock = await call(
      '/api/staff/reservations/blush/blocked-dates',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': hostJwt, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ date: '2026-11-26', reason: 'Thanksgiving' }),
      },
      env,
    );
    expect(hostBlock.res.status).toBe(403);
    expect(hostBlock.body.error.code).toBe('insufficient_role_permissions');

    const hostSettings = await call(
      '/api/staff/reservations/blush/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': hostJwt, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ tables: hostList.body.tables }),
      },
      env,
    );
    expect(hostSettings.res.status).toBe(403);

    const hostExport = await call(
      '/api/staff/reservations/export?locationId=blush&format=csv',
      { headers: { 'Cf-Access-Jwt-Assertion': hostJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(hostExport.res.status).toBe(403);

    const hostAudit = await call(
      '/api/staff/reservations/audit?locationId=blush',
      { headers: { 'Cf-Access-Jwt-Assertion': hostJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(hostAudit.res.status).toBe(403);

    // OWNER succeeds on blocked-dates, settings, export, and audit log
    const ownerBlock = await call(
      '/api/staff/reservations/blush/blocked-dates',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': ownerJwt, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ date: '2026-11-26', reason: 'Thanksgiving' }),
      },
      env,
    );
    expect(ownerBlock.res.status).toBe(200);

    const ownerExport = await call(
      '/api/staff/reservations/export?locationId=blush&format=json',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(ownerExport.res.status).toBe(200);

    // Persistent SQLite audit log records both Host and Owner actors with exact actions
    const audit = await call(
      '/api/staff/reservations/audit?locationId=blush',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(audit.res.status).toBe(200);
    expect(audit.body.entries.length).toBe(3);
    expect(audit.body.entries.some((e: any) => e.actorEmail === HOST_EMAIL && e.actorRole === 'host' && e.action === 'status_changed')).toBe(true);
    expect(audit.body.entries.some((e: any) => e.actorEmail === OWNER_EMAIL && e.actorRole === 'owner' && e.action === 'date_blocked')).toBe(true);
    expect(audit.body.entries.some((e: any) => e.actorEmail === OWNER_EMAIL && e.actorRole === 'owner' && e.action === 'data_exported')).toBe(true);
  });

  it('3. allows HttpOnly dev preview cookie locally in development while hard-disabling dev-login (404) and dev cookies in production', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const { call } = setup();
    const localEnv = devEnv({ RESERVATION_LEDGER: ledger });

    // Local dev login sets HttpOnly cookie (no token exposed to JS)
    const login = await call(
      '/api/staff/dev-login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'host' }),
      },
      localEnv,
    );
    expect(login.res.status).toBe(200);
    const setCookie = login.res.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('aom_dev_staff=');
    expect(setCookie).toContain('HttpOnly');
    const cookiePair = setCookie.split(';')[0];

    // Dev cookie authenticates as host in development
    const devMe = await call('/api/staff/me', { headers: { Cookie: cookiePair } }, localEnv);
    expect(devMe.res.status).toBe(200);
    expect(devMe.body.actor.role).toBe('host');

    // In PRODUCTION: /api/staff/dev-login returns 404 AND dev cookie is completely rejected!
    const prodEnv = devEnv({
      APP_ENV: 'production',
      RESERVATION_LEDGER: ledger,
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD_TAG,
      STAFF_OWNER_EMAILS: OWNER_EMAIL,
    });
    const prodDevLogin = await call(
      '/api/staff/dev-login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'owner' }),
      },
      prodEnv,
    );
    expect(prodDevLogin.res.status).toBe(404);

    const prodWithDevCookie = await call(
      '/api/staff/me',
      { headers: { Cookie: cookiePair } },
      prodEnv,
    );
    expect(prodWithDevCookie.res.status).toBe(401);
  });

  it('4. enforces the 5-employee fictional portfolio RBAC matrix (Owner, Café Manager, Shift Lead, Host, Barista)', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({ RESERVATION_LEDGER: ledger });
    const { call } = setup();

    const loginAs = async (role: string) => {
      const res = await call(
        '/api/staff/dev-login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role }),
        },
        env,
      );
      expect(res.res.status).toBe(200);
      const cookie = (res.res.headers.get('Set-Cookie') ?? '').split(';')[0];
      const me = await call('/api/staff/me', { headers: { Cookie: cookie } }, env);
      expect(me.res.status).toBe(200);
      return { cookie, actor: me.body.actor };
    };

    const owner = await loginAs('owner');
    const manager = await loginAs('manager');
    const shiftLead = await loginAs('shift_lead');
    const host = await loginAs('host');
    const barista = await loginAs('barista');

    // Verify fictional @artofmatcha.example identities
    expect(owner.actor.email).toBe('sophia.bennett@artofmatcha.example');
    expect(manager.actor.email).toBe('emma.collins@artofmatcha.example');
    expect(shiftLead.actor.email).toBe('lucas.carter@artofmatcha.example');
    expect(host.actor.email).toBe('mia.parker@artofmatcha.example');
    expect(barista.actor.email).toBe('noah.wilson@artofmatcha.example');

    // Create a booking to test reservation mutations
    const avail = await call(
      `/api/reservations/availability?locationId=blush&date=${OPEN_TUE_DATE}&partySize=2&now=${encodeURIComponent(NOW_FRI_MORNING)}`,
      {},
      env,
    );
    const booking = await call(
      '/api/reservations',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Debug-Now': NOW_FRI_MORNING,
          'Idempotency-Key': 'rbac-5role-booking-1',
        },
        body: JSON.stringify({
          locationId: 'blush',
          date: OPEN_TUE_DATE,
          startsAt: avail.body.slots[0].startsAt,
          partySize: 2,
          guestName: 'Claire Park',
          guestEmail: 'claire@example.com',
          guestPhone: '+1 (469) 555-0192',
        }),
      },
      env,
    );
    expect(booking.res.status).toBe(201);
    const ref = booking.body.reservation.reference;

    // Barista (Noah): can view reservations, CANNOT update reservation status (403)
    const baristaList = await call(
      `/api/staff/reservations?locationId=blush&date=${OPEN_TUE_DATE}`,
      { headers: { Cookie: barista.cookie, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(baristaList.res.status).toBe(200);

    const baristaMutate = await call(
      `/api/staff/reservations/${ref}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: barista.cookie, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ locationId: 'blush', status: 'seated' }),
      },
      env,
    );
    expect(baristaMutate.res.status).toBe(403);

    // Shift Lead (Lucas) & Host (Mia): can update status, CANNOT block dates (403)
    const leadSeat = await call(
      `/api/staff/reservations/${ref}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: shiftLead.cookie, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ locationId: 'blush', status: 'seated' }),
      },
      env,
    );
    expect(leadSeat.res.status).toBe(200);

    const hostBlock = await call(
      '/api/staff/reservations/blush/blocked-dates',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: host.cookie, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ date: '2026-12-31', reason: 'NYE' }),
      },
      env,
    );
    expect(hostBlock.res.status).toBe(403);

    // Café Manager (Emma): CAN block dates & view audit log, CANNOT update global settings or export (403)
    const managerBlock = await call(
      '/api/staff/reservations/blush/blocked-dates',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: manager.cookie, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ date: '2026-12-31', reason: 'Private tasting' }),
      },
      env,
    );
    expect(managerBlock.res.status).toBe(200);

    const managerAudit = await call(
      '/api/staff/reservations/audit?locationId=blush',
      { headers: { Cookie: manager.cookie, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(managerAudit.res.status).toBe(200);

    const managerExport = await call(
      '/api/staff/reservations/export?locationId=blush&format=csv',
      { headers: { Cookie: manager.cookie, 'X-Debug-Now': NOW_FRI_MORNING } },
      env,
    );
    expect(managerExport.res.status).toBe(403);

    const managerSettings = await call(
      '/api/staff/reservations/blush/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: manager.cookie, 'X-Debug-Now': NOW_FRI_MORNING },
        body: JSON.stringify({ maxAdvanceDays: 14 }),
      },
      env,
    );
    expect(managerSettings.res.status).toBe(403);
  });

  it('5. regression: fetchStaffMe parses flattened 401 error.devPreviewAvailable=true so the dev-only Sophia Bennett login panel appears in development and stays hidden in production', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const { worker } = setup();

    // 5a. Development Worker returns flattened 401 { error: { code, message, devPreviewAvailable: true } }
    const devEnvironment = devEnv({ RESERVATION_LEDGER: ledger });
    let cookieJar = '';
    const devFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (cookieJar) headers.set('Cookie', cookieJar);
      const res = await worker.fetch(
        new Request(new URL(String(input), 'http://localhost:5173').toString(), { ...init, headers }),
        devEnvironment,
      );
      const setCookie = res.headers.get('Set-Cookie');
      if (setCookie) cookieJar = setCookie.split(';')[0];
      return res;
    }) as typeof fetch;

    vi.stubGlobal('fetch', devFetch);
    try {
      let caught: unknown = null;
      try {
        await fetchStaffMe();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(StaffApiError);
      const staffErr = caught as StaffApiError;
      expect(staffErr.status).toBe(401);
      expect(staffErr.code).toBe('unauthorized');
      // Regression assertion: previously read err.details.devPreviewAvailable (always false), hiding the Sophia Bennett button!
      expect(staffErr.devPreviewAvailable).toBe(true);

      // Clicking "Sophia Bennett (Owner)" calls devPreviewSignIn('owner') -> HttpOnly cookie -> authenticated Owner session
      const loginRes = await devPreviewSignIn('owner');
      expect(loginRes.ok).toBe(true);
      expect(cookieJar.startsWith('aom_dev_staff=')).toBe(true);

      const me = await fetchStaffMe();
      expect(me.ok).toBe(true);
      expect(me.devPreviewAvailable).toBe(true);
      expect(me.actor.name).toBe('Sophia Bennett');
      expect(me.actor.email).toBe('sophia.bennett@artofmatcha.example');
      expect(me.actor.role).toBe('owner');
      expect(me.actor.authMethod).toBe('dev_preview_cookie');

      // 5b. Backward compatibility: nested error.details.devPreviewAvailable=true also sets devPreviewAvailable=true
      vi.stubGlobal(
        'fetch',
        (async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'unauthorized',
                message: 'Sign in required.',
                details: { devPreviewAvailable: true },
              },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
      );
      let nestedCaught: unknown = null;
      try {
        await fetchStaffMe();
      } catch (e) {
        nestedCaught = e;
      }
      expect(nestedCaught).toBeInstanceOf(StaffApiError);
      expect((nestedCaught as StaffApiError).devPreviewAvailable).toBe(true);

      // 5c. Production Worker NEVER exposes devPreviewAvailable and hard-blocks /api/staff/dev-login (404)
      const prodEnvironment = devEnv({
        APP_ENV: 'production',
        SQUARE_ENVIRONMENT: 'production',
        RESERVATION_LEDGER: ledger,
      });
      const prodFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
        worker.fetch(
          new Request(new URL(String(input), 'https://artofmatcha.example').toString(), init),
          prodEnvironment,
        )) as typeof fetch;

      vi.stubGlobal('fetch', prodFetch);
      let prodCaught: unknown = null;
      try {
        await fetchStaffMe();
      } catch (e) {
        prodCaught = e;
      }
      expect(prodCaught).toBeInstanceOf(StaffApiError);
      expect((prodCaught as StaffApiError).devPreviewAvailable).toBe(false);

      let devLoginProdErr: unknown = null;
      try {
        await devPreviewSignIn('owner');
      } catch (e) {
        devLoginProdErr = e;
      }
      expect(devLoginProdErr).toBeInstanceOf(StaffApiError);
      expect((devLoginProdErr as StaffApiError).status).toBe(404);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

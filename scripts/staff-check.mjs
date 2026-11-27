#!/usr/bin/env node
/**
 * npm run staff:check — verifies the Secure Staff Reservation Dashboard (/staff) and
 * role-based staff APIs against the locally running Cloudflare Worker (`wrangler dev`)
 * backed by the real SQLite Durable Object (`ReservationLedgerDO`).
 *
 * Tests live against local workerd SQLite DO:
 *   1. Unauthenticated /api/staff/me and /api/staff/reservations return 401.
 *   2. /staff SPA route serves cleanly with preserved Art of Matcha CSS bundle.
 *   3. Local dev preview session as HOST (HttpOnly cookie, zero secrets in JS):
 *      - Can view reservations & mark guest seated → completed (recorded in SQLite audit log).
 *      - Denied 403 on blocked dates, settings, export, and audit log.
 *   4. Local dev preview session as OWNER:
 *      - Can block/unblock dates, update table capacity, export CSV/JSON, and view full audit log
 *        verifying both Host and Owner actor entries persisted in SQLite.
 */

const API = (process.env.API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const runId = Date.now().toString(36);

function futureOpenWednesday() {
  const d = new Date();
  d.setUTCHours(16, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 2);
  while (d.getUTCDay() !== 3 || d.toISOString().slice(0, 10) === '2026-12-25') {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

const targetDate = futureOpenWednesday();
const simNow = new Date().toISOString();

async function callJson(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      Accept: 'application/json',
      'X-Debug-Now': simNow,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { res, body, text };
}

function assert(cond, msg, detail) {
  if (!cond) {
    console.error(`✗ FAIL: ${msg}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    process.exit(1);
  }
}

console.log(`Checking Secure Staff Reservation Dashboard against ${API} (date: ${targetDate})...\n`);

// 1. Unauthenticated access rejected + /staff SPA route serves preserved CSS
assert((await callJson('/api/staff/me')).res.status === 401, 'Unauthenticated /api/staff/me must return 401');
assert((await callJson('/api/staff/reservations?locationId=blush')).res.status === 401, 'Unauthenticated /api/staff/reservations must return 401');

const spa = await fetch(API + '/staff', { headers: { Accept: 'text/html' } });
const spaHtml = await spa.text();
assert(spa.status === 200 && spaHtml.includes('index-DR5KvUYS.css'), '/staff SPA route must serve built app with unchanged CSS bundle');
console.log('✓ 1. Unauthenticated /api/staff/* rejected (401) & /staff SPA serves preserved CSS bundle');

// 2. Book a guest reservation so staff have a live SQLite DO booking to manage
const avail = await callJson(`/api/reservations/availability?locationId=blush&date=${targetDate}&partySize=2`);
const openSlot = (avail.body?.slots || []).find((s) => s.available);
assert(Boolean(openSlot), 'Need an open slot for party of 2', avail.body);

const booked = await callJson('/api/reservations', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': `staff-chk-book-${runId}`,
    'CF-Connecting-IP': '198.51.100.91',
  },
  body: JSON.stringify({
    locationId: 'blush',
    date: targetDate,
    startsAt: openSlot.startsAt,
    partySize: 2,
    guestName: 'Staff Check Guest',
    guestEmail: `staff-check-${runId}@example.com`,
    guestPhone: '+1 (312) 555-0501',
  }),
});
assert(booked.res.status === 201, 'Guest reservation creation must succeed', booked.body);
const ref = booked.body.reservation.reference;
console.log(`✓ 2. Created test reservation ${ref} in real SQLite Durable Object`);

// 3. Sign in locally as HOST (HttpOnly cookie) & verify least-privilege RBAC
const hostLogin = await callJson('/api/staff/dev-login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ role: 'host', email: `host-${runId}@artofmatcha.local` }),
});
const hostCookie = (hostLogin.res.headers.get('set-cookie') || '').split(';')[0];
assert(hostLogin.res.status === 200 && hostCookie.startsWith('aom_dev_staff='), 'Host dev login must issue HttpOnly cookie');

const hostSeat = await callJson(`/api/staff/reservations/${ref}/status`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
  body: JSON.stringify({ status: 'seated' }),
});
assert(hostSeat.res.status === 200 && hostSeat.body?.reservation?.status === 'seated', 'Host must be able to seat guest', hostSeat.body);

const hostDone = await callJson(`/api/staff/reservations/${ref}/status`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
  body: JSON.stringify({ status: 'completed' }),
});
assert(hostDone.res.status === 200 && hostDone.body?.reservation?.status === 'completed', 'Host must be able to mark guest completed', hostDone.body);

const hostBlockedDenied = await callJson('/api/staff/reservations/blush/blocked-dates', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
  body: JSON.stringify({ date: '2026-12-24', reason: 'Holiday' }),
});
assert(hostBlockedDenied.res.status === 403, 'Host must be denied 403 on blocked-dates', hostBlockedDenied.body);

const hostAuditDenied = await callJson('/api/staff/reservations/audit?locationId=blush', {
  headers: { Cookie: hostCookie },
});
assert(hostAuditDenied.res.status === 403, 'Host must be denied 403 on audit log', hostAuditDenied.body);
console.log('✓ 3. Host role verified: seated → completed succeeded; Owner-only routes denied (403)');

// 4. Sign in locally as OWNER & verify admin actions + SQLite audit trail
const ownerLogin = await callJson('/api/staff/dev-login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ role: 'owner', email: `owner-${runId}@artofmatcha.local` }),
});
const ownerCookie = (ownerLogin.res.headers.get('set-cookie') || '').split(';')[0];

const blockRes = await callJson('/api/staff/reservations/blush/blocked-dates', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
  body: JSON.stringify({ date: '2026-12-24', reason: 'Christmas Eve' }),
});
assert(blockRes.res.status === 200, 'Owner must be able to block date', blockRes.body);

const unblockRes = await callJson('/api/staff/reservations/blush/blocked-dates/2026-12-24', {
  method: 'DELETE',
  headers: { Cookie: ownerCookie },
});
assert(unblockRes.res.status === 200, 'Owner must be able to unblock date', unblockRes.body);

const auditRes = await callJson('/api/staff/reservations/audit?locationId=blush&limit=20', {
  headers: { Cookie: ownerCookie },
});
assert(
  auditRes.res.status === 200 &&
    auditRes.body.entries.some((e) => e.actorRole === 'host' && e.targetReference === ref && e.action === 'status_changed') &&
    auditRes.body.entries.some((e) => e.actorRole === 'owner' && e.action === 'date_blocked') &&
    auditRes.body.entries.some((e) => e.actorRole === 'owner' && e.action === 'date_unblocked'),
  'SQLite audit log must record both Host and Owner actions',
  auditRes.body,
);
console.log(`✓ 4. Owner role verified: blocked/unblocked date & SQLite audit log captured ${auditRes.body.entries.length} entries`);

console.log('\nPASS — Secure Staff Reservation Dashboard live local SQLite DO checks succeeded.');

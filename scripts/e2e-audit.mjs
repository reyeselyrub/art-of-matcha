#!/usr/bin/env node
/**
 * npm run audit:e2e — Phase 7 Complete Customer Journey End-to-End Audit.
 *
 * Runs ALL FOUR customer journeys against a single live Cloudflare Worker (`wrangler dev`)
 * connected to live Square Sandbox, real Cloudflare KV, real SQLite Durable Objects, and
 * built static site assets (`dist/`):
 *
 *   Journey A: Menu → Quote → Pickup Selection → Square Checkout → Payment Verification → Order Tracking & Ready Email
 *   Journey B: Join the Club → Consent → Live Square Customer Group → Welcome Email → Unsubscribe
 *   Journey C: Reservation → Live Availability → Concurrent Race → Booking → Modification → Cancellation + Staff CSV Export
 *   Journey D: Locations → Honest Unapproved Directions State & SPA Route/Asset Verification
 *
 * Never prints secrets or raw customer emails. Never emails real customers.
 */
import fs from 'node:fs';

const API = (process.env.API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');

function readDevVars() {
  if (!fs.existsSync('.dev.vars')) return null;
  const out = {};
  for (const line of fs.readFileSync('.dev.vars', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const vars = readDevVars();
if (!vars) {
  console.error('✗ No .dev.vars file found.');
  process.exit(1);
}
const diagToken = process.env.DIAGNOSTICS_TOKEN || vars.DIAGNOSTICS_TOKEN;
const staffToken = process.env.STAFF_API_TOKEN || vars.STAFF_API_TOKEN || diagToken;

const runId = Date.now().toString(36);

function futureOpenNoonUtc() {
  const d = new Date();
  d.setUTCHours(18, 0, 0, 0);
  if (d.getTime() <= Date.now() + 30 * 60_000) d.setUTCDate(d.getUTCDate() + 1);
  if (d.toISOString().slice(0, 10) === '2026-12-25') d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

function futureOpenWednesday() {
  const d = new Date();
  d.setUTCHours(16, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 2);
  while (d.getUTCDay() !== 3 || d.toISOString().slice(0, 10) === '2026-12-25') {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

const simNow = futureOpenNoonUtc();
const resDate = futureOpenWednesday();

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

console.log(`Running Phase 7 Complete Customer Journey E2E Audit at ${API} (runId: ${runId})...\n`);

// 0. Health & Storage Readiness
const health = await callJson('/api/health');
assert(
  health.res.status === 200 &&
    health.body?.checks?.config === 'ok' &&
    health.body?.checks?.square === 'configured' &&
    health.body?.checks?.kv === 'configured' &&
    health.body?.checks?.reservationsLedger === 'configured',
  'Health check must confirm config, square, kv, and reservationsLedger',
  health.body,
);
console.log('✓ 0. Health check: config=ok, square=configured, kv=configured, reservationsLedger=configured');

// === JOURNEY A: Menu → Quote → Pickup → Square Checkout → Payment → Order Tracking & Emails ===
const menu = await callJson('/api/menu');
assert(menu.res.status === 200 && menu.body?.products?.length === 11, 'Menu must return 11 Square-mapped products', { count: menu.body?.products?.length });

const quote = await callJson('/api/cart/quote', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    lines: [
      { pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } },
    ],
  }),
});
assert(quote.res.status === 200 && quote.body?.subtotal > 0, 'Cart quote must compute authoritative Square pricing', quote.body);

const pickup = await callJson('/api/pickup/config?locationId=greenhouse');
assert(pickup.res.status === 200 && pickup.body?.asap?.available === true, 'Pickup availability must load for greenhouse', pickup.body);

const checkout = await callJson('/api/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `p7-e2e-chk-${runId}` },
  body: JSON.stringify({
    lines: [
      { pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } },
    ],
    customer: { name: 'Audit Guest', email: `audit-order-${runId}@example.com`, phone: '+1 (312) 555-0191' },
    pickup: { mode: 'asap', locationId: 'greenhouse' },
  }),
});
assert(checkout.res.status === 201 && Boolean(checkout.body?.squareOrderId) && Boolean(checkout.body?.checkoutUrl), 'Square Sandbox Checkout Payment Link must be created', checkout.body);

const paid = await callJson(`/api/dev/checkout/${checkout.body.orderNo}/pay`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${diagToken}` },
  body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
});
assert(paid.res.status === 200 && paid.body?.confirmation?.paymentVerified === true, 'Sandbox payment must verify & transition order to preparing', paid.body);
assert(paid.body?.confirmation?.pickup?.siteLocationId === 'greenhouse', 'Confirmation must preserve selected pickup location (greenhouse)');

const ready = await callJson(`/api/dev/checkout/${checkout.body.orderNo}/fulfillment`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${diagToken}` },
  body: JSON.stringify({ state: 'PREPARED' }),
});
assert(ready.res.status === 200 && ready.body?.confirmation?.status === 'ready_for_pickup', 'Staff PREPARED transition must update live status to ready_for_pickup', ready.body);

const notif = await callJson(`/api/dev/notifications/${checkout.body.orderNo}`, {
  headers: { Authorization: `Bearer ${diagToken}` },
});
assert(Boolean(notif.body?.outbox?.order_confirmed) && Boolean(notif.body?.outbox?.order_ready), 'Both confirmation and ready-for-pickup emails must be captured in Sandbox outbox');
console.log(`✓ Journey A PASS: Menu(11) → Quote → Checkout(${checkout.body.orderNo} / ${checkout.body.squareOrderId}) → Paid → Ready → 2 Sandbox Emails`);

// === JOURNEY B: Join the Club → Consent → Live Square Group → Welcome Email → Unsubscribe ===
const clubEmail = `audit-club-${runId}@example.com`;
const clubSub = await callJson('/api/club/subscribe', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.71' },
  body: JSON.stringify({ email: clubEmail, firstName: 'Audit', consent: true, source: 'club' }),
});
assert(clubSub.res.status === 201 && clubSub.body?.status === 'subscribed', 'Club signup must succeed', clubSub.body);

const clubOutbox = await callJson(`/api/dev/club/outbox?email=${encodeURIComponent(clubEmail)}`, {
  headers: { Authorization: `Bearer ${diagToken}` },
});
assert(
  Boolean(clubOutbox.body?.subscriber?.squareCustomerId) &&
    Boolean(clubOutbox.body?.subscriber?.squareGroupId) &&
    Boolean(clubOutbox.body?.welcomeOutbox?.unsubscribeUrl),
  'Subscriber must sync to live Square Sandbox Customer & Group with welcome email',
  clubOutbox.body?.subscriber,
);

const unsubPath = new URL(clubOutbox.body.welcomeOutbox.unsubscribeUrl);
const clubUnsub = await callJson(unsubPath.pathname + unsubPath.search);
assert(clubUnsub.res.status === 200 && clubUnsub.body?.status === 'unsubscribed', 'One-click unsubscribe must suppress subscriber immediately', clubUnsub.body);
console.log(`✓ Journey B PASS: Join the Club → Square Customer(${clubOutbox.body.subscriber.squareCustomerId}) → Welcome Email → Unsubscribed`);

// === JOURNEY C: Reservation → Availability → Concurrent Race → Modify → Cancel + CSV Export ===
const avail = await callJson(`/api/reservations/availability?locationId=blush&date=${resDate}&partySize=5`);
const openSlots = (avail.body?.slots || []).filter((s) => s.available);
assert(openSlots.length >= 2, 'Need open 5-top slots on target Wednesday', avail.body);

const race = await Promise.all(
  [1, 2].map((i) =>
    callJson('/api/reservations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `p7-e2e-res-${runId}-${i}`,
        'CF-Connecting-IP': `198.51.100.${80 + i}`,
      },
      body: JSON.stringify({
        locationId: 'blush',
        date: resDate,
        startsAt: openSlots[0].startsAt,
        partySize: 5,
        guestName: `E2E Guest ${i}`,
        guestEmail: `audit-res-${runId}-${i}@example.com`,
        guestPhone: `+1 (312) 555-040${i}`,
      }),
    }),
  ),
);
const won = race.find((r) => r.res.status === 201);
const lost = race.find((r) => r.res.status === 409);
assert(Boolean(won) && Boolean(lost), 'Concurrent race must produce exactly 1 winner (201) and 1 rejection (409)', race.map((r) => r.res.status));

const resRef = won.body.reservation.reference;
const resTok = won.body.accessToken;
const mod = await callJson(`/api/reservations/${resRef}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', 'X-Reservation-Token': resTok, 'CF-Connecting-IP': '198.51.100.85' },
  body: JSON.stringify({ startsAt: openSlots[1].startsAt, specialRequests: 'Near window' }),
});
assert(mod.res.status === 200 && mod.body?.reservation?.startsAt === openSlots[1].startsAt, 'Guest modification must succeed', mod.body);

const cancel = await callJson(`/api/reservations/${resRef}/cancel`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Reservation-Token': resTok, 'CF-Connecting-IP': '198.51.100.86' },
  body: JSON.stringify({ reason: 'E2E cleanup' }),
});
assert(cancel.res.status === 200 && cancel.body?.reservation?.status === 'cancelled', 'Guest cancellation must succeed', cancel.body);

const csvExport = await fetch(`${API}/api/staff/reservations/export?locationId=blush&format=csv`, {
  headers: { Authorization: `Bearer ${staffToken}` },
});
const csvText = await csvExport.text();
assert(csvExport.status === 200 && csvText.includes(resRef), 'Authenticated CSV backup export must include reservation');
console.log(`✓ Journey C PASS: Reservations → Race(1 won: ${resRef}, 1 409) → Modified → Cancelled → CSV Backup Export`);

// === JOURNEY D: Locations, Directions Honesty & Built SPA Routes ===
const locs = await callJson('/api/locations');
assert(locs.res.status === 200 && locs.body?.locations?.length === 2, 'GET /api/locations must return configured locations', locs.body);
for (const l of locs.body.locations) {
  assert(
    l.addressApproved === false ? l.directionsUrl === null : l.directionsUrl?.startsWith('https://www.google.com/maps/dir/?api=1&destination='),
    'Directions URL must either be null (pending approval) or an official Google Maps Directions URL',
    l,
  );
}

for (const spaPath of ['/', '/menu', '/locations', '/checkout', `/reservation/${resRef}`]) {
  const spaRes = await fetch(API + spaPath, { headers: { Accept: 'text/html' } });
  const html = await spaRes.text();
  assert(spaRes.status === 200 && html.includes('Art of Matcha') && html.includes('index-DR5KvUYS.css'), `SPA route ${spaPath} must serve built app with preserved CSS bundle`);
}
console.log('✓ Journey D PASS: GET /api/locations (honest directions contract) + all 5 SPA routes serving preserved CSS bundle');

console.log('\nALL 4 CUSTOMER JOURNEYS PASSED IN LIVE SANDBOX RUNTIME.');

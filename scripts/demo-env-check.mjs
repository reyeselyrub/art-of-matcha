#!/usr/bin/env node
/**
 * Live Public Portfolio Demo Worker Verification (`wrangler dev --env demo`).
 *
 * Proves that the exact deployable Cloudflare `env.demo` Worker (`art-of-matcha-demo`):
 *   - Runs with PUBLIC_DEMO_MODE=true and APP_ENV=production
 *   - Serves synchronized menu, cart quote, locations, pickup slots & stateless reservation availability
 *   - Blocks all real commerce/payment/reservation mutation endpoints with 403
 *   - Hides all /api/dev/* and /api/staff/dev-login routes with 404
 *   - Protects live /api/staff/* endpoints with 401/403 while signalling demoShowcaseAvailable
 *   - Serves built SPA routes with the compiled stylesheet bundle
 */

const API = (process.env.API_URL || 'http://127.0.0.1:8798').replace(/\/$/, '');

function assert(cond, msg, detail) {
  if (!cond) {
    console.error(`✗ FAIL: ${msg}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    process.exit(1);
  }
}

async function callJson(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { Accept: 'application/json', ...(init.headers || {}) },
  });
  return { res, body: await res.json().catch(() => null) };
}

console.log(`Verifying Public Portfolio Demo Worker (--env demo) at ${API}...\n`);

// 1. Health check
const health = await callJson('/api/health');
assert(
  health.res.status === 200 &&
    health.body?.publicDemoMode === true &&
    health.body?.environment === 'demo' &&
    health.body?.checks?.square === 'demo_isolated',
  'Health must report isolated public demo mode',
  health.body,
);
console.log('✓ 1. GET /api/health → publicDemoMode=true, environment=demo, zero external bindings active');

// 2. Synchronized menu & server-side quote
const menu = await callJson('/api/menu');
assert(
  menu.res.status === 200 &&
    menu.body?.products?.length === 11 &&
    menu.body.products.find((p) => p.id === 'strawberry-cloud')?.price === 700 &&
    menu.body.products.find((p) => p.id === 'blueberry-dream')?.price === 775,
  'Demo menu must return all 11 synchronized prices',
  menu.body,
);
const quote = await callJson('/api/cart/quote', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ lines: [{ pid: 'strawberry-cloud', qty: 1 }, { pid: 'pink-croissant', qty: 1 }] }),
});
assert(quote.res.status === 200 && quote.body?.subtotal === 1300 && quote.body?.demoMode === true, 'Demo cart quote mismatch', quote.body);
console.log('✓ 2. GET /api/menu (11 synced products) & POST /api/cart/quote ($13.00) passed');

// 3. Locations, pickup slots & stateless reservation availability
const locs = await callJson('/api/locations');
assert(locs.res.status === 200 && locs.body?.allAddressesApproved === false && locs.body.locations.every((l) => l.directionsUrl === null), 'Demo locations must keep directions disabled', locs.body);

const pickup = await callJson('/api/pickup/config?locationId=blush&itemCount=2');
assert(pickup.res.status === 200 && pickup.body?.demoMode === true, 'Demo pickup config must succeed', pickup.body);

const resLocs = await callJson('/api/reservations/locations');
const blushLoc = resLocs.body?.locations?.find((l) => l.locationId === 'blush');
assert(resLocs.res.status === 200 && blushLoc, 'Demo reservation locations must include blush', resLocs.body);

const cafeTz = blushLoc.timezone || 'America/Chicago';
const maxAdvanceDays = Number(blushLoc.maxAdvanceDays) || 30;
const todayInTz = new Intl.DateTimeFormat('en-CA', {
  timeZone: cafeTz,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const [baseY, baseM, baseD] = todayInTz.split('-').map(Number);

let avail = null;
let checkedDate = null;
const maxProbeDays = Math.min(14, maxAdvanceDays);
for (let offset = 1; offset <= maxProbeDays; offset++) {
  const dt = new Date(Date.UTC(baseY, baseM - 1, baseD + offset));
  const candidate = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  const probe = await callJson(`/api/reservations/availability?locationId=blush&date=${candidate}&partySize=2`);
  assert(probe.res.status === 200 && probe.body?.demoMode === true, `Demo reservation availability failed for ${candidate}`, probe.body);
  if (!probe.body.closed && Array.isArray(probe.body.slots) && probe.body.slots.length > 0) {
    avail = probe;
    checkedDate = candidate;
    break;
  }
}
assert(avail && checkedDate, `No open demo reservation date with slots found within ${maxProbeDays} days of ${todayInTz} (${cafeTz})`);
console.log(`✓ 3. Locations (directions disabled), Pickup config, and Stateless Reservation availability (${avail.body.slots.length} slots on ${checkedDate}) passed`);

// 4. Hard-blocked mutating commerce / reservation / webhook endpoints (403)
for (const [method, path] of [
  ['POST', '/api/checkout'],
  ['POST', '/api/orders'],
  ['POST', '/api/webhooks/square'],
  ['POST', '/api/reservations'],
  ['PATCH', '/api/reservations/RES-1'],
  ['POST', '/api/reservations/RES-1/cancel'],
]) {
  const r = await callJson(path, { method, headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert(r.res.status === 403 && r.body?.error?.code === 'demo_mode_read_only', `${method} ${path} must return 403 demo_mode_read_only`, r.body);
}
console.log('✓ 4. All 6 mutating commerce/payment/reservation endpoints blocked with HTTP 403 demo_mode_read_only');

// 5. Hidden dev routes (404) & protected staff routes (401/403)
for (const [method, path] of [
  ['GET', '/api/dev/square'],
  ['GET', '/api/dev/catalog/preview'],
  ['GET', '/api/dev/catalog/prices/preview'],
  ['POST', '/api/staff/dev-login'],
]) {
  const r = await callJson(path, { method });
  assert(r.res.status === 404, `${method} ${path} must return 404 in demo env`, r.body);
}
const staffMe = await callJson('/api/staff/me');
assert(staffMe.res.status === 401 && staffMe.body?.error?.demoShowcaseAvailable === true, '/api/staff/me must return 401 demo_mode_protected', staffMe.body);
const staffList = await callJson('/api/staff/reservations?locationId=blush');
assert(staffList.res.status === 403, '/api/staff/reservations must return 403', staffList.body);
console.log('✓ 5. All /api/dev/* & /api/staff/dev-login hidden (404); live /api/staff/* protected (401/403)');

// 6. Built SPA routes & compiled CSS bundle
for (const route of ['/', '/menu', '/locations', '/checkout', '/staff']) {
  const res = await fetch(API + route, { headers: { Accept: 'text/html' } });
  const html = await res.text();
  assert(res.status === 200 && /\/assets\/index-[A-Za-z0-9_-]+\.css/.test(html), `SPA route ${route} must serve built stylesheet bundle`);
}
console.log('✓ 6. All 5 SPA routes serve built demo bundle with compiled stylesheet');
console.log('\nPUBLIC PORTFOLIO DEMO WORKER (--env demo) VERIFIED READY.');

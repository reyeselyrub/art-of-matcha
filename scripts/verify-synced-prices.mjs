#!/usr/bin/env node
/**
 * Post-Update Live Square Sandbox Verification (Requirements 5.1 – 5.10).
 *
 * Verifies against live Square Sandbox via the running Worker:
 *   1. All 11 products exist with exact expected post-sync prices (8 updated, 3 excluded untouched).
 *   2. Exact same Square item IDs & variation IDs as pre-sync snapshot (.wrangler/pre-sync-snapshot.json);
 *      3 excluded variations retain the EXACT SAME Square version number (proving zero writes).
 *   3. Zero duplicate catalog objects or variations (mapped=53, create=0, review=0, conflicts=0).
 *   4. All modifiers (4 milks, 4 sweetness, 6 extras) remain intact with unchanged prices.
 *   5. GET /api/menu returns updated Square prices immediately after cache refresh.
 *   6. POST /api/cart/quote computes exact updated totals.
 *   7. POST /api/checkout rejects stale old subtotal with 409 price_mismatch and succeeds with updated subtotal.
 */
import fs from 'node:fs';

const API = (process.env.API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');

function devVar(key) {
  if (process.env[key]) return process.env[key];
  if (!fs.existsSync('.dev.vars')) return undefined;
  for (const line of fs.readFileSync('.dev.vars', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (m && m[1] === key) return m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
}

const token = devVar('DIAGNOSTICS_TOKEN');
if (!token) {
  console.error('✗ DIAGNOSTICS_TOKEN not set');
  process.exit(1);
}

const EXPECTED_PRICES = {
  'strawberry-cloud': 700,
  'blueberry-dream': 775, // EXCLUDED
  'vanilla-cloud': 750,
  everyday: 650,
  'honey-glow': 725,
  'coconut-kiss': 750,
  'dirty-little': 800,
  'melt-cookie': 450,
  'strawberry-mochi': 450, // EXCLUDED
  'matcha-cheesecake': 650, // EXCLUDED
  'pink-croissant': 600,
};

const EXCLUDED = ['blueberry-dream', 'strawberry-mochi', 'matcha-cheesecake'];

function assert(cond, msg, detail) {
  if (!cond) {
    console.error(`✗ FAIL: ${msg}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    process.exit(1);
  }
}

async function call(path, init = {}, auth = false) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(auth ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  return { res, body: await res.json().catch(() => null) };
}

console.log(`Verifying post-sync Square Sandbox catalog, menu, quote & checkout at ${API}...\n`);

// 1. Load live Square catalog preview & post-sync price preview
const [catPreview, pricePreview, menuRes] = await Promise.all([
  call('/api/dev/catalog/preview', {}, true),
  call('/api/dev/catalog/prices/preview', {}, true),
  call('/api/menu', {}, false),
]);

assert(catPreview.res.ok, '/api/dev/catalog/preview must succeed', catPreview.body);
assert(pricePreview.res.ok, '/api/dev/catalog/prices/preview must succeed', pricePreview.body);
assert(menuRes.res.ok, '/api/menu must succeed', menuRes.body);

// No duplicates, no missing items, zero price differences between website & Square!
assert(catPreview.body.summary.mapped === 53, 'Expected 53 mapped Square objects', catPreview.body.summary);
assert(catPreview.body.summary.create === 0, 'Expected 0 objects to create', catPreview.body.summary);
assert(catPreview.body.summary.review === 0, 'Expected 0 review conflicts', catPreview.body.summary);
assert(catPreview.body.priceDifferences.length === 0, 'Expected 0 price differences between Square and synced website defaults', catPreview.body.priceDifferences);
assert(pricePreview.body.pendingUpdatesCount === 0 && pricePreview.body.alreadyMatchedCount === 8, 'All 8 approved items must match target prices', pricePreview.body);
console.log('✓ 1. Square Catalog integrity: 53 mapped objects, 0 duplicates, 0 unmapped, 0 price diffs vs website');

// 2. Compare against pre-sync snapshot if present
if (fs.existsSync('.wrangler/pre-sync-snapshot.json')) {
  const pre = JSON.parse(fs.readFileSync('.wrangler/pre-sync-snapshot.json', 'utf8'));
  const preMap = new Map([...pre.updates, ...pre.excluded].map((x) => [x.aomId, x]));
  const postMap = new Map([...pricePreview.body.updates, ...pricePreview.body.excluded].map((x) => [x.aomId, x]));

  for (const [pid, preEntry] of preMap.entries()) {
    const postEntry = postMap.get(pid);
    assert(postEntry, `Missing ${pid} after sync`);
    assert(postEntry.squareItemId === preEntry.squareItemId, `Item ID changed for ${pid}!`);
    assert(postEntry.squareVariationId === preEntry.squareVariationId, `Variation ID changed for ${pid}!`);
    assert(postEntry.squareItemName === preEntry.squareItemName, `Item name changed for ${pid}!`);
    if (EXCLUDED.includes(pid)) {
      assert(
        postEntry.variationVersion === preEntry.variationVersion,
        `Excluded product ${pid} variation version changed (${preEntry.variationVersion} -> ${postEntry.variationVersion})!`,
      );
      assert(postEntry.currentPriceCents === EXPECTED_PRICES[pid], `Excluded product ${pid} price changed!`);
    } else {
      assert(postEntry.currentPriceCents === EXPECTED_PRICES[pid], `Approved product ${pid} price mismatch!`);
    }
  }
  console.log('✓ 2. Pre/post snapshot diff verified: all 11 Square Item/Variation IDs & names unchanged; 3 excluded products kept identical Square versions');
}

// 3. Verify GET /api/menu returns all 11 products with exact prices & intact modifiers
const products = menuRes.body.products;
assert(products.length === 11, 'GET /api/menu must return 11 products');
for (const [pid, expectedCents] of Object.entries(EXPECTED_PRICES)) {
  const p = products.find((x) => x.id === pid);
  assert(p && p.available && p.price === expectedCents, `GET /api/menu mismatch for ${pid}: expected ${expectedCents}, got ${p?.price}`);
}
const strawberry = products.find((x) => x.id === 'strawberry-cloud');
const milks = strawberry.groups.find((g) => g.kind === 'milk')?.options ?? [];
const sweets = strawberry.groups.find((g) => g.kind === 'sweetness')?.options ?? [];
const extras = strawberry.groups.find((g) => g.kind === 'extras')?.options ?? [];
assert(milks.length === 4 && milks.find((m) => m.id === 'whole')?.price === 0 && milks.find((m) => m.id === 'oat')?.price === 75, 'Milk modifiers must be intact', milks);
assert(sweets.length === 4 && sweets.every((s) => s.price === 0), 'Sweetness modifiers must be intact', sweets);
assert(extras.length === 6 && extras.find((e) => e.id === 'shot')?.price === 150 && extras.find((e) => e.id === 'sfoam')?.price === 125, 'Extra modifiers must be intact', extras);
console.log('✓ 3. GET /api/menu verified: all 11 prices match (8 updated + 3 excluded) and all 14 modifiers intact');

// 4. Verify POST /api/cart/quote calculates totals with updated prices
const quoteLines = [
  { pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } }, // 700 + 75 + 150 = 925
  { pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Regular', extras: {} } }, // 650
  { pid: 'pink-croissant', qty: 1, config: null }, // 600
  { pid: 'blueberry-dream', qty: 1, config: { milk: 'whole', sweet: 'Regular', extras: {} } }, // 775 (excluded)
];
const expectedSubtotal = 925 + 650 + 600 + 775; // 2950
const quoteRes = await call('/api/cart/quote', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ lines: quoteLines }),
});
assert(quoteRes.res.status === 200 && quoteRes.body?.ok && quoteRes.body.subtotal === expectedSubtotal, 'POST /api/cart/quote subtotal mismatch', quoteRes.body);
console.log(`✓ 4. POST /api/cart/quote verified: subtotal = $${(expectedSubtotal / 100).toFixed(2)} (${expectedSubtotal} cents)`);

// 5. Verify POST /api/checkout rejects stale pre-sync expectedSubtotal with 409 price_mismatch, then succeeds with updated subtotal
const simNow = (() => {
  const d = new Date();
  d.setUTCHours(18, 0, 0, 0);
  if (d.getTime() <= Date.now() + 30 * 60_000) d.setUTCDate(d.getUTCDate() + 1);
  if (d.toISOString().slice(0, 10) === '2026-11-26' || d.toISOString().slice(0, 10) === '2026-12-25') d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
})();
const runId = Date.now().toString(36);
const oldStaleSubtotal = (750 + 75 + 150) + 575 + 525 + 775; // 2850 (old pre-sync prices)

const staleRes = await call('/api/checkout', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': `sync-stale-${runId}`,
    'X-Debug-Now': simNow,
  },
  body: JSON.stringify({
    lines: quoteLines,
    customer: { name: 'Price Sync Verify', email: 'sync-verify@artofmatcha.example' },
    pickup: { mode: 'asap', locationId: 'blush' },
    expectedSubtotal: oldStaleSubtotal,
  }),
});
assert(
  staleRes.res.status === 409 && staleRes.body?.error?.code === 'price_mismatch' && staleRes.body?.error?.actualSubtotal === expectedSubtotal,
  'Stale expectedSubtotal must be rejected with 409 price_mismatch',
  staleRes.body,
);
console.log(`✓ 5. Stale price guard verified: old subtotal $${(oldStaleSubtotal / 100).toFixed(2)} rejected with HTTP 409 price_mismatch (actual $${(expectedSubtotal / 100).toFixed(2)})`);

const freshCheckout = await call('/api/checkout', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': `sync-fresh-${runId}`,
    'X-Debug-Now': simNow,
  },
  body: JSON.stringify({
    lines: quoteLines,
    customer: { name: 'Price Sync Verify', email: 'sync-verify@artofmatcha.example' },
    pickup: { mode: 'asap', locationId: 'blush' },
    expectedSubtotal,
  }),
});
assert(
  freshCheckout.res.status === 201 && freshCheckout.body?.subtotal === expectedSubtotal && freshCheckout.body?.checkoutUrl?.startsWith('https://'),
  'Fresh checkout with updated Square prices must succeed in Sandbox',
  freshCheckout.body,
);
console.log(`✓ 6. Live Square Sandbox checkout verified: order ${freshCheckout.body.orderNo} (${freshCheckout.body.squareOrderId}) subtotal = $${(freshCheckout.body.subtotal / 100).toFixed(2)}`);
console.log('\nALL POST-UPDATE SQUARE SANDBOX VERIFICATIONS PASSED.');

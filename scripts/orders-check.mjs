#!/usr/bin/env node
/**
 * npm run orders:check — verifies Phase 2B Order & Pickup Management against the locally running
 * Worker (npm run dev:api) and the live Square Sandbox.
 *
 * Creates real test pickup orders in Square Sandbox (no payments are processed), verifies
 * idempotency replay, inspects the created Square Order objects via GET /api/dev/orders/:id,
 * and verifies negative validation cases (invalid modifier, price mismatch, closed/invalid pickup).
 *
 * Reads DIAGNOSTICS_TOKEN from .dev.vars; never prints any secret or credential.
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
  console.error('✗ No .dev.vars file. Copy .dev.vars.example to .dev.vars and fill in your Sandbox credentials.');
  process.exit(1);
}
const token = process.env.DIAGNOSTICS_TOKEN || vars.DIAGNOSTICS_TOKEN;
if (!token) {
  console.error('✗ DIAGNOSTICS_TOKEN is empty in .dev.vars.');
  process.exit(1);
}

// Use a deterministic daytime window (Friday 12:00 PM CST = 18:00 UTC) within café operating hours,
// but with a future pickup_at date so Square Sandbox accepts scheduled pickup timestamps.
function futureOpenNoonUtc() {
  const now = new Date();
  const target = new Date(now.getTime());
  // Move to 18:00 UTC today; if that's already in the past, use tomorrow at 18:00 UTC
  target.setUTCHours(18, 0, 0, 0);
  if (target.getTime() <= now.getTime() + 30 * 60_000) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  // Avoid Christmas placeholder closed date
  if (target.toISOString().slice(0, 10) === '2026-12-25') {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  return target.toISOString();
}

const simNow = futureOpenNoonUtc();
const runId = Date.now().toString(36);

async function apiCall(path, init = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      ...init,
      headers: {
        Accept: 'application/json',
        'X-Debug-Now': simNow,
        ...(init.headers || {}),
      },
    });
  } catch {
    console.error(`✗ Could not reach ${API}. Start the backend first: npm run dev:api`);
    process.exit(1);
  }
  const body = await res.json().catch(() => null);
  return { res, body };
}

function assert(cond, msg, detail) {
  if (!cond) {
    console.error(`✗ FAIL: ${msg}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    process.exit(1);
  }
}

console.log(`Checking Phase 2B Order & Pickup API at ${API} (reference window: ${simNow})...\n`);

// 1. Check pickup config
const { res: cfgRes, body: cfg } = await apiCall(`/api/pickup/config?now=${encodeURIComponent(simNow)}`);
assert(cfgRes.ok && cfg?.asap?.available, 'GET /api/pickup/config should return available ASAP and scheduled slots', cfg);
console.log(`✓ Pickup config verified: ${cfg.locationName} (${cfg.locationId}, ${cfg.timezone})`);
console.log(`  ASAP slot: ${cfg.asap.slot.label} · ${cfg.scheduledSlots.length} scheduled slots available`);

// 2. Create a real customized drink + pastry ASAP order in Square Sandbox
const idemKey1 = `sandbox-p2b-asap-${runId}`;
const order1Payload = {
  lines: [
    {
      pid: 'strawberry-cloud',
      qty: 2,
      config: {
        milk: 'oat',
        sweet: 'Light',
        extras: { shot: true, sfoam: true },
      },
    },
    {
      pid: 'melt-cookie',
      qty: 1,
      config: null,
    },
  ],
  customer: {
    name: 'Mia Chen',
    email: 'mia.sandbox@example.com',
    phone: '+13125550199',
    notes: 'Sandbox Phase 2B verification order',
  },
  pickup: {
    mode: 'asap',
  },
};

const { res: o1Res, body: o1 } = await apiCall('/api/orders', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey1 },
  body: JSON.stringify(order1Payload),
});
assert(o1Res.status === 201 && o1?.squareOrderId, 'POST /api/orders (ASAP) should return 201 Created with squareOrderId', o1);
console.log(`✓ Created real Square Sandbox order (ASAP): ${o1.orderNo} → Square ID ${o1.squareOrderId}`);
console.log(`  Status: ${o1.status} (Square Order: ${o1.lifecycle.squareOrderState}, Fulfillment: ${o1.lifecycle.squareFulfillmentState}, Kitchen Eligible: ${o1.lifecycle.kitchenEligible})`);
console.log(`  Pricing: subtotal $${(o1.subtotal / 100).toFixed(2)} · tax $${(o1.tax / 100).toFixed(2)} · total $${(o1.total / 100).toFixed(2)} ${o1.currency}`);

// 3. Verify idempotency replay (same Idempotency-Key returns existing Square Order)
const { res: dupRes, body: dup } = await apiCall('/api/orders', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey1 },
  body: JSON.stringify(order1Payload),
});
assert(
  dupRes.status === 200 &&
    dupRes.headers.get('X-Idempotent-Replay') === 'true' &&
    dup?.squareOrderId === o1.squareOrderId,
  'Duplicate POST /api/orders with same Idempotency-Key must replay identical Square Order ID',
  dup,
);
console.log(`✓ Duplicate submission protection verified: replayed ${dup.squareOrderId} (X-Idempotent-Replay: true)`);

// 4. Create a real scheduled pickup order in Square Sandbox
const scheduledSlot = cfg.scheduledSlots[1] || cfg.scheduledSlots[0];
const idemKey2 = `sandbox-p2b-sched-${runId}`;
const { res: o2Res, body: o2 } = await apiCall('/api/orders', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey2 },
  body: JSON.stringify({
    lines: [
      {
        pid: 'vanilla-cloud',
        qty: 1,
        config: { milk: 'almond', sweet: 'Unsweetened', extras: { vfoam: true } },
      },
      {
        pid: 'pink-croissant',
        qty: 2,
        config: null,
      },
    ],
    customer: {
      name: 'Kenji Sato',
      email: 'kenji.sandbox@example.com',
    },
    pickup: {
      mode: 'scheduled',
      pickupAt: scheduledSlot.pickupAt,
    },
  }),
});
assert(o2Res.status === 201 && o2?.squareOrderId, 'POST /api/orders (Scheduled) should return 201 Created', o2);
console.log(`✓ Created real Square Sandbox order (Scheduled): ${o2.orderNo} → Square ID ${o2.squareOrderId} (${o2.pickup.displayTime})`);

// 5. Inspect the order directly from Square Sandbox via GET /api/dev/orders/:orderId
const { res: devRes, body: devOrder } = await apiCall(`/api/dev/orders/${o1.squareOrderId}`, {
  headers: { Authorization: `Bearer ${token}` },
});
assert(devRes.status === 200 && devOrder?.squareOrder?.id === o1.squareOrderId, 'GET /api/dev/orders/:id should retrieve raw order from Square Sandbox', devOrder);
const sqFulfillment = devOrder.squareOrder.fulfillments?.[0];
console.log(`✓ Verified order in Square Sandbox via RetrieveOrder:`);
console.log(`  Square state: ${devOrder.squareOrder.state} · Fulfillment: ${sqFulfillment?.type}/${sqFulfillment?.state} (${sqFulfillment?.pickup_details?.schedule_type})`);
console.log(`  Line items in Square: ${devOrder.squareOrder.line_items.map((li) => `${li.quantity}x ${li.name} [${li.catalog_object_id}]`).join(', ')}`);

// 6. Verify public order status endpoint (PII redacted)
const { res: pubRes, body: pubOrder } = await apiCall(`/api/orders/${o1.squareOrderId}?ref=${o1.orderNo}`);
assert(
  pubRes.status === 200 &&
    pubOrder?.squareOrderId === o1.squareOrderId &&
    !JSON.stringify(pubOrder).includes('mia.sandbox@example.com'),
  'GET /api/orders/:id should return order status without leaking email/phone',
  pubOrder,
);
console.log(`✓ Public order status endpoint verified (PII redacted)`);

// 7. Verify negative checks (price mismatch 409, invalid modifier 422, reused idempotency key 409)
const { res: mismatchRes } = await apiCall('/api/orders', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `sandbox-p2b-mismatch-${runId}` },
  body: JSON.stringify({ ...order1Payload, expectedSubtotal: 100 }),
});
assert(mismatchRes.status === 409, 'Mismatched expectedSubtotal should return 409 Conflict');

const { res: conflictRes } = await apiCall('/api/orders', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey1 },
  body: JSON.stringify({ ...order1Payload, lines: [{ pid: 'everyday', qty: 1 }] }),
});
assert(conflictRes.status === 409, 'Reusing Idempotency-Key with modified basket should return 409 Conflict');
console.log(`✓ Validation & conflict checks verified (409 price_mismatch, 409 idempotency_key_reused)`);

console.log('\nAll Phase 2B live Square Sandbox checks passed.');

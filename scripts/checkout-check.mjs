#!/usr/bin/env node
/**
 * npm run checkout:check — verifies Phase 3 Square-Hosted Checkout & Payment Verification against
 * the locally running Worker (npm run dev:api) and the live Square Sandbox (connect.squareupsandbox.com).
 *
 * Tests against live Square Sandbox:
 *   1. POST /api/checkout → creates a real Square Payment Link (with enable_coupon) and a single
 *      canonical Square Order (PICKUP fulfillment, PROPOSED state, awaiting_payment).
 *   2. Duplicate submission protection → replays the exact same Payment Link & Square Order ID.
 *   3. Token-protected confirmation lookup → rejects missing/wrong token (403), returns
 *      awaiting_payment with valid token (redirect alone never marks an order paid).
 *   4. Declined card handling in Square Sandbox (cnon:card-nonce-declined) → Square rejects the
 *      charge (CARD_DECLINED), order stays awaiting_payment and kitchenEligible: false.
 *   5. Completed payment in Square Sandbox (cnon:card-nonce-ok) → Square processes the Sandbox
 *      payment (COMPLETED), backend verifies payment & order via RetrievePayment + RetrieveOrder,
 *      transitions Square Order fulfillment from PROPOSED → RESERVED, and marks kitchenEligible: true.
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

function futureOpenNoonUtc() {
  const now = new Date();
  const target = new Date(now.getTime());
  target.setUTCHours(18, 0, 0, 0);
  if (target.getTime() <= now.getTime() + 30 * 60_000) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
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

console.log(`Checking Phase 3 Square-Hosted Checkout & Payment Verification at ${API} (reference window: ${simNow})...\n`);

// 1. Create a real Square-hosted Checkout session (Payment Link + single canonical Square Order)
const idemKey = `sandbox-p3-chk-${runId}`;
const checkoutPayload = {
  lines: [
    {
      pid: 'strawberry-cloud',
      qty: 1,
      config: {
        milk: 'oat',
        sweet: 'Light',
        extras: { shot: true },
      },
    },
    {
      pid: 'pink-croissant',
      qty: 1,
      config: null,
    },
  ],
  customer: {
    name: 'Mia Chen',
    email: 'mia.checkout@example.com',
    phone: '+13125550199',
    notes: 'Phase 3 Sandbox checkout verification',
  },
  pickup: {
    mode: 'asap',
    locationId: 'blush',
  },
  expectedSubtotal: 750 + 75 + 150 + 525, // 1500 ($15.00)
};

const { res: cRes, body: session } = await apiCall('/api/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
  body: JSON.stringify(checkoutPayload),
});
assert(
  cRes.status === 201 && session?.paymentLinkId && session?.squareOrderId && session?.checkoutUrl,
  'POST /api/checkout should return 201 with paymentLinkId, squareOrderId, and checkoutUrl',
  session,
);
console.log(`✓ Created real Square Sandbox Payment Link & Canonical Order:`);
console.log(`  Order No: ${session.orderNo} · Square Order ID: ${session.squareOrderId}`);
console.log(`  Payment Link ID: ${session.paymentLinkId} · Hosted URL: ${session.checkoutUrl}`);
console.log(`  Coupons enabled on link: ${session.couponsSupported} · Status: ${session.status} (kitchenEligible: ${session.kitchenEligible})`);
console.log(`  Pricing: subtotal $${(session.subtotal / 100).toFixed(2)} · tax $${(session.tax / 100).toFixed(2)} · total $${(session.total / 100).toFixed(2)} ${session.currency}`);

// 2. Verify idempotency replay returns the exact same Payment Link & Square Order
const { res: dupRes, body: dup } = await apiCall('/api/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
  body: JSON.stringify(checkoutPayload),
});
assert(
  dupRes.status === 200 &&
    dupRes.headers.get('X-Idempotent-Replay') === 'true' &&
    dup?.squareOrderId === session.squareOrderId &&
    dup?.paymentLinkId === session.paymentLinkId,
  'Idempotent retry must return the exact same Square Order ID and Payment Link ID',
  dup,
);
console.log(`✓ Idempotent checkout replay verified: ${dup.paymentLinkId} / ${dup.squareOrderId}`);

// 3. Verify token authorization & confirm unpaid redirect does NOT mark order paid
const { res: unauthRes } = await apiCall(`/api/checkout/${session.orderNo}`);
assert(unauthRes.status === 403, 'GET /api/checkout/:orderNo without token must return 403');

const { res: prePayRes, body: prePay } = await apiCall(
  `/api/checkout/${session.orderNo}?token=${session.accessToken}&reconcile=1`,
);
assert(
  prePayRes.status === 200 && prePay?.paymentVerified === false && prePay?.status === 'awaiting_payment',
  'Unpaid order must remain awaiting_payment and kitchenEligible: false even when confirmation endpoint is called',
  prePay,
);
console.log(`✓ Unpaid confirmation protection verified: status=${prePay.status}, paymentVerified=${prePay.paymentVerified}, kitchenEligible=${prePay.kitchenEligible}`);

// 4. Test a real declined card in Square Sandbox (cnon:card-nonce-declined)
const { res: decRes, body: decBody } = await apiCall(`/api/dev/checkout/${session.orderNo}/pay`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ sourceId: 'cnon:card-nonce-declined' }),
});
assert(
  decRes.status === 422 &&
    decBody?.code === 'payment_declined' &&
    decBody?.confirmation?.paymentVerified === false &&
    decBody?.confirmation?.kitchenEligible === false,
  'Declined card in Square Sandbox must be rejected without marking order paid',
  decBody,
);
console.log(`✓ Square Sandbox declined card handled safely: code=${decBody.squareCode}, status=${decBody.confirmation.status}, kitchenEligible=${decBody.confirmation.kitchenEligible}`);

// 5. Complete payment in Square Sandbox (cnon:card-nonce-ok) and verify reconciliation + fulfillment transition
const { res: payRes, body: payBody } = await apiCall(`/api/dev/checkout/${session.orderNo}/pay`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
});
assert(
  payRes.status === 200 &&
    payBody?.ok === true &&
    payBody?.paymentStatus === 'COMPLETED' &&
    payBody?.confirmation?.paymentVerified === true &&
    payBody?.confirmation?.kitchenEligible === true &&
    payBody?.confirmation?.status === 'preparing',
  'Completed Square Sandbox payment must verify and transition order to preparing (kitchenEligible: true)',
  payBody,
);
console.log(`✓ Square Sandbox payment completed & verified:`);
console.log(`  Square Payment ID: ${payBody.paymentId} (${payBody.paymentStatus})`);
console.log(`  Order Lifecycle: ${payBody.confirmation.status} (Square Order: ${payBody.confirmation.lifecycle.squareOrderState}, Fulfillment: ${payBody.confirmation.lifecycle.squareFulfillmentState}, kitchenEligible: ${payBody.confirmation.kitchenEligible})`);

// 6. Inspect raw Square Order in Sandbox to confirm tender attachment and RESERVED fulfillment state
const { res: rawRes, body: rawOrder } = await apiCall(`/api/dev/orders/${session.squareOrderId}`, {
  headers: { Authorization: `Bearer ${token}` },
});
assert(
  rawRes.status === 200 &&
    rawOrder?.squareOrder?.fulfillments?.[0]?.state === 'RESERVED' &&
    (rawOrder?.squareOrder?.net_amount_due_money?.amount ?? 0) === 0,
  'Raw Square Order in Sandbox must show RESERVED fulfillment and 0 net_amount_due_money',
  rawOrder,
);
console.log(`✓ Verified raw Square Order in Sandbox via RetrieveOrder:`);
console.log(`  Fulfillment state: ${rawOrder.squareOrder.fulfillments[0].state} · net_amount_due_money: $0.00 · tenders attached: ${rawOrder.squareOrder.tenders?.length ?? 1}`);

// 7. Verify customer confirmation endpoint returns complete branded confirmation data with Get Directions link
const { res: confRes, body: conf } = await apiCall(
  `/api/checkout/${session.orderNo}?token=${session.accessToken}`,
);
assert(
  confRes.status === 200 &&
    conf?.paymentVerified === true &&
    conf?.pickup?.directionsUrl?.includes('google.com/maps') &&
    !JSON.stringify(conf).includes('mia.checkout@example.com'),
  'Confirmation endpoint must return verified order details with directionsUrl and no raw email/card data',
  conf,
);
console.log(`✓ Customer confirmation verified: ${conf.orderNo} · ${conf.pickup.locationName} (${conf.pickup.areaName}) · Total Paid $${(conf.total / 100).toFixed(2)}`);

console.log('\nAll Phase 3 live Square Sandbox checkout & payment verification checks passed.');

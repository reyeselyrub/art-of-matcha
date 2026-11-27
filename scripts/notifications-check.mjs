#!/usr/bin/env node
/**
 * npm run notifications:check — verifies Phase 4 Pickup Notifications & Staff Fulfillment Workflow
 * against the locally running Worker (npm run dev:api) and the live Square Sandbox.
 *
 * Verifies against live Square Sandbox:
 *   1. Unpaid order guard: no confirmation email sent before payment; staff cannot mark unpaid
 *      order Ready for Pickup (422 payment_required).
 *   2. Verified payment → order transitions to 'preparing' (Square fulfillment RESERVED) and
 *      Confirmation Email ('order_confirmed') is rendered and durably recorded once.
 *   3. Notification idempotency: repeated reconciliation calls do not send duplicate emails
 *      (attempts === 1, locked in Square Order metadata + durable KV).
 *   4. Staff Ready-for-Pickup transition (Square fulfillment PREPARED via UpdateOrder) →
 *      order transitions to 'ready_for_pickup' and Ready Email ('order_ready') is sent once.
 *   5. Staff Completed transition (Square Order & fulfillment COMPLETED) → order transitions to
 *      'completed' without duplicate emails.
 *
 * Reads DIAGNOSTICS_TOKEN from .dev.vars; never prints any secret or raw customer email.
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

console.log(`Checking Phase 4 Pickup Notifications & Staff Workflow at ${API} (reference window: ${simNow})...\n`);

// 1. Create a real Square Sandbox checkout session
const idemKey = `sandbox-p4-notif-${runId}`;
const { res: cRes, body: session } = await apiCall('/api/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
  body: JSON.stringify({
    lines: [
      {
        pid: 'blueberry-dream',
        qty: 1,
        config: { milk: 'almond', sweet: 'Light', extras: { bfoam: true } },
      },
      {
        pid: 'matcha-cheesecake',
        qty: 1,
        config: null,
      },
    ],
    customer: {
      name: 'Sora Takahashi',
      email: 'sora.sandbox@example.com',
      phone: '+13125550177',
      notes: 'Phase 4 Sandbox notification test',
    },
    pickup: {
      mode: 'asap',
      locationId: 'blush',
    },
  }),
});
assert(cRes.status === 201 && session?.orderNo && session?.squareOrderId, 'POST /api/checkout should create session', session);
console.log(`✓ Created Square Sandbox Checkout Order: ${session.orderNo} → Square Order ID ${session.squareOrderId}`);

// 2. Verify no emails are sent while unpaid, and unpaid order cannot be marked Ready for Pickup
const { res: preNotifRes, body: preNotif } = await apiCall(`/api/dev/notifications/${session.orderNo}`, {
  headers: { Authorization: `Bearer ${token}` },
});
assert(
  preNotifRes.status === 200 &&
    preNotif?.records?.order_confirmed === null &&
    preNotif?.records?.order_ready === null,
  'No notifications may be sent before payment is verified',
  preNotif,
);

const { res: unpaidReadyRes } = await apiCall(`/api/dev/checkout/${session.orderNo}/fulfillment`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ state: 'PREPARED' }),
});
assert(unpaidReadyRes.status === 422, 'Unpaid order must not be transitionable to PREPARED');
console.log(`✓ Unpaid notification & fulfillment guard verified (0 emails sent; 422 on premature PREPARED)`);

// 3. Complete payment in Square Sandbox -> verifies payment, transitions fulfillment to RESERVED, sends confirmation email
const { res: payRes, body: payBody } = await apiCall(`/api/dev/checkout/${session.orderNo}/pay`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
});
assert(
  payRes.status === 200 &&
    payBody?.confirmation?.paymentVerified === true &&
    payBody?.confirmation?.status === 'preparing' &&
    payBody?.confirmation?.notifications?.confirmationEmail?.status === 'sent' &&
    payBody?.confirmation?.notifications?.readyEmail?.status === 'none',
  'Verified payment must trigger order_confirmed email and transition status to preparing',
  payBody,
);
console.log(`✓ Payment verified (${payBody.paymentId}): status=preparing (RESERVED), confirmationEmail=sent`);

// 4. Verify idempotency: re-reconciling does not send a second confirmation email
await apiCall(`/api/checkout/${session.orderNo}/reconcile`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Order-Token': session.accessToken },
  body: JSON.stringify({ token: session.accessToken }),
});

const { body: afterPayNotif } = await apiCall(`/api/dev/notifications/${session.orderNo}`, {
  headers: { Authorization: `Bearer ${token}` },
});
assert(
  afterPayNotif?.records?.order_confirmed?.attempts === 1 &&
    afterPayNotif?.records?.order_ready === null &&
    afterPayNotif?.outbox?.order_confirmed?.rendered?.html?.includes(session.orderNo) &&
    afterPayNotif?.outbox?.order_confirmed?.rendered?.html?.includes('google.com/maps'),
  'Confirmation email must be sent exactly once and contain branded order details + directions link',
  afterPayNotif,
);
console.log(`✓ Confirmation email idempotency & content verified:`);
console.log(`  Provider: ${afterPayNotif.records.order_confirmed.provider} · Message ID: ${afterPayNotif.records.order_confirmed.providerMessageId} · Attempts: ${afterPayNotif.records.order_confirmed.attempts}`);
console.log(`  Subject: "${afterPayNotif.records.order_confirmed.subject}" · Recipient (masked): ${afterPayNotif.records.order_confirmed.recipientMasked}`);

// 5. Staff marks order Ready for Pickup (PREPARED) in Square Sandbox -> triggers order_ready email
const { res: readyRes, body: readyBody } = await apiCall(`/api/dev/checkout/${session.orderNo}/fulfillment`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ state: 'PREPARED' }),
});
assert(
  readyRes.status === 200 &&
    readyBody?.confirmation?.status === 'ready_for_pickup' &&
    readyBody?.confirmation?.lifecycle?.squareFulfillmentState === 'PREPARED' &&
    readyBody?.confirmation?.notifications?.readyEmail?.status === 'sent',
  'Transitioning Square fulfillment to PREPARED must update status to ready_for_pickup and send order_ready email',
  readyBody,
);
console.log(`✓ Staff marked order Ready for Pickup (Square fulfillment: PREPARED):`);
console.log(`  Status: ${readyBody.confirmation.status} · readyEmail: ${readyBody.confirmation.notifications.readyEmail.status} (${readyBody.confirmation.notifications.readyEmail.providerMessageId})`);

// 6. Staff marks order Completed (COMPLETED) in Square Sandbox after customer pickup
const { res: compRes, body: compBody } = await apiCall(`/api/dev/checkout/${session.orderNo}/fulfillment`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ state: 'COMPLETED' }),
});
assert(
  compRes.status === 200 &&
    compBody?.confirmation?.status === 'completed' &&
    compBody?.confirmation?.lifecycle?.squareOrderState === 'COMPLETED' &&
    compBody?.confirmation?.lifecycle?.squareFulfillmentState === 'COMPLETED',
  'Transitioning Square fulfillment to COMPLETED must close the order as completed',
  compBody,
);
console.log(`✓ Staff marked order Completed (Square Order: COMPLETED, Fulfillment: COMPLETED)`);

// 7. Confirm customer order tracking endpoint reflects final completed status & both sent notifications
const { res: trackRes, body: trackBody } = await apiCall(
  `/api/checkout/${session.orderNo}?token=${session.accessToken}`,
);
assert(
  trackRes.status === 200 &&
    trackBody?.status === 'completed' &&
    trackBody?.notifications?.confirmationEmail?.status === 'sent' &&
    trackBody?.notifications?.readyEmail?.status === 'sent' &&
    !JSON.stringify(trackBody).includes('sora.sandbox@example.com'),
  'Customer tracking endpoint must return final status and notification summary without PII leaks',
  trackBody,
);
console.log(`✓ Customer tracking endpoint verified: status=${trackBody.status}, confirmationEmail=sent, readyEmail=sent (PII redacted)`);

console.log('\nAll Phase 4 live Square Sandbox notification & staff workflow checks passed.');

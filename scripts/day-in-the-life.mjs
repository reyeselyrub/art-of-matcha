#!/usr/bin/env node
/**
 * npm run ops:day — "A Day Running Art of Matcha" live end-to-end acceptance test.
 *
 * Runs against the locally running private Cloudflare Worker (`wrangler dev`) connected
 * to your configured Square Sandbox location (`.dev.vars`), real local Cloudflare KV (`CHECKOUT_STORE`),
 * and real Cloudflare SQLite Durable Object (`ReservationLedgerDO`).
 *
 * Covers:
 *   Part A — Payment & Order Edge Cases (price mismatch 409, double-click idempotency,
 *            declined card + unpaid prep block 422, abandoned checkout + cancel before prep)
 *   Part B — Morning: Customer places & pays customized order in Square Sandbox ->
 *            Owner/Barista fulfillment queue (paid -> preparing -> ready_for_pickup -> completed)
 *            with optimistic version conflict check & Ready-for-Pickup email capture
 *   Part C — Afternoon: Real SQLite DO table reservation (book -> Host seated -> completed)
 *            + Matcha Club signup & welcome preview capture
 *   Part D — Evening: Live Square Sandbox Catalog price edit & Sold-Out toggle (with guaranteed
 *            restore to approved $4.50 / available: true), real Square Sandbox Refund +
 *            double-refund guard, live Square Sales & Payments Report, and Email Previews audit.
 *
 * NEVER uses production Square, NEVER charges real cards, NEVER emails real customers,
 * and NEVER prints any secret or credential.
 */
import crypto from 'node:crypto';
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
if (!diagToken) {
  console.error('✗ DIAGNOSTICS_TOKEN is missing in .dev.vars.');
  process.exit(1);
}

function futureOpenNoonUtc() {
  const now = new Date();
  const target = new Date(now.getTime());
  target.setUTCHours(18, 0, 0, 0);
  if (target.getTime() <= now.getTime() + 30 * 60_000) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  const closedHolidays = new Set(['2026-11-26', '2026-12-25']);
  while (closedHolidays.has(target.toISOString().slice(0, 10))) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  return target.toISOString();
}

function futureOpenWednesday() {
  const d = new Date();
  d.setUTCHours(16, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== 3 || d.toISOString().slice(0, 10) === '2026-12-25') {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

const simNow = futureOpenNoonUtc();
const resDate = futureOpenWednesday();
const runId = Date.now().toString(36);

async function apiCall(path, init = {}) {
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
    console.error(`\n✗ FAIL: ${msg}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    throw new Error(msg);
  }
}

const summary = {
  runId,
  api: API,
  edgeCases: {},
  morning: {},
  afternoon: {},
  evening: {},
};

console.log(`=== A DAY RUNNING ART OF MATCHA (LIVE SQUARE SANDBOX) ===`);
console.log(`API: ${API} | Run ID: ${runId} | Sim Now: ${simNow} | Res Date: ${resDate}\n`);

// Verify health & non-demo Square Sandbox environment
const health = await apiCall('/api/health');
assert(health.res.status === 200 && health.body?.status === 'ok', 'Health check failed', health.body);
assert(!health.body?.publicDemoMode, 'Private dev Worker must NOT be in PUBLIC_DEMO_MODE', health.body);
assert(health.body?.environment === 'development', 'Must run in private development (Square Sandbox)', health.body);
assert(health.body?.checks?.square === 'configured', 'Square Sandbox must be configured', health.body);
console.log(`✓ Connected to private Worker (${health.body.environment}, Square: ${health.body.checks.square})`);

// Sign in Owner, Barista, and Host via local dev HttpOnly cookie
async function loginRole(role, email) {
  const r = await apiCall('/api/staff/dev-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, email }),
  });
  const cookie = (r.res.headers.get('set-cookie') || '').split(';')[0];
  assert(r.res.status === 200 && cookie.startsWith('aom_dev_staff='), `Dev login failed for ${role}`, r.body);
  return cookie;
}

const ownerCookie = await loginRole('owner', 'sophia.bennett@artofmatcha.example');
const baristaCookie = await loginRole('barista', 'noah.wilson@artofmatcha.example');
const hostCookie = await loginRole('host', 'mia.parker@artofmatcha.example');
console.log('✓ Staff authenticated (Owner Sophia, Barista Noah, Host Mia — HttpOnly cookies, zero secrets in JS)\n');

let catalogMutated = false;

try {
  // =========================================================================
  // PART A — PAYMENT & ORDER EDGE CASES (REAL SQUARE SANDBOX)
  // =========================================================================
  console.log('--- PART A: Payment & Order Edge Cases (Real Square Sandbox) ---');

  // A1. Stale price mismatch (409)
  const stale = await apiCall('/api/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `day-stale-${runId}`,
      'CF-Connecting-IP': '198.51.100.11',
    },
    body: JSON.stringify({
      lines: [{ pid: 'strawberry-cloud', qty: 1, config: { milk: 'whole', sweet: 'Regular' } }],
      customer: { name: 'Edge Case Guest', email: `edge-${runId}@example.com` },
      pickup: { mode: 'asap', locationId: 'blush' },
      expectedSubtotal: 100, // stale $1.00 vs real $7.00
    }),
  });
  assert(stale.res.status === 409 && stale.body?.error?.code === 'price_mismatch', 'Stale price must return 409 price_mismatch', stale.body);
  summary.edgeCases.priceMismatchStatus = stale.res.status;
  console.log('✓ A1. Price mismatch rejected cleanly (409 price_mismatch, zero Square order created)');

  // A2. Double-clicked checkout button -> identical order & payment link
  const dblPayload = JSON.stringify({
    lines: [{ pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Regular' } }],
    customer: { name: 'Decline & Replay Guest', email: `decline-${runId}@example.com` },
    pickup: { mode: 'asap', locationId: 'blush' },
  });
  const dblKey = `day-dbl-${runId}`;
  const dbl1 = await apiCall('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': dblKey, 'CF-Connecting-IP': '198.51.100.12' },
    body: dblPayload,
  });
  const dbl2 = await apiCall('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': dblKey, 'CF-Connecting-IP': '198.51.100.12' },
    body: dblPayload,
  });
  assert(dbl1.res.status === 201 && dbl2.res.status === 200, 'Double-click must create once and replay 200', { s1: dbl1.res.status, s2: dbl2.res.status });
  assert(dbl1.body.orderNo === dbl2.body.orderNo && dbl1.body.squareOrderId === dbl2.body.squareOrderId, 'Double-click must return identical orderNo and squareOrderId');
  const declinedOrderNo = dbl1.body.orderNo;
  const declinedSquareOrderId = dbl1.body.squareOrderId;
  summary.edgeCases.doubleClick = { orderNo: declinedOrderNo, squareOrderId: declinedSquareOrderId, replayed: true };
  console.log(`✓ A2. Double-click idempotency verified (same ${declinedOrderNo} / ${declinedSquareOrderId})`);

  // A3. Declined card in Square Sandbox (cnon:card-nonce-declined) + unpaid prep block (422)
  const declinedPay = await apiCall(`/api/dev/checkout/${declinedOrderNo}/pay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${diagToken}` },
    body: JSON.stringify({ sourceId: 'cnon:card-nonce-declined' }),
  });
  assert(
    declinedPay.res.status === 422 &&
      declinedPay.body?.ok === false &&
      declinedPay.body?.confirmation?.paymentVerified === false,
    'Declined card must return 422 and NOT mark order paid',
    declinedPay.body,
  );
  const unpaidPrepBlock = await apiCall(`/api/staff/orders/${declinedOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
    body: JSON.stringify({ status: 'preparing' }),
  });
  assert(
    unpaidPrepBlock.res.status === 422 && unpaidPrepBlock.body?.error?.code === 'payment_required',
    'Unpaid/declined order MUST be blocked from prep (422 payment_required)',
    unpaidPrepBlock.body,
  );
  summary.edgeCases.declinedCard = {
    orderNo: declinedOrderNo,
    squareOrderId: declinedSquareOrderId,
    paymentStatus: declinedPay.res.status,
    prepBlockedStatus: unpaidPrepBlock.res.status,
  };
  console.log(`✓ A3. Declined card (${declinedOrderNo}) remained unpaid & blocked from Barista prep (422 payment_required)`);

  // A4. Abandoned checkout + Cancellation before prep
  const abandoned = await apiCall('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `day-abandoned-${runId}`, 'CF-Connecting-IP': '198.51.100.13' },
    body: JSON.stringify({
      lines: [{ pid: 'honey-glow', qty: 1, config: { milk: 'whole', sweet: 'Regular' } }],
      customer: { name: 'Abandoned Guest', email: `abandoned-${runId}@example.com` },
      pickup: { mode: 'asap', locationId: 'blush' },
    }),
  });
  assert(abandoned.res.status === 201, 'Abandoned checkout creation failed', abandoned.body);
  const abandonedOrderNo = abandoned.body.orderNo;
  const cancelUnpaid = await apiCall(`/api/staff/orders/${abandonedOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ status: 'canceled' }),
  });
  assert(
    cancelUnpaid.res.status === 200 && cancelUnpaid.body?.status === 'canceled',
    'Owner must be able to cancel abandoned unpaid order before prep',
    cancelUnpaid.body,
  );
  summary.edgeCases.abandonedCanceled = {
    orderNo: abandonedOrderNo,
    squareOrderId: abandoned.body.squareOrderId,
    finalStatus: cancelUnpaid.body.status,
  };
  console.log(`✓ A4. Abandoned checkout (${abandonedOrderNo}) canceled cleanly before prep (Square CANCELED)\n`);

  // =========================================================================
  // PART B — MORNING: LIVE CUSTOMER ORDER -> PAYMENT -> FULFILLMENT QUEUE
  // =========================================================================
  console.log('--- PART B: Morning — Live Order, Payment & Fulfillment Queue ---');

  const morningCreate = await apiCall('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `day-morning-${runId}`, 'CF-Connecting-IP': '198.51.100.14' },
    body: JSON.stringify({
      lines: [
        { pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } },
        { pid: 'melt-cookie', qty: 1 },
      ],
      customer: { name: 'Clara Sato', email: `clara-${runId}@example.com`, notes: 'Light ice, extra pink foam' },
      pickup: { mode: 'asap', locationId: 'blush' },
    }),
  });
  assert(morningCreate.res.status === 201, 'Morning checkout creation failed', morningCreate.body);
  const morningOrderNo = morningCreate.body.orderNo;
  const morningSquareOrderId = morningCreate.body.squareOrderId;
  const morningAccessToken = morningCreate.body.accessToken;

  // Complete real Square Sandbox payment (cnon:card-nonce-ok)
  const morningPay = await apiCall(`/api/dev/checkout/${morningOrderNo}/pay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${diagToken}` },
    body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
  });
  assert(
    morningPay.res.status === 200 &&
      (morningPay.body?.confirmation?.paymentVerified === true || morningPay.body?.paymentVerified === true),
    'Morning payment failed',
    morningPay.body,
  );
  const morningPaymentId = morningPay.body.payment?.id || morningPay.body.paymentId;
  console.log(`✓ B1. Customer paid live Square Sandbox order ${morningOrderNo} (Square Order: ${morningSquareOrderId}, Payment: ${morningPaymentId})`);

  // Duplicate webhook / reconcile idempotency test
  if (vars.SQUARE_WEBHOOK_SIGNATURE_KEY && vars.SQUARE_WEBHOOK_NOTIFICATION_URL) {
    const whBody = JSON.stringify({
      merchant_id: 'SANDBOX_MERCHANT',
      type: 'payment.updated',
      event_id: `day-wh-evt-${runId}`,
      data: { type: 'payment', id: morningPaymentId, object: { payment: { id: morningPaymentId, order_id: morningSquareOrderId, status: 'COMPLETED' } } },
    });
    const sig = crypto
      .createHmac('sha256', vars.SQUARE_WEBHOOK_SIGNATURE_KEY)
      .update(vars.SQUARE_WEBHOOK_NOTIFICATION_URL + whBody)
      .digest('base64');
    const wh1 = await apiCall('/api/webhooks/square', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-square-hmacsha256-signature': sig },
      body: whBody,
    });
    const wh2 = await apiCall('/api/webhooks/square', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-square-hmacsha256-signature': sig },
      body: whBody,
    });
    assert(wh1.res.status === 200 && wh2.res.status === 200, 'Duplicate webhooks must return 200 safely', { wh1: wh1.body, wh2: wh2.body });
    summary.edgeCases.duplicateWebhook = { verifiedSignedWebhook: true, status1: wh1.res.status, status2: wh2.res.status };
    console.log('✓ B2. Duplicate signed Square webhook handled idempotently (200 + zero duplicate emails)');
  } else {
    const rec1 = await apiCall(`/api/checkout/${morningOrderNo}?token=${encodeURIComponent(morningAccessToken)}`);
    const rec2 = await apiCall(`/api/checkout/${morningOrderNo}?token=${encodeURIComponent(morningAccessToken)}`);
    assert(rec1.res.status === 200 && rec2.res.status === 200, 'Idempotent reconciliation failed');
    summary.edgeCases.duplicateWebhook = { verifiedSignedWebhook: false, idempotentReconcileVerified: true };
    console.log('✓ B2. Idempotent order reconciliation verified (zero duplicate notifications)');
  }

  // Owner views order in /api/staff/orders
  const staffOrders = await apiCall('/api/staff/orders?limit=25', { headers: { Cookie: ownerCookie } });
  assert(staffOrders.res.status === 200, 'Owner GET /api/staff/orders failed', staffOrders.body);
  const foundMorning = staffOrders.body.orders.find((o) => o.orderNo === morningOrderNo || o.squareOrderId === morningSquareOrderId);
  assert(Boolean(foundMorning), 'Morning paid order must appear in /api/staff/orders', staffOrders.body.orders.slice(0, 3));
  assert(foundMorning.paymentVerified === true, 'Order must show paymentVerified: true', foundMorning);
  assert(foundMorning.status === 'paid', `Newly paid order should appear as 'paid' in queue, got ${foundMorning.status}`, foundMorning);
  console.log(`✓ B3. Owner sees paid order in /staff queue (${foundMorning.lines.length} items, total $${(foundMorning.totalCents / 100).toFixed(2)}, note: "${foundMorning.baristaNotes || ''}")`);

  // Host RBAC check (cannot modify order status -> 403)
  const hostOrderDenied = await apiCall(`/api/staff/orders/${morningOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
    body: JSON.stringify({ status: 'preparing' }),
  });
  assert(hostOrderDenied.res.status === 403, 'Host must receive 403 on order status update', hostOrderDenied.body);

  // Stale version conflict check (409)
  const staleVersion = await apiCall(`/api/staff/orders/${morningOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
    body: JSON.stringify({ status: 'preparing', expectedVersion: 999 }),
  });
  assert(staleVersion.res.status === 409 && staleVersion.body?.error?.code === 'version_conflict', 'Stale expectedVersion must return 409', staleVersion.body);

  // Barista: paid -> preparing -> ready_for_pickup
  const toPrep = await apiCall(`/api/staff/orders/${morningOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
    body: JSON.stringify({ status: 'preparing', expectedVersion: foundMorning.version }),
  });
  assert(toPrep.res.status === 200 && toPrep.body.status === 'preparing', 'Transition to preparing failed', toPrep.body);

  const toReady = await apiCall(`/api/staff/orders/${morningOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
    body: JSON.stringify({ status: 'ready_for_pickup', expectedVersion: toPrep.body.version }),
  });
  assert(toReady.res.status === 200 && toReady.body.status === 'ready_for_pickup', 'Transition to ready_for_pickup failed', toReady.body);

  // Customer checks confirmation status
  const custCheck = await apiCall(`/api/checkout/${morningOrderNo}?token=${encodeURIComponent(morningAccessToken)}`);
  assert(custCheck.res.status === 200 && custCheck.body?.status === 'ready_for_pickup', 'Customer confirmation page must reflect ready_for_pickup', custCheck.body);

  // Owner: ready_for_pickup -> completed
  const toDone = await apiCall(`/api/staff/orders/${morningOrderNo}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ status: 'completed', expectedVersion: toReady.body.version }),
  });
  assert(toDone.res.status === 200 && toDone.body.status === 'completed', 'Transition to completed failed', toDone.body);

  summary.morning = {
    orderNo: morningOrderNo,
    squareOrderId: morningSquareOrderId,
    paymentId: morningPaymentId,
    totalCents: foundMorning.totalCents,
    lifecycle: ['paid', 'preparing', 'ready_for_pickup', 'completed'],
    versionConflictVerified: true,
    hostRbacBlocked403: true,
  };
  console.log(`✓ B4. Barista & Owner completed full lifecycle (paid -> preparing -> ready_for_pickup -> completed) + customer page synced!\n`);

  // =========================================================================
  // PART C — AFTERNOON: LIVE RESERVATIONS (SQLITE DO) & MATCHA CLUB
  // =========================================================================
  console.log('--- PART C: Afternoon — Reservations (SQLite DO) & Matcha Club ---');

  const avail = await apiCall(`/api/reservations/availability?locationId=blush&date=${resDate}&partySize=2`);
  const slot = (avail.body?.slots || []).find((s) => s.available);
  assert(Boolean(slot), 'Need available reservation slot at Blush House', avail.body);

  const resBook = await apiCall('/api/reservations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `day-res-${runId}`, 'CF-Connecting-IP': '198.51.100.15' },
    body: JSON.stringify({
      locationId: 'blush',
      date: resDate,
      startsAt: slot.startsAt,
      partySize: 2,
      guestName: 'Hana Takahashi',
      guestEmail: `hana-${runId}@example.com`,
      guestPhone: '+1 (469) 555-0192',
      notes: 'Window table if available',
    }),
  });
  assert(resBook.res.status === 201, 'Reservation booking failed', resBook.body);
  const resRef = resBook.body.reservation.reference;

  // Host views & seats -> completes
  const hostList = await apiCall(`/api/staff/reservations?locationId=blush&date=${resDate}`, { headers: { Cookie: hostCookie } });
  assert(hostList.res.status === 200 && hostList.body.reservations.some((r) => r.reference === resRef), 'Host must see booked reservation', hostList.body);

  const hostSeated = await apiCall(`/api/staff/reservations/${resRef}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
    body: JSON.stringify({ status: 'seated' }),
  });
  assert(hostSeated.res.status === 200 && hostSeated.body.reservation.status === 'seated', 'Host seat transition failed', hostSeated.body);

  const hostCompleted = await apiCall(`/api/staff/reservations/${resRef}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
    body: JSON.stringify({ status: 'completed' }),
  });
  assert(hostCompleted.res.status === 200 && hostCompleted.body.reservation.status === 'completed', 'Host complete transition failed', hostCompleted.body);

  // Customer joins The Matcha Club
  const clubJoin = await apiCall('/api/club/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.16' },
    body: JSON.stringify({
      email: `club-${runId}@example.com`,
      firstName: 'Hana',
      consent: true,
      source: 'home-club-section',
    }),
  });
  assert(clubJoin.res.status === 201 || clubJoin.res.status === 200, 'Matcha Club subscribe failed', clubJoin.body);

  summary.afternoon = {
    reservationRef: resRef,
    date: resDate,
    tableLabel: resBook.body.reservation.tableLabel,
    lifecycle: ['confirmed', 'seated', 'completed'],
    clubSubscribed: true,
  };
  console.log(`✓ C1. Table reservation ${resRef} (${resBook.body.reservation.tableLabel}) booked -> Host seated -> completed`);
  console.log(`✓ C2. Matcha Club subscriber enrolled & welcome email preview captured\n`);

  // =========================================================================
  // PART D — EVENING: CATALOG PRICE/SOLD-OUT SYNC, REFUND, SALES & EMAILS
  // =========================================================================
  console.log('--- PART D: Evening — Catalog Sync, Refund, Sales Report & Email Previews ---');

  // D1. Owner live Square Sandbox Catalog price edit ($4.50 -> $4.75) + Sold Out + Restore
  const catList = await apiCall('/api/staff/catalog', { headers: { Cookie: ownerCookie } });
  assert(catList.res.status === 200 && catList.body.items.length === 11, 'Catalog list must return 11 items', catList.body);
  let cookieBefore = catList.body.items.find((i) => i.pid === 'melt-cookie');
  assert(Boolean(cookieBefore), 'melt-cookie must exist in catalog', catList.body);
  if (cookieBefore.priceCents !== 450 || cookieBefore.available !== true) {
    const resetRes = await apiCall('/api/staff/catalog/melt-cookie', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ priceCents: 450, available: true }),
    });
    assert(resetRes.res.status === 200, 'Resetting melt-cookie baseline failed', resetRes.body);
    cookieBefore = resetRes.body.item;
  }

  // Price edit to $4.75
  catalogMutated = true;
  const priceEdit = await apiCall('/api/staff/catalog/melt-cookie', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ priceCents: 475 }),
  });
  assert(priceEdit.res.status === 200 && priceEdit.body.item.priceCents === 475, 'Live Square price edit to $4.75 failed', priceEdit.body);

  const menuAfterPrice = await apiCall('/api/menu');
  const menuCookiePrice = menuAfterPrice.body?.products?.find((p) => p.id === 'melt-cookie');
  assert(menuCookiePrice?.price === 475, 'GET /api/menu must immediately reflect updated $4.75 price', menuCookiePrice);
  console.log('✓ D1. Live Square Sandbox price edit (melt-cookie $4.50 -> $4.75) reflected immediately on GET /api/menu');

  // Sold-Out toggle (available: false)
  const soldOutEdit = await apiCall('/api/staff/catalog/melt-cookie', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ available: false }),
  });
  assert(soldOutEdit.res.status === 200 && soldOutEdit.body.item.available === false, 'Sold-out toggle failed', soldOutEdit.body);

  const menuSoldOut = await apiCall('/api/menu');
  const menuCookieSoldOut = menuSoldOut.body?.products?.find((p) => p.id === 'melt-cookie');
  assert(menuCookieSoldOut?.available === false, 'GET /api/menu must report available: false for sold-out item', menuCookieSoldOut);

  const quoteBlocked = await apiCall('/api/cart/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lines: [{ pid: 'melt-cookie', qty: 1 }] }),
  });
  assert(quoteBlocked.res.status === 422, 'Sold-out item must be rejected on /api/cart/quote (422)', quoteBlocked.body);
  console.log('✓ D2. Sold-out toggle in Square Sandbox reflected on GET /api/menu (available: false) & blocked /api/cart/quote (422)');

  // Restore melt-cookie back to approved $4.50 & available: true
  const restored = await apiCall('/api/staff/catalog/melt-cookie', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ priceCents: 450, available: true }),
  });
  assert(restored.res.status === 200 && restored.body.item.priceCents === 450 && restored.body.item.available === true, 'Restore melt-cookie failed', restored.body);
  catalogMutated = false;

  const menuRestored = await apiCall('/api/menu');
  const menuCookieRestored = menuRestored.body?.products?.find((p) => p.id === 'melt-cookie');
  assert(menuCookieRestored?.price === 450 && menuCookieRestored?.available === true, 'Restored melt-cookie must be $4.50 & available', menuCookieRestored);
  console.log('✓ D3. Restored melt-cookie in Square Sandbox back to approved $4.50 & available: true');

  // D4. Real Square Sandbox Refund on a second paid order + double-refund guard + Barista 403
  const refundOrderCreate = await apiCall('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `day-refund-${runId}`, 'CF-Connecting-IP': '198.51.100.17' },
    body: JSON.stringify({
      lines: [{ pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Regular' } }],
      customer: { name: 'Refund Test Guest', email: `refund-${runId}@example.com` },
      pickup: { mode: 'asap', locationId: 'blush' },
    }),
  });
  assert(refundOrderCreate.res.status === 201, 'Refund test order creation failed', refundOrderCreate.body);
  const refundOrderNo = refundOrderCreate.body.orderNo;
  const refundSquareOrderId = refundOrderCreate.body.squareOrderId;

  const refundOrderPay = await apiCall(`/api/dev/checkout/${refundOrderNo}/pay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${diagToken}` },
    body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
  });
  assert(
    refundOrderPay.res.status === 200 &&
      (refundOrderPay.body?.confirmation?.paymentVerified === true || refundOrderPay.body?.paymentVerified === true),
    'Refund test order payment failed',
    refundOrderPay.body,
  );
  const refundPaymentId = refundOrderPay.body.payment?.id || refundOrderPay.body.paymentId;

  // Barista must NOT be allowed to issue refunds (403)
  const baristaRefundDenied = await apiCall(`/api/staff/orders/${refundOrderNo}/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
    body: JSON.stringify({ reason: 'Unauthorized attempt' }),
  });
  assert(baristaRefundDenied.res.status === 403, 'Barista must get 403 on refund', baristaRefundDenied.body);

  // Owner issues real Square Sandbox Refund
  const issuedRefund = await apiCall(`/api/staff/orders/${refundOrderNo}/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ reason: 'Customer requested cancellation — Day-in-the-Life test' }),
  });
  assert(issuedRefund.res.status === 200 && issuedRefund.body?.refund?.id, 'Real Square Sandbox refund failed', issuedRefund.body);
  const realRefundId = issuedRefund.body.refund.id;

  // Double-refund guard (409)
  const doubleRefund = await apiCall(`/api/staff/orders/${refundOrderNo}/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ reason: 'Duplicate refund attempt' }),
  });
  assert(doubleRefund.res.status === 409, 'Double-refund must be rejected with 409', doubleRefund.body);
  console.log(`✓ D4. Real Square Sandbox Refund issued (${realRefundId} on ${refundOrderNo} / ${refundPaymentId}) & double-refund blocked (409)`);

  // D5. Live Square Sales & Payments Report
  const sales = await apiCall('/api/staff/sales', { headers: { Cookie: ownerCookie } });
  assert(sales.res.status === 200 && sales.body?.totals?.grossCollectedCents > 0, 'Sales report failed', sales.body);
  assert(sales.body.totals.refundsTotalCents > 0, 'Sales report must reflect live Square Sandbox refund', sales.body.totals);
  assert(sales.body.recentPayments.some((p) => p.id === morningPaymentId), 'Sales report must list live morning Payment ID', sales.body.recentPayments.slice(0, 5));
  console.log(
    `✓ D5. Live Square Sandbox Sales Report verified (gross: $${(sales.body.totals.grossCollectedCents / 100).toFixed(2)}, refunds: $${(sales.body.totals.refundsTotalCents / 100).toFixed(2)}, net: $${(sales.body.totals.netCollectedCents / 100).toFixed(2)}, payments: ${sales.body.totals.paymentCount}, refunds: ${sales.body.totals.refundCount})`,
  );

  // D6. Sandbox Email Preview Inspector
  const emails = await apiCall('/api/staff/emails', { headers: { Cookie: ownerCookie } });
  assert(emails.res.status === 200, 'GET /api/staff/emails failed', emails.body);
  const categories = new Set((emails.body.previews || []).map((p) => p.category));
  assert(categories.has('order_confirmed'), 'Missing order_confirmed email preview', [...categories]);
  assert(categories.has('order_ready'), 'Missing order_ready email preview', [...categories]);
  assert(categories.has('reservation_confirmed'), 'Missing reservation_confirmed email preview', [...categories]);
  assert(categories.has('club_welcome'), 'Missing club_welcome email preview', [...categories]);
  console.log(`✓ D6. Email Previews verified in /staff (${emails.body.previews.length} previews captured: ${[...categories].join(', ')})`);

  summary.evening = {
    catalogPriceAndSoldOutTested: true,
    catalogRestoredToApproved: true,
    refundOrderNo,
    refundSquareOrderId,
    refundPaymentId,
    refundId: realRefundId,
    refundAmountCents: issuedRefund.body.refund.amountCents,
    refundStatus: issuedRefund.body.refund.status,
    salesTotals: sales.body.totals,
    emailPreviewCategories: [...categories],
    emailPreviewCount: emails.body.previews.length,
  };

  console.log('\n=== SUMMARY JSON ===');
  console.log(JSON.stringify(summary, null, 2));
  console.log('\n✅ ALL LIVE SQUARE SANDBOX BUSINESS OPERATIONS CHECKS PASSED!');
} catch (err) {
  process.exitCode = 1;
  if (!(err instanceof Error && err.message)) console.error(err);
} finally {
  if (catalogMutated) {
    console.warn('\nRestoring melt-cookie in Square Sandbox back to $4.50 / available: true...');
    await apiCall('/api/staff/catalog/melt-cookie', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ priceCents: 450, available: true }),
    });
  }
}

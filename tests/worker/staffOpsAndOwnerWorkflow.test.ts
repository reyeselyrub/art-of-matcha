import {
  liveProductAvailable,
  liveProductPrice,
  loadLiveMenu,
  resetLiveMenu,
} from '../../src/store/menu';
import { findProduct } from '../../src/data/catalog';
import { clearMenuCache } from '../../worker/catalog/menuService';
import { clearCheckoutStore } from '../../worker/checkout/store';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { clearSandboxEmailLog } from '../../worker/notifications/sandboxEmailLog';
import { clearNotificationStore } from '../../worker/notifications/service';
import { clearIdempotencyLedger } from '../../worker/orders/idempotency';
import { fakeSquareApi, importedCatalog } from './catalogHelpers';
import { devEnv, fakeKvNamespace, setup, TEST_DIAG } from './helpers';

const OPEN_NOW = '2026-11-20T18:00:00.000Z';

describe('Full Business Operations: Staff Orders Queue, Refunds, Sales, Catalog Sold-Out & Email Previews', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearSandboxEmailLog();
    clearRateLimits();
    resetLiveMenu();
  });

  it('1. enforces unpaid-order prep block, runs full Barista->Owner fulfillment lifecycle, triggers emails, and handles version conflicts', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.0 });
    const kv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: kv });
    const { call } = setup({ fetch: api.fetch });

    const loginAs = async (role: string) => {
      const r = await call(
        '/api/staff/dev-login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role }),
        },
        env,
      );
      expect(r.res.status).toBe(200);
      return (r.res.headers.get('Set-Cookie') ?? '').split(';')[0];
    };

    const ownerCookie = await loginAs('owner');
    const baristaCookie = await loginAs('barista');
    const hostCookie = await loginAs('host');

    // Customer creates a checkout order (unpaid yet)
    const created = await call(
      '/api/checkout',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'ops-order-001',
          'X-Debug-Now': OPEN_NOW,
        },
        body: JSON.stringify({
          lines: [
            { pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } },
            { pid: 'melt-cookie', qty: 1 },
          ],
          customer: { name: 'Elena Lin', email: 'elena@example.com', notes: 'Extra light ice' },
          pickup: { mode: 'asap', locationId: 'blush' },
        }),
      },
      env,
    );
    expect(created.res.status).toBe(201);
    const { orderNo, accessToken } = created.body;

    // Host cannot update order status (403 RBAC)
    const hostDenied = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
        body: JSON.stringify({ status: 'preparing' }),
      },
      env,
    );
    expect(hostDenied.res.status).toBe(403);

    // CRITICAL SAFETY: Barista CANNOT mark an UNPAID order as preparing (422 payment_required)
    const unpaidBlock = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
        body: JSON.stringify({ status: 'preparing' }),
      },
      env,
    );
    expect(unpaidBlock.res.status).toBe(422);
    expect(unpaidBlock.body.error.code).toBe('payment_required');

    // Customer completes Square Sandbox payment
    const paid = await call(
      `/api/dev/checkout/${orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(paid.res.status).toBe(200);

    // Owner/Barista sees the new paid order with all modifiers & barista note
    const list1 = await call('/api/staff/orders', { headers: { Cookie: baristaCookie } }, env);
    expect(list1.res.status).toBe(200);
    expect(list1.body.counts.paid).toBe(1);
    const ord = list1.body.orders[0];
    expect(ord.orderNo).toBe(orderNo);
    expect(ord.paymentVerified).toBe(true);
    expect(ord.lines[0].modifiers.length).toBeGreaterThanOrEqual(2);
    expect(ord.baristaNotes).toContain('Extra light ice');

    // Stale version conflict is rejected with 409
    const staleVer = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
        body: JSON.stringify({ status: 'preparing', expectedVersion: 999 }),
      },
      env,
    );
    expect(staleVer.res.status).toBe(409);
    expect(staleVer.body.error.code).toBe('version_conflict');

    // Barista marks order preparing -> ready_for_pickup -> Owner completes it
    const prep = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
        body: JSON.stringify({ status: 'preparing', expectedVersion: ord.version }),
      },
      env,
    );
    expect(prep.res.status).toBe(200);
    expect(prep.body.status).toBe('preparing');

    // Idempotent duplicate click returns 200 replayed: true
    const prepRepeat = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
        body: JSON.stringify({ status: 'preparing' }),
      },
      env,
    );
    expect(prepRepeat.res.status).toBe(200);
    expect(prepRepeat.body.replayed).toBe(true);

    const ready = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: baristaCookie },
        body: JSON.stringify({ status: 'ready_for_pickup' }),
      },
      env,
    );
    expect(ready.res.status).toBe(200);
    expect(ready.body.status).toBe('ready_for_pickup');

    // Customer tracking immediately reflects ready_for_pickup
    const custTrack = await call(
      `/api/checkout/${orderNo}?token=${encodeURIComponent(accessToken)}`,
      {},
      env,
    );
    expect(custTrack.res.status).toBe(200);
    expect(custTrack.body.status).toBe('ready_for_pickup');

    // Owner completes order
    const done = await call(
      `/api/staff/orders/${orderNo}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ status: 'completed' }),
      },
      env,
    );
    expect(done.res.status).toBe(200);
    expect(done.body.status).toBe('completed');

    // Owner can inspect both captured confirmation & ready-for-pickup emails; Barista denied 403
    expect((await call('/api/staff/emails', { headers: { Cookie: baristaCookie } }, env)).res.status).toBe(403);
    const emails = await call('/api/staff/emails', { headers: { Cookie: ownerCookie } }, env);
    expect(emails.res.status).toBe(200);
    expect(emails.body.previews.some((p: any) => p.category === 'order_confirmed')).toBe(true);
    expect(emails.body.previews.some((p: any) => p.category === 'order_ready')).toBe(true);
  });

  it('2. supports Owner refunds, live Square sales reporting, and Owner price + sold-out catalog controls synced to frontend menu', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: kv });
    const { worker, call } = setup({ fetch: api.fetch });

    const ownerCookie = (
      (
        await call(
          '/api/staff/dev-login',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: 'owner' }),
          },
          env,
        )
      ).res.headers.get('Set-Cookie') ?? ''
    ).split(';')[0];

    const baristaCookie = (
      (
        await call(
          '/api/staff/dev-login',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: 'barista' }),
          },
          env,
        )
      ).res.headers.get('Set-Cookie') ?? ''
    ).split(';')[0];

    // Place & pay an order
    const created = await call(
      '/api/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ops-refund-001', 'X-Debug-Now': OPEN_NOW },
        body: JSON.stringify({
          lines: [{ pid: 'everyday', qty: 2 }],
          customer: { name: 'Sam Park', email: 'sam@example.com' },
          pickup: { mode: 'asap' },
        }),
      },
      env,
    );
    const { orderNo } = created.body;
    await call(
      `/api/dev/checkout/${orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );

    // Barista denied refund & sales & catalog edits (403)
    expect((await call(`/api/staff/orders/${orderNo}/refund`, { method: 'POST', headers: { Cookie: baristaCookie } }, env)).res.status).toBe(403);
    expect((await call('/api/staff/sales', { headers: { Cookie: baristaCookie } }, env)).res.status).toBe(403);
    expect((await call('/api/staff/catalog/everyday', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: baristaCookie }, body: JSON.stringify({ available: false }) }, env)).res.status).toBe(403);

    // Owner checks sales before refund
    const salesBefore = await call('/api/staff/sales', { headers: { Cookie: ownerCookie } }, env);
    expect(salesBefore.res.status).toBe(200);
    expect(salesBefore.body.totals.grossCollectedCents).toBe(1300);
    expect(salesBefore.body.totals.refundsTotalCents).toBe(0);
    expect(salesBefore.body.itemSales[0]).toMatchObject({ name: 'The Everyday Matcha', quantitySold: 2 });

    // Owner issues Square refund (and double-refund is rejected with 409)
    const refunded = await call(
      `/api/staff/orders/${orderNo}/refund`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ reason: 'Test refund' }),
      },
      env,
    );
    expect(refunded.res.status).toBe(200);
    expect(refunded.body.refund.amount_money.amount).toBe(1300);

    const doubleRefund = await call(
      `/api/staff/orders/${orderNo}/refund`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ reason: 'Duplicate attempt' }),
      },
      env,
    );
    expect(doubleRefund.res.status).toBe(409);

    const salesAfter = await call('/api/staff/sales', { headers: { Cookie: ownerCookie } }, env);
    expect(salesAfter.body.totals.refundsTotalCents).toBe(1300);
    expect(salesAfter.body.totals.netCollectedCents).toBe(0);

    // Owner edits price AND marks item sold out in Square Catalog -> frontend store reflects both immediately!
    const editRes = await call(
      '/api/staff/catalog/melt-cookie',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ priceCents: 475, available: false }),
      },
      env,
    );
    expect(editRes.res.status).toBe(200);
    expect(editRes.body.item.priceCents).toBe(475);
    expect(editRes.body.item.available).toBe(false);

    // Customer quote rejects the sold-out item (422)
    const soldOutQuote = await call(
      '/api/cart/quote',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: [{ pid: 'melt-cookie', qty: 1 }] }),
      },
      env,
    );
    expect(soldOutQuote.res.status).toBe(422);

    // Frontend runtime store detects sold-out immediately
    const workerFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      worker.fetch(new Request(new URL(String(input), 'https://aom.example').toString(), init), env)) as typeof fetch;
    await loadLiveMenu(true, workerFetch);
    expect(liveProductAvailable('melt-cookie')).toBe(false);

    // Owner restores availability & verifies live menu price $4.75 + available = true
    const restoreRes = await call(
      '/api/staff/catalog/melt-cookie',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ available: true }),
      },
      env,
    );
    expect(restoreRes.res.status).toBe(200);
    expect(restoreRes.body.item.available).toBe(true);

    await loadLiveMenu(true, workerFetch);
    expect(liveProductAvailable('melt-cookie')).toBe(true);
    expect(liveProductPrice(findProduct('melt-cookie')!)).toBe(475);
  });
});

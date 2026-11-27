import {
  confirmationToOrder,
  createSquareCheckout,
  fetchOrderConfirmation,
  reconcileOrderPayment,
  toOrderLines,
} from '../../src/services/orderService';
import { clearMenuCache } from '../../worker/catalog/menuService';
import { clearCheckoutStore } from '../../worker/checkout/store';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { clearNotificationStore } from '../../worker/notifications/service';
import { clearIdempotencyLedger } from '../../worker/orders/idempotency';
import {
  computeSquareWebhookSignature,
  SQUARE_WEBHOOK_SIGNATURE_HEADER,
} from '../../worker/square/webhook';
import { fakeSquareApi, importedCatalog } from './catalogHelpers';
import {
  devEnv,
  fakeKvNamespace,
  setup,
  TEST_DIAG,
  TEST_LOCATION,
  TEST_TOKEN,
  TEST_WEBHOOK_KEY,
} from './helpers';

const OPEN_NOW = '2026-11-20T18:00:00.000Z'; // Friday 12:00 PM CST
const SCHEDULED_VALID = '2026-11-20T19:00:00.000Z'; // Friday 1:00 PM CST

const VALID_CUSTOMER = {
  name: 'Mia Chen',
  email: 'mia.chen@example.com',
  phone: '+1 (312) 555-0142',
  notes: 'Extra cold foam on top',
};

function checkoutPost(
  body: unknown,
  opts: { idempotencyKey?: string; now?: string; ip?: string; origin?: string } = {},
): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Debug-Now': opts.now ?? OPEN_NOW,
      'Idempotency-Key': opts.idempotencyKey ?? `chk-${Math.random().toString(36).slice(2, 12)}`,
      ...(opts.ip ? { 'CF-Connecting-IP': opts.ip } : {}),
      ...(opts.origin ? { Origin: opts.origin } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

describe('Phase 3: Square-Hosted Checkout, Payment Verification & Webhooks', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearRateLimits();
  });

  it('1. creates a Square Payment Link and exactly ONE canonical Square Order (never calling POST /v2/orders)', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.25 });
    const env = devEnv();
    const { call, logs } = setup({ fetch: api.fetch });

    const { res, body, text } = await call(
      '/api/checkout',
      checkoutPost(
        {
          lines: [
            {
              pid: 'strawberry-cloud',
              qty: 2,
              config: { milk: 'oat', sweet: 'Light', extras: { shot: true } },
            },
            {
              pid: 'melt-cookie',
              qty: 1,
              config: null,
            },
          ],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap', locationId: 'blush' },
          expectedSubtotal: 2 * (700 + 75 + 150) + 450, // 2300
        },
        { idempotencyKey: 'p3-checkout-canonical-001' },
      ),
      env,
    );

    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      orderNo: expect.stringMatching(/^AOM-\d{6}-[A-F0-9]{8}$/),
      squareOrderId: 'SQ_ORDER_0001',
      paymentLinkId: 'SQ_PLINK_0001',
      checkoutUrl: 'https://square.link/u/SQ_PLINK_0001',
      status: 'awaiting_payment',
      paymentVerified: false,
      kitchenEligible: false,
      couponsSupported: true,
      subtotal: 2300,
    });
    expect(body.tax).toBeGreaterThan(0);
    expect(body.total).toBe(body.subtotal + body.tax);
    expect(body.accessToken).toMatch(/^[a-f0-9]{64}$/);
    expect(body.confirmationPath).toBe(`/order/${body.orderNo}?token=${body.accessToken}`);

    // Architectural verification: ONLY CreatePaymentLink was called; POST /v2/orders was NEVER called!
    const createOrderCalls = api.calls.filter((c) => c.method === 'POST' && c.path === '/v2/orders');
    const createLinkCalls = api.calls.filter((c) => c.method === 'POST' && c.path === '/v2/online-checkout/payment-links');
    expect(createOrderCalls).toHaveLength(0);
    expect(createLinkCalls).toHaveLength(1);
    expect(api.ordersById.size).toBe(1);

    // Itemized order, modifiers, pickup details, and coupon support were sent to CreatePaymentLink
    const sentLink = createLinkCalls[0].body;
    expect(sentLink.checkout_options).toMatchObject({
      redirect_url: `https://aom.example/order/${body.orderNo}?token=${body.accessToken}`,
      ask_for_shipping_address: false,
      enable_coupon: true,
    });
    expect(sentLink.order.line_items).toHaveLength(2);
    expect(sentLink.order.line_items[0]).toMatchObject({
      catalog_object_id: 'SQ_VARIATION_STRAWBERRY_CLOUD_REGULAR',
      quantity: '2',
      modifiers: [
        { catalog_object_id: 'SQ_MILK_WHOLE_BASE_OAT' },
        { catalog_object_id: 'SQ_SWEET_LIGHT' },
        { catalog_object_id: 'SQ_EXTRA_SHOT' },
      ],
    });
    expect(sentLink.order.fulfillments[0]).toMatchObject({
      type: 'PICKUP',
      state: 'PROPOSED',
      pickup_details: {
        schedule_type: 'ASAP',
        prep_time_duration: 'PT15M',
        note: 'Extra cold foam on top',
      },
    });

    // Security: no raw accessToken, Square secret, or customer PII in logs
    const allLogs = logs.join('\n');
    expect(allLogs.includes(TEST_TOKEN)).toBe(false);
    expect(allLogs.includes(body.accessToken)).toBe(false);
    expect(allLogs.includes('mia.chen@example.com')).toBe(false);
    expect(allLogs.includes('Mia Chen')).toBe(false);
    expect(text.includes(TEST_TOKEN)).toBe(false);
  });

  it('2. requires the unguessable customer access token to view or reconcile an order confirmation', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'everyday', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          { idempotencyKey: 'p3-token-auth-001' },
        ),
        env,
      )
    ).body;

    // Missing token -> 403
    const noToken = await call(`/api/checkout/${created.orderNo}`, {}, env);
    expect(noToken.res.status).toBe(403);
    expect(noToken.body.error.code).toBe('invalid_order_token');

    // Wrong token -> 403
    const wrongToken = await call(`/api/checkout/${created.orderNo}?token=${'a'.repeat(64)}`, {}, env);
    expect(wrongToken.res.status).toBe(403);

    // Valid token -> 200 OK, status is still awaiting_payment (redirect alone never marks an order paid!)
    const valid = await call(`/api/checkout/${created.orderNo}?token=${created.accessToken}&reconcile=1`, {}, env);
    expect(valid.res.status).toBe(200);
    expect(valid.body).toMatchObject({
      orderNo: created.orderNo,
      squareOrderId: created.squareOrderId,
      status: 'awaiting_payment',
      paymentVerified: false,
      kitchenEligible: false,
      checkoutUrl: created.checkoutUrl, // still available to resume payment
    });
  });

  it('3. verifies a completed payment via signed Square webhook and transitions fulfillment PROPOSED → RESERVED', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.0 });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'vanilla-cloud', qty: 1, config: { milk: 'oat', sweet: 'Regular' } }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'scheduled', pickupAt: SCHEDULED_VALID, locationId: 'greenhouse' },
          },
          { idempotencyKey: 'p3-webhook-paid-001' },
        ),
        env,
      )
    ).body;

    // Before payment: Square Order fulfillment is PROPOSED and kitchenEligible is false
    expect(api.ordersById.get(created.squareOrderId)!.fulfillments![0].state).toBe('PROPOSED');

    // Simulate payment completion on Square (attaching COMPLETED payment to order)
    const payRes = await api.fetch('https://connect.squareupsandbox.com/v2/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_id: 'cnon:card-nonce-ok',
        idempotency_key: 'pay-1',
        amount_money: { amount: created.total, currency: 'USD' },
        order_id: created.squareOrderId,
        location_id: TEST_LOCATION,
      }),
    });
    const { payment } = (await payRes.json()) as any;

    // Deliver signed Square payment.updated webhook
    const webhookUrl = 'https://aom.example/api/webhooks/square';
    const rawWebhook = JSON.stringify({
      merchant_id: 'MERCHANT_TEST',
      type: 'payment.updated',
      event_id: 'evt_paid_001',
      created_at: new Date().toISOString(),
      data: {
        type: 'payment',
        id: payment.id,
        object: {
          payment: {
            id: payment.id,
            order_id: created.squareOrderId,
            location_id: TEST_LOCATION,
            status: 'COMPLETED',
          },
        },
      },
    });
    const sig = await computeSquareWebhookSignature(rawWebhook, TEST_WEBHOOK_KEY, webhookUrl);

    const whRes = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [SQUARE_WEBHOOK_SIGNATURE_HEADER]: sig,
        },
        body: rawWebhook,
      },
      env,
    );

    expect(whRes.res.status).toBe(200);
    expect(whRes.body).toMatchObject({
      ok: true,
      eventId: 'evt_paid_001',
      duplicate: false,
      orderNo: created.orderNo,
      squareOrderId: created.squareOrderId,
      status: 'preparing',
      paymentVerified: true,
    });

    // Verify Square Order fulfillment was transitioned from PROPOSED to RESERVED via PUT /v2/orders/{id}
    expect(api.ordersById.get(created.squareOrderId)!.fulfillments![0].state).toBe('RESERVED');

    // Customer confirmation page now reflects verified paid status & Get Directions URL
    const conf = await call(`/api/checkout/${created.orderNo}?token=${created.accessToken}`, {}, env);
    expect(conf.res.status).toBe(200);
    expect(conf.body).toMatchObject({
      orderNo: created.orderNo,
      status: 'preparing',
      paymentVerified: true,
      kitchenEligible: true,
      lastPaymentStatus: 'COMPLETED',
      netAmountDue: 0,
      pickup: {
        siteLocationId: 'greenhouse',
        locationName: 'The Greenhouse',
        areaName: 'Fictional Garden District, Dallas, TX',
        addressApproved: false,
        directionsUrl: null,
      },
    });
    // checkoutUrl is omitted once paid so customer cannot accidentally pay twice
    expect(conf.body.checkoutUrl).toBeUndefined();
  });

  it('4. handles duplicate webhook deliveries and out-of-order events without regressing paid state', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'everyday', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          { idempotencyKey: 'p3-dup-webhook-001' },
        ),
        env,
      )
    ).body;

    // Pay via dev sandbox payment endpoint
    const devPay = await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_DIAG}`,
        },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(devPay.res.status).toBe(200);
    expect(devPay.body.confirmation.paymentVerified).toBe(true);

    const webhookUrl = 'https://aom.example/api/webhooks/square';
    const rawWebhook = JSON.stringify({
      type: 'payment.updated',
      event_id: 'evt_dup_999',
      data: {
        type: 'payment',
        id: devPay.body.paymentId,
        object: {
          payment: {
            id: devPay.body.paymentId,
            order_id: created.squareOrderId,
            location_id: TEST_LOCATION,
            status: 'COMPLETED',
          },
        },
      },
    });
    const sig = await computeSquareWebhookSignature(rawWebhook, TEST_WEBHOOK_KEY, webhookUrl);

    const first = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SQUARE_WEBHOOK_SIGNATURE_HEADER]: sig },
        body: rawWebhook,
      },
      env,
    );
    expect(first.body.duplicate).toBe(false);

    // Duplicate delivery of evt_dup_999 -> deduplicated!
    const second = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SQUARE_WEBHOOK_SIGNATURE_HEADER]: sig },
        body: rawWebhook,
      },
      env,
    );
    expect(second.res.status).toBe(200);
    expect(second.body.duplicate).toBe(true);

    // Out-of-order late arrival of an earlier payment.created event -> still verified paid!
    const lateCreatedBody = JSON.stringify({
      type: 'payment.created',
      event_id: 'evt_early_000',
      data: {
        type: 'payment',
        id: devPay.body.paymentId,
        object: {
          payment: {
            id: devPay.body.paymentId,
            order_id: created.squareOrderId,
            location_id: TEST_LOCATION,
            status: 'PENDING',
          },
        },
      },
    });
    const lateSig = await computeSquareWebhookSignature(lateCreatedBody, TEST_WEBHOOK_KEY, webhookUrl);
    const lateRes = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SQUARE_WEBHOOK_SIGNATURE_HEADER]: lateSig },
        body: lateCreatedBody,
      },
      env,
    );
    expect(lateRes.res.status).toBe(200);
    expect(lateRes.body.paymentVerified).toBe(true);
    expect(lateRes.body.status).toBe('preparing');
  });

  it('5. rejects invalid or unsigned webhooks with 401', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const payload = JSON.stringify({ type: 'payment.updated', event_id: 'evt_bad_1' });

    const unsigned = await call(
      '/api/webhooks/square',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload },
      env,
    );
    expect(unsigned.res.status).toBe(401);
    expect(unsigned.body.error.code).toBe('invalid_webhook_signature');

    const forged = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SQUARE_WEBHOOK_SIGNATURE_HEADER]: 'forged_sig==' },
        body: payload,
      },
      env,
    );
    expect(forged.res.status).toBe(401);
  });

  it('6. handles declined cards without marking the order paid or releasing to kitchen, and allows retry', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'strawberry-cloud', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          { idempotencyKey: 'p3-decline-retry-001' },
        ),
        env,
      )
    ).body;

    // First attempt: card is declined (cnon:card-nonce-declined)
    const declined = await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-declined' }),
      },
      env,
    );
    expect(declined.res.status).toBe(422);
    expect(declined.body.code).toBe('payment_declined');
    expect(declined.body.squareCode).toBe('CARD_DECLINED');
    expect(declined.body.confirmation).toMatchObject({
      status: 'awaiting_payment',
      paymentVerified: false,
      kitchenEligible: false,
      lastPaymentStatus: 'FAILED',
      lastFailureReason: 'CARD_DECLINED',
      checkoutUrl: created.checkoutUrl, // customer can still pay on Square
    });
    expect(api.ordersById.get(created.squareOrderId)!.fulfillments![0].state).toBe('PROPOSED');

    // Second attempt: customer uses a valid card (cnon:card-nonce-ok) on the same order
    const succeeded = await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(succeeded.res.status).toBe(200);
    expect(succeeded.body.confirmation).toMatchObject({
      status: 'preparing',
      paymentVerified: true,
      kitchenEligible: true,
      lastPaymentStatus: 'COMPLETED',
    });
    expect(api.ordersById.get(created.squareOrderId)!.fulfillments![0].state).toBe('RESERVED');
  });

  it('7. supports Square Marketing coupon discounts during checkout and falls back if enable_coupon is unsupported', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'strawberry-cloud', qty: 2 }], // $14.00
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          { idempotencyKey: 'p3-coupon-redeem-001' },
        ),
        env,
      )
    ).body;
    expect(created.subtotal).toBe(1400);
    expect(created.total).toBe(1400);

    // Customer applies a $3.00 Square Marketing coupon on Square's hosted checkout page
    api.applyCouponToOrder(created.squareOrderId, 300);

    // Customer pays the discounted $11.00 total
    const paid = await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(paid.res.status).toBe(200);
    expect(paid.body.confirmation).toMatchObject({
      paymentVerified: true,
      subtotal: 1400,
      discount: 300,
      total: 1100,
      netAmountDue: 0,
    });

    // Fallback test: if a Square merchant account rejects checkout_options.enable_coupon,
    // createCheckoutSession retries cleanly without enable_coupon
    api.state.rejectEnableCoupon = true;
    const noCouponTier = await call(
      '/api/checkout',
      checkoutPost(
        {
          lines: [{ pid: 'everyday', qty: 1 }],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap' },
        },
        { idempotencyKey: 'p3-nocoupon-fallback-001' },
      ),
      env,
    );
    expect(noCouponTier.res.status).toBe(201);
    expect(noCouponTier.body.couponsSupported).toBe(false);
  });

  it('8. persists sessions in durable KV across isolate memory resets and recovers from Square when KV is cold', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const sharedKv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: sharedKv });
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'everyday', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          { idempotencyKey: 'p3-durable-kv-001' },
        ),
        env,
      )
    ).body;

    // Simulate landing on a brand-new Worker isolate (wipe in-memory maps, keeping sharedKv)
    clearCheckoutStore();

    // Idempotent retry on a new isolate still replays the existing session from durable KV!
    const replayed = await call(
      '/api/checkout',
      checkoutPost(
        {
          lines: [{ pid: 'everyday', qty: 1 }],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap' },
        },
        { idempotencyKey: 'p3-durable-kv-001' },
      ),
      env,
    );
    expect(replayed.res.status).toBe(200);
    expect(replayed.res.headers.get('X-Idempotent-Replay')).toBe('true');
    expect(replayed.body.squareOrderId).toBe(created.squareOrderId);

    // Now simulate cold KV (empty KV on another region before replication) — recovers from Square Order metadata!
    clearCheckoutStore();
    const coldEnv = devEnv({ CHECKOUT_STORE: fakeKvNamespace() });
    const recovered = await call(`/api/checkout/${created.orderNo}?token=${created.accessToken}`, {}, coldEnv);
    expect(recovered.res.status).toBe(200);
    expect(recovered.body.orderNo).toBe(created.orderNo);
    expect(recovered.body.squareOrderId).toBe(created.squareOrderId);
  });

  it('9. reconciles payment on redirect when webhook is delayed and tracks full staff POS fulfillment transitions', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'honey-glow', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          { idempotencyKey: 'p3-redirect-reconcile-001' },
        ),
        env,
      )
    ).body;

    // Customer pays on Square-hosted checkout, and browser redirects back BEFORE any webhook arrives
    await api.fetch('https://connect.squareupsandbox.com/v2/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_id: 'cnon:card-nonce-ok',
        idempotency_key: 'pay-redirect-1',
        amount_money: { amount: created.total, currency: 'USD' },
        order_id: created.squareOrderId,
        location_id: TEST_LOCATION,
      }),
    });

    // Confirmation page calls POST /api/checkout/:orderNo/reconcile
    const reconciled = await call(
      `/api/checkout/${created.orderNo}/reconcile`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Order-Token': created.accessToken },
        body: JSON.stringify({ token: created.accessToken }),
      },
      env,
    );
    expect(reconciled.res.status).toBe(200);
    expect(reconciled.body).toMatchObject({
      status: 'preparing',
      paymentVerified: true,
      kitchenEligible: true,
    });

    // Barista marks order Ready for Pickup (PREPARED) in Square POS
    const sqOrd = api.ordersById.get(created.squareOrderId)!;
    sqOrd.fulfillments![0].state = 'PREPARED';
    const ready = await call(`/api/checkout/${created.orderNo}?token=${created.accessToken}&reconcile=1`, {}, env);
    expect(ready.body.status).toBe('ready_for_pickup');

    // Barista marks order Completed in Square POS
    sqOrd.state = 'COMPLETED';
    sqOrd.fulfillments![0].state = 'COMPLETED';
    const done = await call(`/api/checkout/${created.orderNo}?token=${created.accessToken}&reconcile=1`, {}, env);
    expect(done.body.status).toBe('completed');
  });

  it('10. connects the frontend checkout client functions to the Phase 3 endpoints', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { worker } = setup({ fetch: api.fetch });
    const localFetch: typeof fetch = (input, init) => {
      const h = new Headers(init?.headers);
      h.set('X-Debug-Now', OPEN_NOW);
      return worker.fetch(new Request('https://aom.example' + String(input), { ...init, headers: h }), env);
    };

    const session = await createSquareCheckout(
      {
        lines: toOrderLines([{ pid: 'matcha-cheesecake', qty: 1, config: null }]),
        customer: { name: 'Elena Rostova', email: 'elena@example.com' },
        pickup: { mode: 'asap', locationId: 'blush' },
      },
      'client-p3-key-001',
      localFetch,
    );
    expect(session.checkoutUrl).toContain('https://square.link/u/');
    expect(session.paymentVerified).toBe(false);

    const beforePay = await fetchOrderConfirmation(session.orderNo, session.accessToken, { reconcile: true }, localFetch);
    expect(beforePay.paymentVerified).toBe(false);

    // Pay in Square
    await api.fetch('https://connect.squareupsandbox.com/v2/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_id: 'cnon:card-nonce-ok',
        idempotency_key: 'pay-client-1',
        amount_money: { amount: session.total, currency: 'USD' },
        order_id: session.squareOrderId,
        location_id: TEST_LOCATION,
      }),
    });

    const afterPay = await reconcileOrderPayment(session.orderNo, session.accessToken, localFetch);
    expect(afterPay.paymentVerified).toBe(true);
    const uiOrder = confirmationToOrder(afterPay, session.accessToken);
    expect(uiOrder).toMatchObject({
      no: session.orderNo,
      name: 'Elena',
      paymentVerified: true,
      status: 'preparing',
      locationName: 'The Blush House',
      totalStr: '$6.50',
    });
  });
});

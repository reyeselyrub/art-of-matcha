import { clearMenuCache } from '../../worker/catalog/menuService';
import { clearCheckoutStore } from '../../worker/checkout/store';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { clearNotificationStore, RESEND_API_URL } from '../../worker/notifications/service';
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
  TEST_WEBHOOK_KEY,
} from './helpers';

const OPEN_NOW = '2026-11-20T18:00:00.000Z'; // Friday 12:00 PM CST
const TEST_RESEND_KEY = 're_test_resend_api_key_0123456789abcdef';

const VALID_CUSTOMER = {
  name: 'Mia Chen',
  email: 'mia.chen@example.com',
  phone: '+1 (312) 555-0142',
  notes: 'Please use a paper straw',
};

function checkoutPost(body: unknown, idempotencyKey = `p4-${Math.random().toString(36).slice(2, 12)}`): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Debug-Now': OPEN_NOW,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
  };
}

describe('Phase 4: Transactional Pickup Notifications & Staff Fulfillment Workflow', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearRateLimits();
  });

  it('1. never sends an order confirmation or ready email for unpaid or declined orders', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap', locationId: 'blush' },
          },
          'p4-unpaid-no-email-001',
        ),
        env,
      )
    ).body;

    // Reconcile while still unpaid
    const unpaidConf = await call(`/api/checkout/${created.orderNo}?token=${created.accessToken}&reconcile=1`, {}, env);
    expect(unpaidConf.body.paymentVerified).toBe(false);
    expect(unpaidConf.body.notifications).toEqual({
      confirmationEmail: { status: 'none' },
      readyEmail: { status: 'none' },
    });

    // Declined card attempt
    await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-declined' }),
      },
      env,
    );

    const inspect = await call(
      `/api/dev/notifications/${created.orderNo}`,
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      env,
    );
    expect(inspect.res.status).toBe(200);
    expect(inspect.body.records.order_confirmed).toBeNull();
    expect(inspect.body.records.order_ready).toBeNull();
  });

  it('2. sends a branded confirmation email with all required fields once payment is verified, escaping HTML', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.0 });
    const env = devEnv({
      CAFE_LOCATIONS_JSON: JSON.stringify([
        {
          id: 'blush',
          name: 'The Blush House',
          area: 'Blossom District',
          operational: true,
          addressApproved: true,
          address: '100 Test Matcha Way, Chicago, IL 60601',
          googleMapsPlaceId: 'ChIJTestBlushPlaceId123',
        },
      ]),
    });
    const { call, logs } = setup({ fetch: api.fetch });

    const created = (
      await call(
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
            customer: {
              ...VALID_CUSTOMER,
              name: 'Mia <Chen>',
              notes: 'Less ice & <no script>',
            },
            pickup: { mode: 'asap', locationId: 'blush' },
          },
          'p4-confirmed-email-001',
        ),
        env,
      )
    ).body;

    // Verify payment completion
    const payRes = await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(payRes.res.status).toBe(200);
    expect(payRes.body.confirmation.paymentVerified).toBe(true);
    expect(payRes.body.confirmation.notifications.confirmationEmail.status).toBe('sent');
    expect(payRes.body.confirmation.notifications.readyEmail.status).toBe('none');

    // Inspect the rendered confirmation email in the Sandbox outbox
    const inspect = (
      await call(
        `/api/dev/notifications/${created.orderNo}`,
        { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
        env,
      )
    ).body;

    const outbox = inspect.outbox.order_confirmed;
    expect(outbox).toBeTruthy();
    expect(outbox.toMasked).toBe('m***@example.com');
    expect(outbox.replyTo).toBe('hello@artofmatcha.example');
    expect(outbox.rendered.subject).toContain(created.orderNo);

    // Check required email content (Step 2)
    const { html, text } = outbox.rendered;
    expect(html).toContain('Art of Matcha');
    expect(html).toContain('Mia &lt;Chen&gt;'); // HTML-escaped
    expect(html).toContain('Less ice &amp; &lt;no script&gt;'); // HTML-escaped
    expect(html).not.toContain('<no script>');
    expect(html).toContain(created.orderNo);
    expect(html).toContain('Strawberry Cloud Matcha');
    expect(html).toContain('Oat Milk · Light sweetness · + Extra Matcha Shot');
    expect(html).toContain('Matcha Melt Cookie');
    expect(html).toContain('$24.84'); // 2300 subtotal + 184 tax = 2484
    expect(html).toContain('The Blush House');
    expect(html).toContain('Blossom District');
    expect(html).toContain('https://www.google.com/maps/dir/?api=1&amp;destination=');
    expect(html).toContain('destination_place_id=ChIJTestBlushPlaceId123');
    expect(html).toContain('hello@artofmatcha.example');
    expect(text).toContain(created.orderNo);
    expect(text).toContain('Total Paid: $24.84 USD');

    // No raw customer email in logs
    expect(logs.join('\n').includes('mia.chen@example.com')).toBe(false);
  });

  it('3. guarantees idempotent confirmation email delivery across duplicate webhooks and cold KV resets', async () => {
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
          'p4-idem-email-001',
        ),
        env,
      )
    ).body;

    const paid = (
      await call(
        `/api/dev/checkout/${created.orderNo}/pay`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
          body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
        },
        env,
      )
    ).body;

    // Trigger reconciliation multiple times and even after wiping in-memory store
    clearNotificationStore();
    clearCheckoutStore();
    await call(`/api/checkout/${created.orderNo}/reconcile?token=${created.accessToken}`, { method: 'POST' }, env);

    // Even if KV is completely cold, Square Order metadata (`aom_notif_confirmed: sent:...`) prevents re-sending!
    clearNotificationStore();
    clearCheckoutStore();
    const coldEnv = devEnv({ CHECKOUT_STORE: fakeKvNamespace() });
    await call(`/api/checkout/${created.orderNo}/reconcile?token=${created.accessToken}`, { method: 'POST' }, coldEnv);

    const inspect = (
      await call(
        `/api/dev/notifications/${created.orderNo}`,
        { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
        env,
      )
    ).body;
    expect(inspect.records.order_confirmed.attempts).toBe(1);
    expect(inspect.records.order_confirmed.providerMessageId).toBe(
      paid.confirmation.notifications.confirmationEmail.providerMessageId,
    );
  });

  it('4. sends ready-for-pickup email ONLY after staff/POS marks the paid order PREPARED (never on a timer or when unpaid)', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const env = devEnv();
    const { call } = setup({ fetch: api.fetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'vanilla-cloud', qty: 1, config: { milk: 'oat', sweet: 'Regular' } }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap', locationId: 'greenhouse' },
          },
          'p4-staff-ready-001',
        ),
        env,
      )
    ).body;

    // Attempting to mark an UNPAID order as PREPARED is rejected with 422 payment_required!
    const prematureReady = await call(
      `/api/dev/checkout/${created.orderNo}/fulfillment`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ state: 'PREPARED' }),
      },
      env,
    );
    expect(prematureReady.res.status).toBe(422);
    expect(prematureReady.body.error.code).toBe('payment_required');

    // Now pay the order -> transitions to 'preparing' (RESERVED), sends confirmation email, NOT ready email
    await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );

    let inspect = (
      await call(
        `/api/dev/notifications/${created.orderNo}`,
        { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
        env,
      )
    ).body;
    expect(inspect.records.order_confirmed.status).toBe('sent');
    expect(inspect.records.order_ready).toBeNull();

    // Staff marks order Ready for Pickup (PREPARED) in Square POS / fulfillment endpoint
    const markedReady = await call(
      `/api/dev/checkout/${created.orderNo}/fulfillment`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ state: 'PREPARED' }),
      },
      env,
    );
    expect(markedReady.res.status).toBe(200);
    expect(markedReady.body.confirmation).toMatchObject({
      status: 'ready_for_pickup',
      paymentVerified: true,
      notifications: {
        confirmationEmail: { status: 'sent' },
        readyEmail: { status: 'sent' },
      },
    });

    inspect = (
      await call(
        `/api/dev/notifications/${created.orderNo}`,
        { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
        env,
      )
    ).body;
    expect(inspect.records.order_ready.status).toBe('sent');
    expect(inspect.records.order_ready.attempts).toBe(1);
    expect(inspect.outbox.order_ready.rendered.subject).toContain('Ready for Pickup');
    expect(inspect.outbox.order_ready.rendered.html).toContain('The Greenhouse');

    // Staff marks order Completed (COMPLETED) after customer picks up -> no duplicate ready email
    const markedDone = await call(
      `/api/dev/checkout/${created.orderNo}/fulfillment`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ state: 'COMPLETED' }),
      },
      env,
    );
    expect(markedDone.res.status).toBe(200);
    expect(markedDone.body.confirmation.status).toBe('completed');
    inspect = (
      await call(
        `/api/dev/notifications/${created.orderNo}`,
        { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
        env,
      )
    ).body;
    expect(inspect.records.order_ready.attempts).toBe(1);
  });

  it('5. sends via Resend API with Idempotency-Key, routes Sandbox recipients to delivered@resend.dev, and retries transient failures', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const resendCalls: { headers: Record<string, string>; body: any }[] = [];
    let resendFailCount = 1; // Fail the 1st call with 503, succeed on the 2nd!

    const combinedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === RESEND_API_URL) {
        const h = new Headers(init?.headers);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        resendCalls.push({ headers: Object.fromEntries(h.entries()), body });
        if (resendFailCount > 0) {
          resendFailCount--;
          return Response.json({ name: 'service_unavailable', message: 'Temporary Resend outage' }, { status: 503 });
        }
        return Response.json({ id: 're_msg_live_0001' }, { status: 200 });
      }
      return api.fetch(input, init);
    }) as typeof fetch;

    const env = devEnv({
      EMAIL_MODE: 'resend',
      RESEND_API_KEY: TEST_RESEND_KEY,
      EMAIL_FROM: 'Art of Matcha <orders@artofmatcha.example>',
    });
    const { call, logs } = setup({ fetch: combinedFetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'honey-glow', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          'p4-resend-retry-001',
        ),
        env,
      )
    ).body;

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
    expect(paid.body.confirmation.notifications.confirmationEmail).toMatchObject({
      status: 'sent',
      providerMessageId: 're_msg_live_0001',
    });

    // Attempt 1 failed with 503, Attempt 2 succeeded!
    expect(resendCalls).toHaveLength(2);
    expect(resendCalls[0].headers['idempotency-key']).toBe(`aom-email-${created.orderNo}-order_confirmed`);
    expect(resendCalls[1].headers['idempotency-key']).toBe(`aom-email-${created.orderNo}-order_confirmed`);
    // Sandbox safety guard: routed mia.chen@example.com to delivered@resend.dev!
    expect(resendCalls[1].body.to).toEqual(['delivered@resend.dev']);
    expect(resendCalls[1].body.from).toBe('Art of Matcha <orders@artofmatcha.example>');

    // Resend API key never leaked into logs
    expect(logs.join('\n').includes(TEST_RESEND_KEY)).toBe(false);
  });

  it('6. returns 503 on webhook when email provider is down so Square retries the webhook delivery cleanly', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    let resendDown = true;

    const combinedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === RESEND_API_URL) {
        if (resendDown) {
          return Response.json({ name: 'internal_error', message: 'Resend down' }, { status: 503 });
        }
        return Response.json({ id: 're_msg_webhook_recovered' }, { status: 200 });
      }
      return api.fetch(input, init);
    }) as typeof fetch;

    const env = devEnv({
      EMAIL_MODE: 'resend',
      RESEND_API_KEY: TEST_RESEND_KEY,
    });
    const { call } = setup({ fetch: combinedFetch });

    const created = (
      await call(
        '/api/checkout',
        checkoutPost(
          {
            lines: [{ pid: 'everyday', qty: 1 }],
            customer: VALID_CUSTOMER,
            pickup: { mode: 'asap' },
          },
          'p4-webhook-email-retry-001',
        ),
        env,
      )
    ).body;

    // Attach payment in fake Square
    const payRes = await api.fetch('https://connect.squareupsandbox.com/v2/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_id: 'cnon:card-nonce-ok',
        idempotency_key: 'pay-wh-retry',
        amount_money: { amount: created.total, currency: 'USD' },
        order_id: created.squareOrderId,
        location_id: TEST_LOCATION,
      }),
    });
    const { payment } = (await payRes.json()) as any;

    const webhookUrl = 'https://aom.example/api/webhooks/square';
    const rawWebhook = JSON.stringify({
      type: 'payment.updated',
      event_id: 'evt_email_retry_001',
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

    // 1st webhook delivery while Resend is down -> 503 so Square retries!
    const failWh = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SQUARE_WEBHOOK_SIGNATURE_HEADER]: sig },
        body: rawWebhook,
      },
      env,
    );
    expect(failWh.res.status).toBe(503);
    expect(failWh.body.error.code).toBe('notification_delivery_failed');

    // Resend recovers; Square retries the exact same event_id -> succeeds (200 OK) and sends email!
    resendDown = false;
    const retryWh = await call(
      '/api/webhooks/square',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SQUARE_WEBHOOK_SIGNATURE_HEADER]: sig },
        body: rawWebhook,
      },
      env,
    );
    expect(retryWh.res.status).toBe(200);
    expect(retryWh.body).toMatchObject({
      ok: true,
      eventId: 'evt_email_retry_001',
      duplicate: false,
      paymentVerified: true,
    });
  });
});

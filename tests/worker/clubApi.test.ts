import { clearMenuCache } from '../../worker/catalog/menuService';
import { clearCheckoutStore } from '../../worker/checkout/store';
import { clearClubStore } from '../../worker/club/store';
import { MATCHA_CLUB_GROUP_NAME, TURNSTILE_VERIFY_URL } from '../../worker/club/service';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { createWorker } from '../../worker/index';
import {
  clearNotificationStore,
  listPendingNotifications,
  RESEND_API_URL,
} from '../../worker/notifications/service';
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
  TEST_TOKEN,
  TEST_WEBHOOK_KEY,
} from './helpers';

const OPEN_NOW = '2026-11-20T18:00:00.000Z';
const TEST_RESEND_KEY = 're_test_resend_api_key_0123456789abcdef';
const TEST_AUDIENCE_ID = 'aud_matcha_club_test_123';
const TEST_TURNSTILE_SECRET = '0x4AAAAAA_test_turnstile_secret';

function clubPost(body: unknown, ip = '203.0.113.10'): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
      'X-Debug-Now': OPEN_NOW,
    },
    body: JSON.stringify(body),
  };
}

describe('Phase 5: Join the Club, Email Marketing, Compliance & Phase 4 Crash Recovery', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearClubStore();
    clearRateLimits();
  });

  it('1. registers a subscriber with explicit consent, syncs to Square Customer Group, persists in KV, and sends branded Welcome Email', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: kv, EMAIL_MODE: 'sandbox_sink' });
    const { call, logs } = setup({ fetch: api.fetch });

    const res = await call(
      '/api/club/subscribe',
      clubPost({
        email: '  Hana.Sato@Example.com ',
        firstName: 'Hana <script>alert(1)</script>',
        consent: true,
        source: 'club',
      }),
      env,
    );

    expect(res.res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.status).toBe('subscribed');
    expect(res.body.welcomeEmailStatus).toBe('sent');

    // Square Customer created + added to "The Matcha Club" group
    const customers = [...api.customersById.values()];
    expect(customers).toHaveLength(1);
    expect(customers[0].email_address).toBe('hana.sato@example.com');
    const groups = [...api.customerGroupsById.values()];
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe(MATCHA_CLUB_GROUP_NAME);
    expect(customers[0].group_ids).toContain(groups[0].id);

    // Durable across isolate restart (clearing memory cache still finds record in KV)
    clearClubStore();

    const outbox = await call(
      '/api/dev/club/outbox?email=hana.sato@example.com',
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      env,
    );
    expect(outbox.res.status).toBe(200);
    expect(outbox.body.subscriber.status).toBe('subscribed');
    expect(outbox.body.subscriber.marketingConsent).toBe(true);
    expect(outbox.body.subscriber.consentTimestamp).toBe(OPEN_NOW);
    expect(outbox.body.subscriber.consentSource).toBe('club');
    expect(outbox.body.subscriber.squareCustomerId).toBe(customers[0].id);
    expect(outbox.body.subscriber.squareGroupId).toBe(groups[0].id);

    // Branded welcome email contents + XSS escaping + CAN-SPAM footer + working unsubscribe link
    const welcome = outbox.body.welcomeOutbox;
    expect(welcome.subject).toBe('Welcome to The Matcha Club ♡');
    expect(welcome.html).toContain('Art of Matcha');
    expect(welcome.html).toContain('WINTERMATCHA10');
    expect(welcome.html).toContain('portfolio simulation only');
    expect(welcome.html).not.toContain('<script>');
    expect(welcome.html).toContain('&lt;script&gt;');
    expect(welcome.html).toContain('/api/club/unsubscribe?token=');
    expect(welcome.unsubscribeUrl).toContain('/api/club/unsubscribe?token=');
    expect(welcome.text).toContain('Unsubscribe anytime with one click:');
    expect(welcome.text).toContain('WINTERMATCHA10');
    expect(welcome.html).toContain('Art of Matcha Café');

    // Never log raw customer email or secret tokens
    const allLogs = JSON.stringify(logs);
    expect(allLogs).not.toContain('hana.sato@example.com');
    expect(allLogs).not.toContain(TEST_TOKEN);
  });

  it('2. supports optional first name (newsletter form) and enforces explicit consent, email validation, honeypot, Turnstile, and rate limits', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    let turnstileShouldPass = false;

    const customFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === TURNSTILE_VERIFY_URL) {
        return Response.json({ success: turnstileShouldPass });
      }
      return api.fetch(input, init);
    }) as typeof fetch;

    const env = devEnv({ CHECKOUT_STORE: kv });
    const { call } = setup({ fetch: customFetch });

    // Missing consent → 422
    const noConsent = await call(
      '/api/club/subscribe',
      clubPost({ email: 'a@example.com', consent: false, source: 'newsletter' }, '203.0.113.11'),
      env,
    );
    expect(noConsent.res.status).toBe(422);
    expect(noConsent.body.error.code).toBe('consent_required');

    // Invalid email → 422
    const badEmail = await call(
      '/api/club/subscribe',
      clubPost({ email: 'not-an-email', consent: true, source: 'newsletter' }, '203.0.113.12'),
      env,
    );
    expect(badEmail.res.status).toBe(422);
    expect(badEmail.body.error.code).toBe('invalid_email');

    // Honeypot filled → 400
    const bot = await call(
      '/api/club/subscribe',
      clubPost({ email: 'bot@example.com', consent: true, website: 'https://spam.invalid' }, '203.0.113.13'),
      env,
    );
    expect(bot.res.status).toBe(400);
    expect(bot.body.error.code).toBe('invalid_submission');

    // Valid newsletter signup with NO firstName → 201
    const okNl = await call(
      '/api/club/subscribe',
      clubPost({ email: 'minimal@example.com', consent: true, source: 'newsletter' }, '203.0.113.14'),
      env,
    );
    expect(okNl.res.status).toBe(201);
    expect(okNl.body.status).toBe('subscribed');

    // Turnstile configured: rejects when failing, passes when valid
    const envWithTurnstile = devEnv({ CHECKOUT_STORE: kv, TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET });
    const failedTs = await call(
      '/api/club/subscribe',
      clubPost({ email: 'ts@example.com', consent: true, turnstileToken: 'bad-tok' }, '203.0.113.15'),
      envWithTurnstile,
    );
    expect(failedTs.res.status).toBe(403);
    expect(failedTs.body.error.code).toBe('bot_verification_failed');

    turnstileShouldPass = true;
    const passedTs = await call(
      '/api/club/subscribe',
      clubPost({ email: 'ts@example.com', consent: true, turnstileToken: 'good-tok' }, '203.0.113.16'),
      envWithTurnstile,
    );
    expect(passedTs.res.status).toBe(201);

    // Rate limiting: 5 requests per 10 min per IP → 6th gets 429
    for (let i = 0; i < 5; i++) {
      await call(
        '/api/club/subscribe',
        clubPost({ email: `rl${i}@example.com`, consent: true }, '203.0.113.99'),
        env,
      );
    }
    const throttled = await call(
      '/api/club/subscribe',
      clubPost({ email: 'rl5@example.com', consent: true }, '203.0.113.99'),
      env,
    );
    expect(throttled.res.status).toBe(429);
    expect(throttled.res.headers.get('Retry-After')).toBeTruthy();
  });

  it('3. handles duplicate email signups idempotently without duplicate Square Customers or duplicate welcome emails', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    const resendCalls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];

    const customFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.resend.com/')) {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          hdrs[k.toLowerCase()] = v;
        });
        resendCalls.push({
          url,
          method: init?.method ?? 'GET',
          headers: hdrs,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return Response.json({ id: `re_id_${resendCalls.length}` });
      }
      return api.fetch(input, init);
    }) as typeof fetch;

    const env = devEnv({
      CHECKOUT_STORE: kv,
      EMAIL_MODE: 'resend',
      RESEND_API_KEY: TEST_RESEND_KEY,
      RESEND_AUDIENCE_ID: TEST_AUDIENCE_ID,
    });
    const { call } = setup({ fetch: customFetch });

    // First signup
    const first = await call(
      '/api/club/subscribe',
      clubPost({ email: 'Kenji@Example.com', firstName: 'Kenji', consent: true, source: 'club' }, '203.0.113.20'),
      env,
    );
    expect(first.res.status).toBe(201);
    expect(first.body.status).toBe('subscribed');

    // Duplicate signup (different casing/whitespace)
    const second = await call(
      '/api/club/subscribe',
      clubPost({ email: '  kenji@example.com ', firstName: 'Kenji', consent: true, source: 'newsletter' }, '203.0.113.21'),
      env,
    );
    expect(second.res.status).toBe(200);
    expect(second.body.status).toBe('already_subscribed');
    expect(second.body.welcomeEmailStatus).toBe('already_sent');

    // Only 1 Square Customer created
    expect(api.customersById.size).toBe(1);

    // Only 1 welcome email sent, with RFC 8058 headers + Sandbox delivered@resend.dev guard
    const emailSends = resendCalls.filter((c) => c.url === RESEND_API_URL);
    expect(emailSends).toHaveLength(1);
    expect(emailSends[0].body.to).toEqual(['delivered@resend.dev']); // Sandbox safety guard!
    expect(emailSends[0].headers['idempotency-key']).toMatch(/^aom-club-welcome-/);
    expect(emailSends[0].body.headers['List-Unsubscribe']).toMatch(/^<https?:\/\/.*\/api\/club\/unsubscribe\?token=/);
    expect(emailSends[0].body.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

    // Resend Audience contact synced once
    const audienceAdds = resendCalls.filter((c) => c.url.includes(`/audiences/${TEST_AUDIENCE_ID}/contacts`));
    expect(audienceAdds).toHaveLength(1);
    expect(audienceAdds[0].body.email).toBe('delivered@resend.dev');
  });

  it('4. unsubscribes via GET (HTML/JSON) and POST (RFC 8058), suppresses in KV, Square Group & Resend Audience, and prevents duplicate welcomes on re-subscribe', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    const resendCalls: { url: string; method: string; body: any }[] = [];

    const customFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.resend.com/')) {
        resendCalls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return Response.json({ id: `re_contact_${resendCalls.length}` });
      }
      return api.fetch(input, init);
    }) as typeof fetch;

    const env = devEnv({
      CHECKOUT_STORE: kv,
      EMAIL_MODE: 'resend',
      RESEND_API_KEY: TEST_RESEND_KEY,
      RESEND_AUDIENCE_ID: TEST_AUDIENCE_ID,
    });
    const { call } = setup({ fetch: customFetch });

    // Subscribe
    await call(
      '/api/club/subscribe',
      clubPost({ email: 'sara@example.com', firstName: 'Sara', consent: true, source: 'club' }, '203.0.113.30'),
      env,
    );

    // Extract unsubscribe URL from Resend List-Unsubscribe header
    const welcomeCall = resendCalls.find((c) => c.url === RESEND_API_URL)!;
    const unsubHeader: string = welcomeCall.body.headers['List-Unsubscribe'];
    const unsubUrl = unsubHeader.slice(1, -1); // strip < >
    const unsubPath = new URL(unsubUrl).pathname + new URL(unsubUrl).search;

    // Customer is currently in Square "The Matcha Club" group
    const customer = [...api.customersById.values()][0];
    const group = [...api.customerGroupsById.values()][0];
    expect(customer.group_ids).toContain(group.id);

    // Click unsubscribe link in browser → branded HTML confirmation
    const unsubHtml = await call(unsubPath, { headers: { Accept: 'text/html' } }, env);
    expect(unsubHtml.res.status).toBe(200);
    expect(unsubHtml.res.headers.get('Content-Type')).toContain('text/html');
    expect(unsubHtml.text).toContain('You Have Been Unsubscribed');

    // Removed from Square "The Matcha Club" group + Square note updated + Resend Audience suppressed
    expect(api.customersById.get(customer.id)?.group_ids).toEqual([]);
    expect(api.customersById.get(customer.id)?.note).toContain('Unsubscribed');
    const resendPatch = resendCalls.find((c) => c.method === 'PATCH' && c.url.includes('/contacts/'));
    expect(resendPatch).toBeTruthy();
    expect(resendPatch?.body).toEqual({ unsubscribed: true });

    // Second unsubscribe via RFC 8058 POST returns already_unsubscribed
    const rfc8058 = await call(
      unsubPath,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      },
      env,
    );
    expect(rfc8058.res.status).toBe(200);
    expect(rfc8058.body.status).toBe('already_unsubscribed');

    // Invalid token returns 404
    const invalidToken = await call(
      '/api/club/unsubscribe?token=invalid_bogus_token_123',
      { headers: { Accept: 'application/json' } },
      env,
    );
    expect(invalidToken.res.status).toBe(404);

    // Re-subscribe with explicit consent → status 'resubscribed', re-added to Square group, NO second welcome email
    const emailsBefore = resendCalls.filter((c) => c.url === RESEND_API_URL).length;
    const resub = await call(
      '/api/club/subscribe',
      clubPost({ email: 'sara@example.com', firstName: 'Sara', consent: true, source: 'club' }, '203.0.113.31'),
      env,
    );
    expect(resub.res.status).toBe(201);
    expect(resub.body.status).toBe('resubscribed');
    expect(resub.body.welcomeEmailStatus).toBe('already_sent');
    expect(resendCalls.filter((c) => c.url === RESEND_API_URL).length).toBe(emailsBefore);
    expect(api.customersById.get(customer.id)?.group_ids).toContain(group.id);
  });

  it('5. never exposes subscriber records publicly and never auto-subscribes checkout customers', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: kv });
    const { call } = setup({ fetch: api.fetch });

    // Place and pay for a checkout order
    const created = (
      await call(
        '/api/checkout',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Debug-Now': OPEN_NOW,
            'Idempotency-Key': 'p5-checkout-no-auto-sub',
          },
          body: JSON.stringify({
            lines: [{ pid: 'matcha-latte', qty: 1, config: { milk: 'oat', sweet: 'Regular', extras: {} } }],
            customer: {
              name: 'Order Only Customer',
              email: 'order-only@example.com',
              phone: '+1 (312) 555-0199',
            },
            pickup: { mode: 'asap', locationId: 'blush' },
          }),
        },
        env,
      )
    ).body;

    await call(
      `/api/dev/checkout/${created.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );

    // Summary shows 0 club subscribers — checkout customer was NOT auto-subscribed
    const summary = await call(
      '/api/dev/club/summary',
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      env,
    );
    expect(summary.res.status).toBe(200);
    expect(summary.body.stats.totalRecords).toBe(0);
    expect(summary.body.stats.activeSubscribers).toBe(0);

    // Dev club endpoints return 404 in production
    const prodLike = devEnv({ APP_ENV: 'production', CHECKOUT_STORE: kv });
    const prodSummary = await call(
      '/api/dev/club/summary',
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      prodLike,
    );
    expect(prodSummary.res.status).toBe(404);
    const prodOutbox = await call(
      '/api/dev/club/outbox?email=order-only@example.com',
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      prodLike,
    );
    expect(prodOutbox.res.status).toBe(404);
  });

  it('6. Phase 4 crash recovery (Step 7): active claiming lease returns pending + webhook 503 (never falsely marks sent), expired lease safely takes over, and scheduled drain recovers failed deliveries', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const kv = fakeKvNamespace();
    let resendStatus = 503;
    const resendIdempotencyKeys: string[] = [];

    const customFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === RESEND_API_URL) {
        const idem = new Headers(init?.headers).get('Idempotency-Key') ?? '';
        resendIdempotencyKeys.push(idem);
        if (resendStatus !== 200) {
          return Response.json({ message: 'Service temporarily unavailable' }, { status: resendStatus });
        }
        return Response.json({ id: `re_recovered_${resendIdempotencyKeys.length}` });
      }
      return api.fetch(input, init);
    }) as typeof fetch;

    const env = devEnv({
      CHECKOUT_STORE: kv,
      EMAIL_MODE: 'resend',
      RESEND_API_KEY: TEST_RESEND_KEY,
    });
    const worker = createWorker({ fetch: customFetch });
    const callWorker = async (path: string, init: RequestInit = {}) => {
      const res = await worker.fetch(new Request(`https://artofmatcha.test${path}`, init), env);
      const text = await res.text();
      return { status: res.status, body: JSON.parse(text) };
    };

    // Create checkout order & pay it (while Resend is returning 503)
    const created = (
      await callWorker('/api/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Debug-Now': OPEN_NOW,
          'Idempotency-Key': 'p5-crash-recovery-001',
        },
        body: JSON.stringify({
          lines: [{ pid: 'strawberry-cloud', qty: 1, config: { milk: 'oat', sweet: 'Light', extras: {} } }],
          customer: { name: 'Crash Test', email: 'crash@example.com', phone: '+1 (312) 555-0155' },
          pickup: { mode: 'asap', locationId: 'blush' },
        }),
      })
    ).body;

    // Pay via dev endpoint (Resend returns 503 → claim released to failed:<ts>, enqueued in pending queue)
    await callWorker(`/api/dev/checkout/${created.orderNo}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
      body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
    });

    const sqOrder = api.ordersById.get(created.squareOrderId)!;
    // Claim must be released to `failed:<ts>`, NOT stuck at `claiming` and NOT falsely marked `sent`
    expect(sqOrder.metadata?.aom_notif_confirmed).toMatch(/^failed:\d+$/);
    expect(await listPendingNotifications(kv)).toHaveLength(1);

    // Simulate Case A: Another isolate currently holds an ACTIVE lease (`claiming:<now>`)
    sqOrder.metadata = {
      ...sqOrder.metadata,
      aom_notif_confirmed: `claiming:${Date.now()}`,
    };
    const webhookUrl = 'https://artofmatcha.test/api/webhooks/square';
    const webhookPayload = JSON.stringify({
      event_id: 'evt_crash_active_lease_001',
      type: 'payment.updated',
      data: {
        type: 'payment',
        id: 'PAY_TEST_1',
        object: { payment: { id: 'PAY_TEST_1', order_id: created.squareOrderId, status: 'COMPLETED' } },
      },
    });
    const sig = await computeSquareWebhookSignature(webhookPayload, TEST_WEBHOOK_KEY, webhookUrl);
    const activeLeaseRes = await callWorker('/api/webhooks/square', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [SQUARE_WEBHOOK_SIGNATURE_HEADER]: sig,
      },
      body: webhookPayload,
    });
    // Must return 503 so Square retries — NEVER falsely mark sent!
    expect(activeLeaseRes.status).toBe(503);

    // Simulate Case B: Isolate CRASHED after claiming 60 seconds ago (`claiming:<now - 60_000>`)
    sqOrder.metadata = {
      ...sqOrder.metadata,
      aom_notif_confirmed: `claiming:${Date.now() - 60_000}`,
    };
    // Resend recovers now; scheduled cron drain runs and takes over the expired lease!
    resendStatus = 200;
    await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: Date.now() }, env);

    const latestSqOrder = api.ordersById.get(created.squareOrderId)!;
    // Email was recovered with identical deterministic Idempotency-Key and marked sent
    expect(latestSqOrder.metadata?.aom_notif_confirmed).toMatch(/^sent:/);
    expect(await listPendingNotifications(kv)).toHaveLength(0);
    expect(resendIdempotencyKeys.length).toBeGreaterThanOrEqual(2);
    expect(new Set(resendIdempotencyKeys).size).toBe(1); // Exact same deterministic Idempotency-Key!
    expect(resendIdempotencyKeys[0]).toBe(`aom-email-${created.orderNo}-order_confirmed`);
  });
});

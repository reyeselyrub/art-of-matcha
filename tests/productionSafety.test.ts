import { findProduct } from '../src/data/catalog';
import { totalsOf } from '../src/domain/money';
import {
  executeCheckoutSubmission,
  type CheckoutSubmissionInput,
} from '../src/pages/checkout/checkoutFlow';
import { resolveOrderPageState } from '../src/pages/order/orderVerification';
import {
  confirmationToOrder,
  createSquareCheckout,
  fetchOrderConfirmation,
  OrderApiError,
  type Order,
  type OrderService,
} from '../src/services/orderService';
import type { ResolvedLine } from '../src/store/cart';
import {
  demoModeStore,
  detectDemoMode,
  resetDemoModeForTest,
  setPublicDemoMode,
} from '../src/store/demoMode';
import { clearMenuCache } from '../worker/catalog/menuService';
import { clearCheckoutStore } from '../worker/checkout/store';
import { loadConfig } from '../worker/env';
import { clearRateLimits } from '../worker/http/rateLimit';
import { clearNotificationStore } from '../worker/notifications/service';
import { clearIdempotencyLedger } from '../worker/orders/idempotency';
import {
  assertStandardBuildEnv,
  bundleHasDemoModeBakedIn,
  inspectWranglerDemoConfig,
  // @ts-expect-error — ESM helper script without .d.ts
} from '../scripts/verify-build-mode.mjs';
import { fakeSquareApi, importedCatalog } from './worker/catalogHelpers';
import { devEnv, fakeKvNamespace, setup, TEST_DIAG } from './worker/helpers';

const OPEN_NOW = '2026-11-20T18:00:00.000Z';

function sampleLine(): ResolvedLine {
  const product = findProduct('strawberry-cloud')!;
  return {
    key: 'strawberry-cloud|whole|Regular|',
    pid: product.id,
    qty: 1,
    config: { pid: product.id, milk: 'whole', sweet: 'Regular', extras: {} },
    product,
    name: product.name,
    opts: 'Whole Milk',
    unit: product.price,
    lineTotal: product.price,
  };
}

function baseInput(overrides: Partial<CheckoutSubmissionInput> = {}): CheckoutSubmissionInput {
  const line = sampleLine();
  const displayTotals = totalsOf(line.lineTotal);
  return {
    publicDemoMode: false,
    fields: {
      name: 'Maya Chen',
      email: 'maya@example.com',
      phone: '',
      time: 'asap',
      notes: '',
    },
    lines: [line],
    displayTotals,
    authoritativeSubtotal: displayTotals.subtotal,
    displayTimeLabel: 'As soon as possible (~15 min)',
    pickup: { mode: 'asap', locationId: 'blush' },
    locationName: 'The Blush House',
    locationArea: 'Fictional Blossom District, Dallas, TX',
    idempotencyKey: 'prod-safety-key-001',
    ...overrides,
  };
}

describe('Production Safety: No Silent Demo Fallback, Backend-Only Payment Proof & Build Guards', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearCheckoutStore();
    clearNotificationStore();
    clearRateLimits();
    resetDemoModeForTest();
  });

  it('1. API 404 on POST /api/checkout returns an accurate error — NEVER falls back to MockOrderService, NEVER clears basket', async () => {
    let demoServiceCalled = false;
    let basketCleared = false;
    let orderSaved: Order | null = null;

    const forbiddenDemoService: OrderService = {
      submit: async () => {
        demoServiceCalled = true;
        throw new Error('MockOrderService must NEVER be called when publicDemoMode is false!');
      },
    };

    const fetch404: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const result = await executeCheckoutSubmission(baseInput({ publicDemoMode: false }), {
      createCheckout: (req, key) => createSquareCheckout(req, key, fetch404),
      demoOrderService: forbiddenDemoService,
      savePending: () => {
        throw new Error('Must not save pending session on 404');
      },
      saveOrder: (o) => {
        orderSaved = o;
      },
      clearBasket: () => {
        basketCleared = true;
      },
    });

    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.message).toContain('404');
      expect(result.message).toContain('basket has been saved');
    }
    expect(demoServiceCalled).toBe(false);
    expect(basketCleared).toBe(false);
    expect(orderSaved).toBeNull();
  });

  it('2. Network disconnect (network_error) on POST /api/checkout returns connection error — NEVER creates demo order or clears basket', async () => {
    let demoServiceCalled = false;
    let basketCleared = false;
    let orderSaved: Order | null = null;

    const fetchDisconnect: typeof fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    const result = await executeCheckoutSubmission(baseInput({ publicDemoMode: false }), {
      createCheckout: (req, key) => createSquareCheckout(req, key, fetchDisconnect),
      demoOrderService: {
        submit: async () => {
          demoServiceCalled = true;
          throw new Error('MockOrderService must NEVER run on network disconnect!');
        },
      },
      saveOrder: (o) => {
        orderSaved = o;
      },
      clearBasket: () => {
        basketCleared = true;
      },
    });

    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.message.toLowerCase()).toContain('unable to reach');
      expect(result.message).toContain('basket has been saved');
    }
    expect(demoServiceCalled).toBe(false);
    expect(basketCleared).toBe(false);
    expect(orderSaved).toBeNull();
  });

  it('3. Server failure (500 / 503) on POST /api/checkout surfaces API error cleanly with zero demo fallback', async () => {
    let demoServiceCalled = false;
    let basketCleared = false;

    const result = await executeCheckoutSubmission(baseInput({ publicDemoMode: false }), {
      createCheckout: async () => {
        throw new OrderApiError(503, 'square_unavailable', 'Square checkout is temporarily unavailable.');
      },
      demoOrderService: {
        submit: async () => {
          demoServiceCalled = true;
          throw new Error('Should never run');
        },
      },
      clearBasket: () => {
        basketCleared = true;
      },
    });

    expect(result).toEqual({
      kind: 'error',
      message: 'Square checkout is temporarily unavailable.',
    });
    expect(demoServiceCalled).toBe(false);
    expect(basketCleared).toBe(false);
  });

  it('4. Declined Square payment, duplicate submissions, and valid payment confirmation are strictly enforced end-to-end', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.0 });
    const kv = fakeKvNamespace();
    const env = devEnv({ CHECKOUT_STORE: kv });
    const { worker, call } = setup({ fetch: api.fetch });

    const workerFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      headers.set('X-Debug-Now', OPEN_NOW);
      return worker.fetch(new Request(new URL(url, 'http://127.0.0.1:8787').toString(), { ...init, headers }), env);
    }) as typeof fetch;

    let basketCleared = false;
    let savedOrder: Order | null = null;
    const dupKey = 'prod-safety-idem-dup-001';

    // Duplicate checkout submission with identical Idempotency-Key returns same order & checkoutUrl
    const first = await executeCheckoutSubmission(baseInput({ idempotencyKey: dupKey }), {
      createCheckout: (req, key) => createSquareCheckout(req, key, workerFetch),
      savePending: () => {},
      saveOrder: (o) => {
        savedOrder = o;
      },
      clearBasket: () => {
        basketCleared = true;
      },
    });
    const second = await executeCheckoutSubmission(baseInput({ idempotencyKey: dupKey }), {
      createCheckout: (req, key) => createSquareCheckout(req, key, workerFetch),
      savePending: () => {},
      saveOrder: () => {},
      clearBasket: () => {
        basketCleared = true;
      },
    });

    expect(first.kind).toBe('redirect');
    expect(second.kind).toBe('redirect');
    if (first.kind !== 'redirect' || second.kind !== 'redirect') throw new Error('Expected redirect');
    expect(first.orderNo).toBe(second.orderNo);
    expect(first.checkoutUrl).toBe(second.checkoutUrl);
    // Basket must NOT be cleared before payment is verified
    expect(basketCleared).toBe(false);
    expect(savedOrder).not.toBeNull();
    expect(savedOrder!.paymentVerified).toBe(false);
    expect(savedOrder!.isDemo).toBe(false);

    // Unsuccessful (declined) Square payment keeps order unverified
    const declined = await call(
      `/api/dev/checkout/${first.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-declined' }),
      },
      env,
    );
    expect(declined.res.status).toBe(422);
    expect(declined.body.confirmation.paymentVerified).toBe(false);

    const confAfterDecline = await fetchOrderConfirmation(first.orderNo, first.accessToken, { reconcile: true }, workerFetch);
    expect(confAfterDecline.paymentVerified).toBe(false);
    expect(confAfterDecline.lastPaymentStatus).toBe('FAILED');
    const viewDeclined = resolveOrderPageState({
      orderNo: first.orderNo,
      cachedOrder: savedOrder,
      backendOrder: confirmationToOrder(confAfterDecline, first.accessToken),
      publicDemoMode: false,
      verifying: false,
      hasToken: true,
    });
    expect(viewDeclined.mode).toBe('awaiting_payment');

    // Valid Square payment succeeds -> backend verifies -> OrderPage unlocks verified_paid
    const paid = await call(
      `/api/dev/checkout/${first.orderNo}/pay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DIAG}` },
        body: JSON.stringify({ sourceId: 'cnon:card-nonce-ok' }),
      },
      env,
    );
    expect(paid.res.status).toBe(200);

    const confAfterPay = await fetchOrderConfirmation(first.orderNo, first.accessToken, { reconcile: true }, workerFetch);
    expect(confAfterPay.paymentVerified).toBe(true);
    const viewPaid = resolveOrderPageState({
      orderNo: first.orderNo,
      cachedOrder: savedOrder,
      backendOrder: confirmationToOrder(confAfterPay, first.accessToken),
      publicDemoMode: false,
      verifying: false,
      hasToken: true,
    });
    expect(viewPaid.mode).toBe('verified_paid');
    expect(viewPaid.displayOrder?.paymentVerified).toBe(true);
  });

  it('5. OrderPage NEVER trusts tampered frontend isDemo or paymentVerified flags when publicDemoMode is false', () => {
    const forgedDemoOrder: Order = {
      no: 'AOM-DEMO-9999',
      name: 'Spoofed',
      time: 'asap',
      items: [],
      totalStr: '$7.00',
      createdAt: new Date().toISOString(),
      isDemo: true,
      paymentVerified: true,
    };
    // Forged demo order in sessionStorage when NOT in public demo mode -> refused (not_found)
    const refusedDemo = resolveOrderPageState({
      orderNo: 'AOM-DEMO-9999',
      cachedOrder: forgedDemoOrder,
      backendOrder: null,
      publicDemoMode: false,
      verifying: false,
      hasToken: false,
    });
    expect(refusedDemo.mode).toBe('not_found');

    // Forged real order with paymentVerified: true in sessionStorage but NO backend verification -> NEVER verified_paid
    const forgedPaidOrder: Order = {
      no: 'AOM-261122-FAKE1234',
      name: 'Spoofed',
      time: 'asap',
      items: [],
      totalStr: '$7.00',
      createdAt: new Date().toISOString(),
      isDemo: false,
      paymentVerified: true,
    };
    const refusedPaidNoToken = resolveOrderPageState({
      orderNo: 'AOM-261122-FAKE1234',
      cachedOrder: forgedPaidOrder,
      backendOrder: null,
      publicDemoMode: false,
      verifying: false,
      hasToken: false,
    });
    expect(refusedPaidNoToken.mode).toBe('not_found');

    const downgradedWithToken = resolveOrderPageState({
      orderNo: 'AOM-261122-FAKE1234',
      cachedOrder: forgedPaidOrder,
      backendOrder: null,
      publicDemoMode: false,
      verifying: false,
      hasToken: true,
    });
    expect(downgradedWithToken.mode).toBe('awaiting_payment');
    expect(downgradedWithToken.displayOrder?.paymentVerified).toBe(false);
  });

  it('6. Demo checkout activates ONLY when publicDemoMode is explicitly enabled and never claims paymentVerified: true', async () => {
    const savedOrders: Order[] = [];
    let basketCleared = false;

    const result = await executeCheckoutSubmission(baseInput({ publicDemoMode: true }), {
      demoOrderService: {
        submit: async () => ({
          no: 'AOM-DEMO-4242',
          name: 'Maya',
          time: 'as soon as possible',
          items: [{ qty: 1, name: 'Strawberry Cloud Matcha', opts: 'Whole Milk', lineStr: '$7.00' }],
          totalStr: '$7.00',
          createdAt: new Date().toISOString(),
        }),
      },
      saveOrder: (o) => {
        savedOrders.push(o);
      },
      clearBasket: () => {
        basketCleared = true;
      },
    });

    expect(result).toEqual({ kind: 'demo_confirmed', orderNo: 'AOM-DEMO-4242' });
    expect(basketCleared).toBe(true);
    expect(savedOrders).toHaveLength(1);
    const savedDemo = savedOrders[0];
    expect(savedDemo.isDemo).toBe(true);
    expect(savedDemo.paymentVerified).toBe(false);

    const viewDemo = resolveOrderPageState({
      orderNo: 'AOM-DEMO-4242',
      cachedOrder: savedDemo,
      backendOrder: null,
      publicDemoMode: true,
      verifying: false,
      hasToken: false,
    });
    expect(viewDemo.mode).toBe('demo_preview');
  });

  it('7. Production settings fail closed: missing/false PUBLIC_DEMO_MODE, live Square override block, failed /api/health, and build safeguards', async () => {
    // Missing, empty, false, 1, yes all fail closed to publicDemoMode: false
    for (const val of [undefined, '', 'false', 'FALSE', '0', '1', 'yes']) {
      const cfg = loadConfig({ APP_ENV: 'production', SQUARE_ENVIRONMENT: 'production', PUBLIC_DEMO_MODE: val });
      expect(cfg.publicDemoMode).toBe(false);
    }

    // Even if someone accidentally sets PUBLIC_DEMO_MODE=true on a live SQUARE_ENVIRONMENT=production Worker, it is blocked!
    const hijackedProd = loadConfig({
      APP_ENV: 'production',
      SQUARE_ENVIRONMENT: 'production',
      PUBLIC_DEMO_MODE: 'true',
    });
    expect(hijackedProd.publicDemoMode).toBe(false);
    expect(hijackedProd.issues.some((i) => i.key === 'PUBLIC_DEMO_MODE' && i.problem === 'not_allowed')).toBe(true);

    // Failed /api/health request NEVER activates demo mode on the frontend
    resetDemoModeForTest();
    await detectDemoMode((async () => new Response('Server Error', { status: 500 })) as typeof fetch);
    expect(demoModeStore.get()).toEqual({ active: false, checked: true });

    resetDemoModeForTest();
    await detectDemoMode((async () => {
      throw new TypeError('offline');
    }) as typeof fetch);
    expect(demoModeStore.get()).toEqual({ active: false, checked: true });

    // Backend /api/health returning publicDemoMode: false overrides a stale active: true flag
    setPublicDemoMode(true);
    demoModeStore.set({ active: true, checked: false });
    await detectDemoMode((async () =>
      new Response(JSON.stringify({ status: 'ok', publicDemoMode: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch);
    expect(demoModeStore.get()).toEqual({ active: false, checked: true });

    // Build & deployment safeguards
    expect(assertStandardBuildEnv({})).toHaveLength(0);
    expect(assertStandardBuildEnv({ VITE_PUBLIC_DEMO_MODE: 'true' }).length).toBeGreaterThan(0);
    expect(assertStandardBuildEnv({ PUBLIC_DEMO_MODE: 'true' }).length).toBeGreaterThan(0);
    expect(bundleHasDemoModeBakedIn('const e={VITE_PUBLIC_DEMO_MODE:"true"}')).toBe(true);
    expect(bundleHasDemoModeBakedIn('const li={},Gu=String(li?.VITE_PUBLIC_DEMO_MODE??"")==="true"')).toBe(false);

    const wr = inspectWranglerDemoConfig();
    expect(wr.defaultDemo).toBe(false);
    expect(wr.prodDemo).toBe(false);
    expect(wr.prodSquare).toBe('production');
    expect(wr.demoEnvDemo).toBe(true);
    expect(wr.demoEnvSquare).toBe('sandbox');
  });
});

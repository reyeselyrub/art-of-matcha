import {
  ApiOrderService,
  fetchOrderStatus,
  fetchPickupConfig,
  OrderApiError,
  submitPickupOrder,
  toOrderLines,
} from '../../src/services/orderService';
import { clearMenuCache, getMenu } from '../../worker/catalog/menuService';
import { loadConfig } from '../../worker/env';
import { clearRateLimits } from '../../worker/http/rateLimit';
import { clearIdempotencyLedger } from '../../worker/orders/idempotency';
import { fakeSquareApi, importedCatalog, item, modifier } from './catalogHelpers';
import { devEnv, setup, TEST_DIAG, TEST_LOCATION, TEST_TOKEN } from './helpers';

// Friday 2026-11-20 at 12:00 PM CST (18:00 UTC) — within Blush House 07:00–19:00 CST hours
const OPEN_NOW = '2026-11-20T18:00:00.000Z';
const SCHEDULED_VALID = '2026-11-20T19:00:00.000Z'; // 1:00 PM CST (60 min notice)

const VALID_CUSTOMER = {
  name: 'Mia Chen',
  email: 'mia.chen@example.com',
  phone: '+1 (312) 555-0142',
  notes: 'Extra ice please',
};

function orderPost(
  body: unknown,
  opts: { idempotencyKey?: string; now?: string; ip?: string; headers?: Record<string, string> } = {},
): RequestInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Debug-Now': opts.now ?? OPEN_NOW,
    ...(opts.idempotencyKey !== undefined ? { 'Idempotency-Key': opts.idempotencyKey } : { 'Idempotency-Key': `idem-${Math.random().toString(36).slice(2, 12)}` }),
    ...(opts.ip ? { 'CF-Connecting-IP': opts.ip } : {}),
    ...(opts.headers ?? {}),
  };
  return {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

describe('Phase 2B: Order & Pickup Management API (POST /api/orders, GET /api/pickup/config, GET /api/orders/:id)', () => {
  beforeEach(() => {
    clearMenuCache();
    clearIdempotencyLedger();
    clearRateLimits();
  });

  it('1. creates a standard drink order with Square catalog variation and default modifiers', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call, logs } = setup({ fetch: api.fetch });

    const { res, body, text } = await call(
      '/api/orders',
      orderPost(
        {
          lines: [{ pid: 'everyday', qty: 1 }],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap' },
        },
        { idempotencyKey: 'test-standard-drink-001' },
      ),
    );

    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      status: 'awaiting_payment',
      environment: 'sandbox',
      locationId: TEST_LOCATION,
      currency: 'USD',
      subtotal: 650,
      tax: 0,
      discount: 0,
      total: 650,
      netAmountDue: 650,
      lifecycle: {
        appState: 'awaiting_payment',
        squareOrderState: 'OPEN',
        squareFulfillmentState: 'PROPOSED',
        paymentVerified: false,
        kitchenEligible: false,
      },
      pickup: {
        locationId: TEST_LOCATION,
        mode: 'asap',
        pickupAt: '2026-11-20T18:15:00.000Z',
        prepTimeMinutes: 15,
        prepTimeDuration: 'PT15M',
        recipientName: 'Mia',
      },
    });
    expect(body.orderNo).toMatch(/^AOM-\d{6}-[A-F0-9]{8}$/);
    expect(body.squareOrderId).toBe('SQ_ORDER_0001');
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]).toMatchObject({
      pid: 'everyday',
      name: 'The Everyday Matcha',
      variationId: 'regular',
      squareVariationId: 'SQ_VARIATION_EVERYDAY_REGULAR',
      qty: 1,
      unitPrice: 650,
      lineTotal: 650,
    });
    expect(body.lines[0].modifiers.map((m: any) => [m.kind, m.optionId, m.squareModifierId])).toEqual([
      ['milk', 'whole', 'SQ_MILK_WHOLE_BASE_WHOLE'],
      ['sweetness', 'Regular', 'SQ_SWEET_REGULAR'],
    ]);

    // Verify exact Square POST /v2/orders payload
    const sqOrderCall = api.calls.find((c) => c.method === 'POST' && c.path === '/v2/orders')!;
    expect(sqOrderCall).toBeTruthy();
    expect(sqOrderCall.body.order).toMatchObject({
      location_id: TEST_LOCATION,
      reference_id: body.orderNo,
      state: 'OPEN',
      pricing_options: { auto_apply_taxes: true },
      line_items: [
        {
          catalog_object_id: 'SQ_VARIATION_EVERYDAY_REGULAR',
          quantity: '1',
          modifiers: [
            { catalog_object_id: 'SQ_MILK_WHOLE_BASE_WHOLE' },
            { catalog_object_id: 'SQ_SWEET_REGULAR' },
          ],
        },
      ],
      fulfillments: [
        {
          type: 'PICKUP',
          state: 'PROPOSED',
          pickup_details: {
            recipient: {
              display_name: 'Mia Chen',
              email_address: 'mia.chen@example.com',
              phone_number: '+1 (312) 555-0142',
            },
            schedule_type: 'ASAP',
            pickup_at: '2026-11-20T18:15:00.000Z',
            prep_time_duration: 'PT15M',
            note: 'Extra ice please',
          },
        },
      ],
    });

    // Security: no token or customer PII in logs
    const allLogs = logs.join('\n');
    expect(allLogs.includes(TEST_TOKEN)).toBe(false);
    expect(allLogs.includes('mia.chen@example.com')).toBe(false);
    expect(allLogs.includes('555-0142')).toBe(false);
    expect(allLogs.includes('Mia Chen')).toBe(false);
    expect(allLogs.includes('Extra ice please')).toBe(false);
    expect(text.includes(TEST_TOKEN)).toBe(false);
  });

  it('2. creates an order with multiple products (customized drinks + pastries) and applies taxes when configured', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), taxPercentage: 8.25 });
    const { call } = setup({ fetch: api.fetch });

    const { res, body } = await call(
      '/api/orders',
      orderPost(
        {
          lines: [
            {
              pid: 'strawberry-cloud',
              qty: 2,
              config: { milk: 'oat', sweet: 'Light', extras: { shot: true } },
            },
            {
              pid: 'melt-cookie',
              qty: 3,
              config: null,
            },
            {
              pid: 'matcha-cheesecake',
              qty: 1,
              config: null,
            },
          ],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'scheduled', pickupAt: SCHEDULED_VALID },
        },
        { idempotencyKey: 'test-multi-products-002' },
      ),
    );

    expect(res.status).toBe(201);
    // Strawberry Cloud: (700 + 75 oat + 150 shot) * 2 = 1850
    // Melt Cookie: 450 * 3 = 1350
    // Matcha Cheesecake: 650 * 1 = 650
    // Subtotal = 1850 + 1350 + 650 = 3850
    expect(body.subtotal).toBe(3850);
    expect(body.tax).toBeGreaterThan(0);
    expect(body.total).toBe(body.subtotal + body.tax);
    expect(body.lines).toHaveLength(3);
    // 6 items total (> 4 threshold) -> prep time scales from 15 + 5 = 20 minutes (PT20M)
    expect(body.pickup).toMatchObject({
      mode: 'scheduled',
      pickupAt: SCHEDULED_VALID,
      prepTimeMinutes: 20,
      prepTimeDuration: 'PT20M',
    });
  });

  it('3. handles milk modifications across whole-base, oat-base, and coconut-base drinks', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    const { res, body } = await call(
      '/api/orders',
      orderPost({
        lines: [
          // Whole-base drink with Almond milk (+$0.75)
          { pid: 'blueberry-dream', qty: 1, config: { milk: 'almond', sweet: 'Regular' } },
          // Oat-base drink with its recipe Oat milk ($0.00)
          { pid: 'vanilla-cloud', qty: 1, config: { milk: 'oat', sweet: 'Regular' } },
          // Oat-base drink with Whole milk ($0.00)
          { pid: 'vanilla-cloud', qty: 1, config: { milk: 'whole', sweet: 'Regular' } },
          // Coconut-base drink with Oat milk (+$0.75)
          { pid: 'coconut-kiss', qty: 1, config: { milk: 'oat', sweet: 'Regular' } },
        ],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );

    expect(res.status).toBe(201);
    expect(body.lines.map((l: any) => [l.pid, l.unitPrice, l.modifiers[0].squareModifierId])).toEqual([
      ['blueberry-dream', 775 + 75, 'SQ_MILK_WHOLE_BASE_ALMOND'],
      ['vanilla-cloud', 750, 'SQ_MILK_OAT_BASE_OAT'],
      ['vanilla-cloud', 750, 'SQ_MILK_OAT_BASE_WHOLE'],
      ['coconut-kiss', 750 + 75, 'SQ_MILK_COCONUT_BASE_OAT'],
    ]);
  });

  it('4. maps all sweetness options to their Square catalog modifiers', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    const { res, body } = await call(
      '/api/orders',
      orderPost({
        lines: [
          { pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Unsweetened' } },
          { pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Light' } },
          { pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Regular' } },
          { pid: 'everyday', qty: 1, config: { milk: 'whole', sweet: 'Extra Sweet' } },
        ],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );

    expect(res.status).toBe(201);
    expect(body.lines.map((l: any) => l.modifiers.find((m: any) => m.kind === 'sweetness').squareModifierId)).toEqual([
      'SQ_SWEET_UNSWEETENED',
      'SQ_SWEET_LIGHT',
      'SQ_SWEET_REGULAR',
      'SQ_SWEET_EXTRA_SWEET',
    ]);
  });

  it('5. prices and attaches extra toppings in canonical catalog order', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    const { res, body } = await call(
      '/api/orders',
      orderPost({
        lines: [
          {
            pid: 'strawberry-cloud',
            qty: 1,
            config: {
              milk: 'whole',
              sweet: 'Regular',
              // sfoam ($1.25), shot ($1.50), bpuree ($0.75) = +$3.50
              extras: { bpuree: true, shot: true, sfoam: true },
            },
          },
        ],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );

    expect(res.status).toBe(201);
    expect(body.lines[0].unitPrice).toBe(700 + 125 + 150 + 75);
    expect(
      body.lines[0].modifiers.filter((m: any) => m.kind === 'extras').map((m: any) => m.squareModifierId),
    ).toEqual(['SQ_EXTRA_SFOAM', 'SQ_EXTRA_SHOT', 'SQ_EXTRA_BPUREE']);
  });

  it('6. rejects unavailable items (sold out, archived, not at location) without creating a Square order', async () => {
    const objs = await importedCatalog();
    item(objs, 'strawberry-mochi').item_data!.variations![0].item_variation_data!.location_overrides = [
      { location_id: TEST_LOCATION, sold_out: true },
    ];
    item(objs, 'honey-glow').item_data!.is_archived = true;
    const api = fakeSquareApi({ objects: objs });
    const { call } = setup({ fetch: api.fetch });

    const r1 = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'strawberry-mochi', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(r1.res.status).toBe(422);
    expect(r1.body.error.code).toBe('invalid_order_items');
    expect(r1.body.error.issues[0]).toMatchObject({ pid: 'strawberry-mochi', code: 'unavailable' });

    const r2 = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'honey-glow', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(r2.res.status).toBe(422);
    expect(r2.body.error.issues[0]).toMatchObject({ pid: 'honey-glow', code: 'unavailable' });

    // No POST /v2/orders call was made
    expect(api.calls.some((c) => c.path === '/v2/orders')).toBe(false);
  });

  it('7. rejects invalid, sold-out, or hidden-online modifiers', async () => {
    const objs = await importedCatalog();
    modifier(objs, 'modlist:milk:whole-base', 'milk:whole-base:oat').modifier_data!.location_overrides = [
      { location_id: TEST_LOCATION, sold_out: true },
    ];
    modifier(objs, 'modlist:extras', 'extra:shot').modifier_data!.hidden_online = true;
    const api = fakeSquareApi({ objects: objs });
    const { call } = setup({ fetch: api.fetch });

    // Unknown milk
    const badMilk = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1, config: { milk: 'pistachio' } }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(badMilk.res.status).toBe(422);
    expect(badMilk.body.error.issues[0].code).toBe('invalid_option');

    // Sold-out milk
    const soldOutMilk = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1, config: { milk: 'oat' } }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(soldOutMilk.res.status).toBe(422);
    expect(soldOutMilk.body.error.issues[0].code).toBe('option_unavailable');

    // Hidden-online extra
    const hiddenExtra = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1, config: { milk: 'whole', extras: { shot: true } } }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(hiddenExtra.res.status).toBe(422);
    expect(hiddenExtra.body.error.issues[0].code).toBe('option_unavailable');
  });

  it('8. ignores tampered frontend line prices, rejects mismatched expectedSubtotal, and never uses stale cached catalog data', async () => {
    const objs = await importedCatalog();
    const api = fakeSquareApi({ objects: objs });
    const { call } = setup({ fetch: api.fetch });

    // 8a. Tampered line price fields are completely ignored; Square Catalog price ($5.75) is used
    const tampered = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 2, price: 1, unitPrice: 1, lineTotal: 2 } as any],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(tampered.res.status).toBe(201);
    expect(tampered.body.subtotal).toBe(1300);

    // 8b. Prime the 60s menu cache with $6.50, then owner updates price in Square to $6.75
    await getMenu(loadConfig(devEnv()), api.fetch);
    item(objs, 'everyday').item_data!.variations![0].item_variation_data!.price_money!.amount = 675;

    // Order creation with outdated expectedSubtotal (650) is rejected with 409 because order creation reads FRESH catalog!
    const mismatch = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        expectedSubtotal: 650,
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(mismatch.res.status).toBe(409);
    expect(mismatch.body.error).toMatchObject({
      code: 'price_mismatch',
      expectedSubtotal: 650,
      actualSubtotal: 675,
    });

    // Order creation with updated price succeeds at the fresh $6.75 price
    const freshOrder = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        expectedSubtotal: 675,
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(freshOrder.res.status).toBe(201);
    expect(freshOrder.body.subtotal).toBe(675);
  });

  it('9. rejects closed pickup locations (closed holiday date, inactive Square location, unknown location)', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    // Unknown location ID
    const unknownLoc = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap', locationId: 'UNKNOWN_CAFE' },
      }),
    );
    expect(unknownLoc.res.status).toBe(422);
    expect(unknownLoc.body.error.code).toBe('location_not_found');

    // Closed holiday date (2026-12-25)
    const christmas = await call(
      '/api/orders',
      orderPost(
        {
          lines: [{ pid: 'everyday', qty: 1 }],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap' },
        },
        { now: '2026-12-25T18:00:00.000Z' },
      ),
    );
    expect(christmas.res.status).toBe(422);
    expect(christmas.body.error.code).toBe('closed_date');

    // Inactive location in Square
    api.state.locationStatus = 'INACTIVE';
    const inactiveLoc = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(inactiveLoc.res.status).toBe(422);
    expect(inactiveLoc.body.error.code).toBe('location_closed');
  });

  it('10. rejects invalid pickup times (outside hours, past cutoff, insufficient notice, malformed)', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    // Outside operating hours (11:30 PM CST = 2026-11-21T05:30:00Z)
    const lateNight = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-21T05:30:00.000Z' },
      }),
    );
    expect(lateNight.res.status).toBe(422);
    expect(lateNight.body.error.code).toBe('outside_hours');

    // Insufficient advance notice (only 3 minutes ahead of OPEN_NOW)
    const tooSoon = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-20T18:03:00.000Z' },
      }),
    );
    expect(tooSoon.res.status).toBe(422);
    expect(tooSoon.body.error.code).toBe('insufficient_notice');

    // Past order cutoff (17:40 CST when closes at 18:00 CST and cutoff is 30 min)
    const pastCutoff = await call(
      '/api/orders',
      orderPost(
        {
          lines: [{ pid: 'everyday', qty: 1 }],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap' },
        },
        { now: '2026-11-20T23:40:00.000Z' },
      ),
    );
    expect(pastCutoff.res.status).toBe(422);
    expect(pastCutoff.body.error.code).toBe('cutoff_passed');

    // Missing timezone offset on scheduled pickupAt
    const noTz = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-20T13:00:00' },
      }),
    );
    expect(noTz.res.status).toBe(400);
    expect(noTz.body.error.code).toBe('invalid_pickup_time');
  });

  it('11. prevents duplicate orders (double-click coalescing, idempotent replay, payload conflict 409, rate limit 429)', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    const payload = {
      lines: [{ pid: 'strawberry-cloud', qty: 1 }],
      customer: VALID_CUSTOMER,
      pickup: { mode: 'asap' },
    };

    // Double-click: two concurrent requests with the same Idempotency-Key
    const [first, second] = await Promise.all([
      call('/api/orders', orderPost(payload, { idempotencyKey: 'double-click-key-001' })),
      call('/api/orders', orderPost(payload, { idempotencyKey: 'double-click-key-001' })),
    ]);

    expect([first.res.status, second.res.status].sort()).toEqual([200, 201]);
    expect(first.body.squareOrderId).toBe(second.body.squareOrderId);
    expect(first.body.orderNo).toBe(second.body.orderNo);
    // Square POST /v2/orders was called ONLY ONCE!
    expect(api.calls.filter((c) => c.method === 'POST' && c.path === '/v2/orders')).toHaveLength(1);

    // Subsequent network retry returns 200 with X-Idempotent-Replay: true
    const replay = await call('/api/orders', orderPost(payload, { idempotencyKey: 'double-click-key-001' }));
    expect(replay.res.status).toBe(200);
    expect(replay.res.headers.get('X-Idempotent-Replay')).toBe('true');
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.squareOrderId).toBe(first.body.squareOrderId);

    // Reusing the same Idempotency-Key with a DIFFERENT basket is rejected with 409 Conflict
    const conflict = await call(
      '/api/orders',
      orderPost(
        {
          ...payload,
          lines: [{ pid: 'strawberry-cloud', qty: 2 }],
        },
        { idempotencyKey: 'double-click-key-001' },
      ),
    );
    expect(conflict.res.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_key_reused');

    // Missing Idempotency-Key header is rejected with 400
    const noKey = await call('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(noKey.res.status).toBe(400);
    expect(noKey.body.error.code).toBe('idempotency_key_required');

    // Rate limiting: 11th request within 60s from the same IP returns 429 with Retry-After
    for (let i = 0; i < 10; i++) {
      await call('/api/orders', orderPost(payload, { idempotencyKey: `rl-test-key-${i}`, ip: '203.0.113.99' }));
    }
    const throttled = await call(
      '/api/orders',
      orderPost(payload, { idempotencyKey: 'rl-test-key-overflow', ip: '203.0.113.99' }),
    );
    expect(throttled.res.status).toBe(429);
    expect(throttled.body.error.code).toBe('rate_limited');
    expect(throttled.res.headers.get('Retry-After')).toBeTruthy();
  });

  it('12. handles Square API failures gracefully and allows safe retry with the same Idempotency-Key', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), fail: 'network' });
    const { call } = setup({ fetch: api.fetch });

    const payload = {
      lines: [{ pid: 'everyday', qty: 1 }],
      customer: VALID_CUSTOMER,
      pickup: { mode: 'asap' },
    };

    // Network outage -> 504
    const netFail = await call('/api/orders', orderPost(payload, { idempotencyKey: 'retry-after-fail-001' }));
    expect(netFail.res.status).toBe(504);
    expect(netFail.body.error.code).toBe('square_unreachable');

    // Square 503 outage -> 502
    api.state.fail = { status: 503, code: 'SERVICE_UNAVAILABLE' };
    const sq503 = await call('/api/orders', orderPost(payload, { idempotencyKey: 'retry-after-fail-001' }));
    expect(sq503.res.status).toBe(502);
    expect(sq503.body.error.code).toBe('square_error');

    // Square recovers -> retry with the EXACT SAME Idempotency-Key succeeds!
    api.state.fail = null;
    const recovered = await call('/api/orders', orderPost(payload, { idempotencyKey: 'retry-after-fail-001' }));
    expect(recovered.res.status).toBe(201);
    expect(recovered.body.squareOrderId).toBe('SQ_ORDER_0001');
  });

  it('13. returns 503 when Square credentials are missing or invalid', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    const res1 = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 1 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
      devEnv({ SQUARE_ACCESS_TOKEN: undefined }),
    );
    expect(res1.res.status).toBe(503);
    expect(res1.body.error.code).toBe('ordering_unavailable');

    const res2 = await call('/api/pickup/config', {}, devEnv({ SQUARE_LOCATION_ID: undefined }));
    expect(res2.res.status).toBe(503);
  });

  it('14. serves GET /api/pickup/config, GET /api/orders/:id (PII-free), and GET /api/dev/orders/:id', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    // GET /api/pickup/config
    const cfg = await call(`/api/pickup/config?now=${encodeURIComponent(OPEN_NOW)}`);
    expect(cfg.res.status).toBe(200);
    expect(cfg.body).toMatchObject({
      locationId: TEST_LOCATION,
      siteLocationId: 'blush',
      isDevelopmentPlaceholder: true,
      businessApproved: false,
      currentlyOpen: true,
    });
    expect(cfg.body.asap.available).toBe(true);
    expect(cfg.body.scheduledSlots.length).toBeGreaterThan(0);

    // Create an order, then retrieve its status
    const created = await call(
      '/api/orders',
      orderPost(
        {
          lines: [{ pid: 'vanilla-cloud', qty: 1, config: { milk: 'oat', sweet: 'Regular' } }],
          customer: VALID_CUSTOMER,
          pickup: { mode: 'asap' },
        },
        { idempotencyKey: 'lookup-test-001' },
      ),
    );
    expect(created.res.status).toBe(201);
    const { squareOrderId, orderNo } = created.body;

    // Public status lookup: contains first name & lifecycle, never email or phone
    const status = await call(`/api/orders/${squareOrderId}?ref=${orderNo}`);
    expect(status.res.status).toBe(200);
    expect(status.body).toMatchObject({
      orderNo,
      squareOrderId,
      status: 'awaiting_payment',
      subtotal: 750,
      total: 750,
      pickup: { mode: 'asap', recipientFirstName: 'Mia' },
    });
    expect(status.text.includes('mia.chen@example.com')).toBe(false);
    expect(status.text.includes('555-0142')).toBe(false);

    // Wrong reference query parameter returns 404
    const wrongRef = await call(`/api/orders/${squareOrderId}?ref=AOM-WRONG`);
    expect(wrongRef.res.status).toBe(404);

    // Dev inspection endpoint requires DIAGNOSTICS_TOKEN and 404s in production
    expect((await call(`/api/dev/orders/${squareOrderId}`)).res.status).toBe(401);
    const devInspect = await call(`/api/dev/orders/${squareOrderId}`, {
      headers: { Authorization: `Bearer ${TEST_DIAG}` },
    });
    expect(devInspect.res.status).toBe(200);
    expect(devInspect.body.squareOrder.id).toBe(squareOrderId);
    expect(
      (
        await call(
          `/api/dev/orders/${squareOrderId}`,
          { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
          devEnv({ APP_ENV: 'production', SQUARE_ENVIRONMENT: 'production' }),
        )
      ).res.status,
    ).toBe(404);
  });

  it('15. connects the frontend order client (src/services/orderService.ts) to the backend endpoints', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { worker } = setup({ fetch: api.fetch });
    const localFetch: typeof fetch = (input, init) => {
      const h = new Headers(init?.headers);
      h.set('X-Debug-Now', OPEN_NOW);
      return worker.fetch(new Request('https://aom.example' + String(input), { ...init, headers: h }), devEnv());
    };

    const pickupCfg = await fetchPickupConfig({ locationId: 'blush' }, localFetch);
    expect(pickupCfg.asap.available).toBe(true);

    const created = await submitPickupOrder(
      {
        lines: toOrderLines([
          {
            pid: 'strawberry-cloud',
            qty: 1,
            config: { pid: 'strawberry-cloud', milk: 'oat', sweet: 'Light', extras: { shot: true } },
          },
        ]),
        customer: { name: 'Leo Park', email: 'leo@example.com' },
        pickup: { mode: 'asap' },
      },
      'client-order-key-001',
      localFetch,
    );
    expect(created.squareOrderId).toBe('SQ_ORDER_0001');
    expect(created.subtotal).toBe(700 + 75 + 150);

    const lookedUp = await fetchOrderStatus(created.squareOrderId, created.orderNo, localFetch);
    expect(lookedUp.status).toBe('awaiting_payment');

    // ApiOrderService implements OrderService interface cleanly
    const svc = new ApiOrderService(localFetch, 'blush');
    const uiOrder = await svc.submit(
      {
        customer: { name: 'Leo Park', email: 'leo@example.com', phone: '', time: 'As soon as possible', notes: '' },
        lines: [
          {
            key: 'everyday|',
            pid: 'everyday',
            config: null,
            qty: 1,
            product: {} as any,
            name: 'The Everyday Matcha',
            opts: 'Whole Milk',
            unit: 650,
            lineTotal: 650,
          },
        ],
        totals: { subtotal: 650, tax: 52, total: 702 },
      },
      'client-order-key-002',
    );
    expect(uiOrder.no).toMatch(/^AOM-/);
    expect(uiOrder.name).toBe('Leo');
    expect(uiOrder.totalStr).toBe('$6.50');

    // Network errors become OrderApiError
    let netErr: unknown;
    try {
      await fetchPickupConfig({}, (async () => {
        throw new TypeError('offline');
      }) as typeof fetch);
    } catch (e) {
      netErr = e;
    }
    expect(netErr instanceof OrderApiError).toBe(true);
    expect((netErr as OrderApiError).code).toBe('network_error');
  });

  it('16. enforces Spec v1.0 portfolio simulation limits (max 20 items, max $250 subtotal, flat +5m prep above 4 items)', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog() });
    const { call } = setup({ fetch: api.fetch });

    // 5 items (>4 threshold) adds flat +5 minutes → 20m total prep
    const fiveItems = await call(
      '/api/orders',
      orderPost({
        lines: [{ pid: 'everyday', qty: 5 }],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(fiveItems.res.status).toBe(201);
    expect(fiveItems.body.pickup.prepTimeMinutes).toBe(20);

    // 21 items exceeds max 20 items → 422
    const tooManyItems = await call(
      '/api/orders',
      orderPost({
        lines: [
          { pid: 'melt-cookie', qty: 10 },
          { pid: 'strawberry-mochi', qty: 11 },
        ],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(tooManyItems.res.status).toBe(422);
    expect(tooManyItems.body.error.code).toBe('order_too_large');

    // Subtotal > $250 (20 × heavily customized lattes > $250) → 422
    const overSubtotal = await call(
      '/api/orders',
      orderPost({
        lines: [
          {
            pid: 'blueberry-dream',
            qty: 10,
            config: {
              pid: 'blueberry-dream',
              milk: 'almond',
              sweet: 'Regular',
              extras: { shot: true, sfoam: true, vfoam: true, bfoam: true },
            },
          },
          {
            pid: 'strawberry-cloud',
            qty: 10,
            config: {
              pid: 'strawberry-cloud',
              milk: 'almond',
              sweet: 'Regular',
              extras: { shot: true, sfoam: true, vfoam: true, bfoam: true },
            },
          },
        ],
        customer: VALID_CUSTOMER,
        pickup: { mode: 'asap' },
      }),
    );
    expect(overSubtotal.res.status).toBe(422);
    expect(overSubtotal.body.error.code).toBe('order_too_large');
  });
});

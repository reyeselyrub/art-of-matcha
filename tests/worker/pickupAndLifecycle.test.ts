import {
  canTransitionOrderState,
  deriveOrderLifecycle,
  isSquareOrderPaid,
  targetSquareStatesFor,
} from '../../worker/orders/lifecycle';
import {
  buildDefaultPickupPolicies,
  calculatePrepTimeMinutes,
  formatIsoDuration,
  getPickupAvailability,
  PickupValidationError,
  resolvePickupPolicy,
  validatePickupRequest,
} from '../../worker/orders/pickup';
import type { PickupLocationPolicy } from '../../worker/orders/types';
import {
  computeSquareWebhookSignature,
  verifySquareWebhookSignature,
} from '../../worker/square/webhook';
import { TEST_LOCATION } from './helpers';

const basePolicy = (overrides: Partial<PickupLocationPolicy> = {}): PickupLocationPolicy => ({
  ...buildDefaultPickupPolicies(TEST_LOCATION, 'America/Chicago')[0],
  ...overrides,
});

// Friday 2026-11-20 at 12:00 PM CST (18:00 UTC) — The Blush House open 07:00–19:00 CST
const FRIDAY_NOON_CST = new Date('2026-11-20T18:00:00.000Z');

describe('pickup management & validation (Requirement 3)', () => {
  it('validates ASAP pickup during operating hours and calculates prep_time_duration', () => {
    const policy = basePolicy();
    const res = validatePickupRequest({
      policy,
      pickup: { mode: 'asap' },
      totalItemCount: 2,
      now: FRIDAY_NOON_CST,
    });
    expect(res).toMatchObject({
      locationId: TEST_LOCATION,
      siteLocationId: 'blush',
      mode: 'asap',
      squareScheduleType: 'ASAP',
      prepTimeMinutes: 15,
      prepTimeDuration: 'PT15M',
      pickupAt: '2026-11-20T18:15:00.000Z',
      localDate: '2026-11-20',
      localTime: '12:15',
    });
  });

  it('scales preparation time dynamically for larger orders', () => {
    // Spec v1.0 default: 15m base + 5m flat when > 4 items
    const defaultPol = basePolicy();
    expect(calculatePrepTimeMinutes(defaultPol, 1)).toBe(15);
    expect(calculatePrepTimeMinutes(defaultPol, 4)).toBe(15);
    expect(calculatePrepTimeMinutes(defaultPol, 5)).toBe(20);

    // Custom per-item scaling policy also works
    const customPol = basePolicy({
      prepTimeMinutes: 10,
      largeOrderThresholdItems: 4,
      largeOrderFlatExtraMinutes: 0,
      extraPrepMinutesPerItem: 2,
      maxPrepTimeMinutes: 25,
    });
    expect(calculatePrepTimeMinutes(customPol, 7)).toBe(16); // 10 + 3*2
    expect(calculatePrepTimeMinutes(customPol, 20)).toBe(25); // capped at maxPrepTimeMinutes
    expect(formatIsoDuration(15)).toBe('PT15M');
    expect(formatIsoDuration(75)).toBe('PT1H15M');
  });

  it('validates scheduled pickup within operating hours with sufficient advance notice', () => {
    const policy = basePolicy();
    // 45 minutes later: 12:45 PM CST (18:45 UTC)
    const res = validatePickupRequest({
      policy,
      pickup: { mode: 'scheduled', pickupAt: '2026-11-20T18:45:00.000Z' },
      totalItemCount: 2,
      now: FRIDAY_NOON_CST,
    });
    expect(res).toMatchObject({
      mode: 'scheduled',
      squareScheduleType: 'SCHEDULED',
      pickupAt: '2026-11-20T18:45:00.000Z',
      prepTimeDuration: 'PT15M',
      localTime: '12:45',
      displayTime: 'Today at 12:45 PM',
    });
  });

  it('rejects ASAP pickup when the café is closed (before opening or after closing)', () => {
    const policy = basePolicy();
    // Friday 05:30 AM CST (11:30 UTC) — opens at 07:00 AM CST
    const earlyMorning = new Date('2026-11-20T11:30:00.000Z');
    expect(() =>
      validatePickupRequest({ policy, pickup: { mode: 'asap' }, now: earlyMorning }),
    ).toThrowError(PickupValidationError);
    try {
      validatePickupRequest({ policy, pickup: { mode: 'asap' }, now: earlyMorning });
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('outside_hours');
    }

    // Friday 08:00 PM CST (2026-11-21T02:00:00Z) — closed at 07:00 PM CST
    const afterClose = new Date('2026-11-21T02:00:00.000Z');
    try {
      validatePickupRequest({ policy, pickup: { mode: 'asap' }, now: afterClose });
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('outside_hours');
    }
  });

  it('enforces order cutoff times before closing for both ASAP and same-day scheduled orders', () => {
    // Closes at 18:00 CST, cutoff 30 min before close = 17:30 CST (2026-11-20T23:30:00Z)
    const policy = basePolicy();
    const afterCutoff = new Date('2026-11-20T23:35:00.000Z'); // 17:35 CST

    try {
      validatePickupRequest({ policy, pickup: { mode: 'asap' }, now: afterCutoff });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('cutoff_passed');
    }

    try {
      validatePickupRequest({
        policy,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-20T23:55:00.000Z' },
        now: afterCutoff,
      });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('cutoff_passed');
    }

    // Scheduling for tomorrow morning when today's cutoff has passed is still allowed
    const tomorrowMorning = validatePickupRequest({
      policy,
      pickup: { mode: 'scheduled', pickupAt: '2026-11-21T15:00:00.000Z' }, // Sat 09:00 AM CST
      now: afterCutoff,
    });
    expect(tomorrowMorning.displayTime).toBe('Tomorrow at 9:00 AM');
  });

  it('rejects closed weekdays and explicit closed holiday dates', () => {
    const policy = basePolicy({
      operatingHours: {
        ...basePolicy().operatingHours,
        1: { closed: true, open: '07:00', close: '19:00' }, // Closed on Mondays
      },
      closedDates: ['2026-11-20', '2026-12-25'],
    });

    // 2026-11-20 is in closedDates
    try {
      validatePickupRequest({
        policy,
        pickup: { mode: 'asap' },
        now: FRIDAY_NOON_CST,
      });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('closed_date');
    }

    // Monday 2026-11-23 at 12:00 PM CST (18:00 UTC)
    const mondayNoon = new Date('2026-11-23T18:00:00.000Z');
    try {
      validatePickupRequest({
        policy,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-23T19:00:00.000Z' },
        now: mondayNoon,
      });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('location_closed');
    }
  });

  it('enforces minimum advance notice, preparation buffer after opening, and max advance days', () => {
    const policy = basePolicy({ minAdvanceMinutes: 20, prepTimeMinutes: 10, maxAdvanceDays: 1 });

    // Only 5 minutes in advance (needs 20)
    try {
      validatePickupRequest({
        policy,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-20T18:05:00.000Z' },
        now: FRIDAY_NOON_CST,
      });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('insufficient_notice');
    }

    // Scheduled right at 07:00 AM opening (needs 07:10 AM = open + 10 min prep time)
    const earlyFriday = new Date('2026-11-20T12:00:00.000Z'); // 06:00 AM CST
    try {
      validatePickupRequest({
        policy,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-20T13:02:00.000Z' }, // 07:02 AM CST
        now: earlyFriday,
      });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('outside_hours');
    }

    // 5 days in the future (exceeds maxAdvanceDays = 1)
    try {
      validatePickupRequest({
        policy,
        pickup: { mode: 'scheduled', pickupAt: '2026-11-25T18:00:00.000Z' },
        now: FRIDAY_NOON_CST,
      });
      expect.unreachable();
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('too_far_in_advance');
    }
  });

  it('blocks development placeholder pickup policies from being activated in production', () => {
    expect(() =>
      resolvePickupPolicy({
        appEnv: 'production',
        defaultSquareLocationId: TEST_LOCATION,
      }),
    ).toThrowError(PickupValidationError);

    try {
      resolvePickupPolicy({
        appEnv: 'production',
        defaultSquareLocationId: TEST_LOCATION,
      });
    } catch (e) {
      expect((e as PickupValidationError).code).toBe('pickup_not_approved');
      expect((e as PickupValidationError).status).toBe(503);
    }

    // Once businessApproved: true and source: 'business_approved' is explicitly provided, it resolves
    const approved = resolvePickupPolicy({
      appEnv: 'production',
      defaultSquareLocationId: TEST_LOCATION,
      policies: [basePolicy({ businessApproved: true, source: 'business_approved' })],
    });
    expect(approved.businessApproved).toBe(true);
  });

  it('generates valid pickup slots from the location policy without inventing out-of-hours times', () => {
    const policy = basePolicy();
    const avail = getPickupAvailability({ policy, now: FRIDAY_NOON_CST, maxSlots: 10 });
    expect(avail.currentlyOpen).toBe(true);
    expect(avail.asap.available).toBe(true);
    expect(avail.scheduledSlots.length).toBe(10);
    // At 12:00 PM with 20 min advance notice and 15 min intervals, first slot is 12:30 PM CST (18:30 UTC)
    expect(avail.scheduledSlots[0]).toMatchObject({
      mode: 'scheduled',
      pickupAt: '2026-11-20T18:30:00.000Z',
      localTime: '12:30',
      label: 'Today at 12:30 PM',
    });
  });
});

describe('order status lifecycle & payment verification gate (Requirement 4)', () => {
  it('keeps unpaid OPEN orders strictly in awaiting_payment and never kitchen-eligible', () => {
    const unpaidOrder = {
      id: 'SQ_1',
      location_id: TEST_LOCATION,
      state: 'OPEN' as const,
      total_money: { amount: 825, currency: 'USD' },
      net_amount_due_money: { amount: 825, currency: 'USD' },
      tenders: [],
      fulfillments: [{ type: 'PICKUP', state: 'PROPOSED' as const }],
    };
    const m1 = deriveOrderLifecycle(unpaidOrder);
    expect(m1).toMatchObject({
      appState: 'awaiting_payment',
      squareOrderState: 'OPEN',
      squareFulfillmentState: 'PROPOSED',
      paymentVerified: false,
      kitchenEligible: false,
    });

    // Even if fulfillment was somehow set to RESERVED or PREPARED while still unpaid, it MUST NOT enter kitchen queue
    const unpaidReserved = {
      ...unpaidOrder,
      fulfillments: [{ type: 'PICKUP', state: 'RESERVED' as const }],
    };
    const m2 = deriveOrderLifecycle(unpaidReserved);
    expect(m2.appState).toBe('awaiting_payment');
    expect(m2.paymentVerified).toBe(false);
    expect(m2.kitchenEligible).toBe(false);
  });

  it('maps the full lifecycle Draft → Awaiting Payment → Paid → Preparing → Ready for Pickup → Completed', () => {
    // 1. Draft
    expect(
      deriveOrderLifecycle({
        state: 'DRAFT',
        total_money: { amount: 750, currency: 'USD' },
      }).appState,
    ).toBe('draft');

    // 2. Awaiting Payment (OPEN, no tender, amount due > 0)
    const awaiting = deriveOrderLifecycle({
      state: 'OPEN',
      total_money: { amount: 750, currency: 'USD' },
      net_amount_due_money: { amount: 750, currency: 'USD' },
      fulfillments: [{ type: 'PICKUP', state: 'PROPOSED' }],
    });
    expect(awaiting.appState).toBe('awaiting_payment');
    expect(awaiting.kitchenEligible).toBe(false);

    // 3. Paid (OPEN, tender attached covering total, amount due === 0, fulfillment PROPOSED)
    const paidBase = {
      state: 'OPEN' as const,
      total_money: { amount: 750, currency: 'USD' },
      net_amount_due_money: { amount: 0, currency: 'USD' },
      tenders: [{ id: 'T1', amount_money: { amount: 750, currency: 'USD' } }],
    };
    expect(isSquareOrderPaid(paidBase)).toBe(true);
    const paid = deriveOrderLifecycle({
      ...paidBase,
      fulfillments: [{ type: 'PICKUP', state: 'PROPOSED' }],
    });
    expect(paid).toMatchObject({
      appState: 'paid',
      paymentVerified: true,
      kitchenEligible: true,
    });

    // 4. Preparing (OPEN, paid, fulfillment RESERVED)
    const preparing = deriveOrderLifecycle({
      ...paidBase,
      fulfillments: [{ type: 'PICKUP', state: 'RESERVED' }],
    });
    expect(preparing).toMatchObject({
      appState: 'preparing',
      squareFulfillmentState: 'RESERVED',
      paymentVerified: true,
      kitchenEligible: true,
    });

    // 5. Ready for Pickup (OPEN, paid, fulfillment PREPARED)
    const ready = deriveOrderLifecycle({
      ...paidBase,
      fulfillments: [{ type: 'PICKUP', state: 'PREPARED' }],
    });
    expect(ready).toMatchObject({
      appState: 'ready_for_pickup',
      squareFulfillmentState: 'PREPARED',
      paymentVerified: true,
      kitchenEligible: false,
    });

    // 6. Completed (COMPLETED order & COMPLETED fulfillment)
    const completed = deriveOrderLifecycle({
      ...paidBase,
      state: 'COMPLETED',
      fulfillments: [{ type: 'PICKUP', state: 'COMPLETED' }],
    });
    expect(completed).toMatchObject({
      appState: 'completed',
      squareOrderState: 'COMPLETED',
      squareFulfillmentState: 'COMPLETED',
      paymentVerified: true,
      kitchenEligible: false,
    });

    // 7. Canceled
    const canceled = deriveOrderLifecycle({
      ...paidBase,
      state: 'CANCELED',
      fulfillments: [{ type: 'PICKUP', state: 'CANCELED' }],
    });
    expect(canceled.appState).toBe('canceled');
  });

  it('enforces valid state transitions and blocks post-payment transitions when unpaid', () => {
    expect(canTransitionOrderState('awaiting_payment', 'paid', false).allowed).toBe(false);
    expect(canTransitionOrderState('awaiting_payment', 'preparing', false).allowed).toBe(false);
    expect(canTransitionOrderState('awaiting_payment', 'paid', true).allowed).toBe(true);
    expect(canTransitionOrderState('paid', 'preparing', true).allowed).toBe(true);
    expect(canTransitionOrderState('preparing', 'ready_for_pickup', true).allowed).toBe(true);
    expect(canTransitionOrderState('ready_for_pickup', 'completed', true).allowed).toBe(true);
    expect(canTransitionOrderState('completed', 'preparing', true).allowed).toBe(false);
    expect(targetSquareStatesFor('preparing')).toEqual({
      orderState: 'OPEN',
      fulfillmentState: 'RESERVED',
    });
  });
});

describe('Square webhook HMAC-SHA256 signature verification (Requirement 6)', () => {
  const signatureKey = 'whsec_test_square_signature_key_0123456789';
  const notificationUrl = 'https://artofmatcha.example/api/webhooks/square';
  const rawBody = JSON.stringify({
    merchant_id: 'MERCHANT1',
    type: 'payment.updated',
    event_id: 'evt_123',
    data: { type: 'payment', id: 'pay_123' },
  });

  it('verifies a genuine Square HMAC-SHA256 webhook signature', async () => {
    const sig = await computeSquareWebhookSignature(rawBody, signatureKey, notificationUrl);
    expect(
      await verifySquareWebhookSignature({
        rawBody,
        signatureHeader: sig,
        signatureKey,
        notificationUrl,
      }),
    ).toBe(true);
  });

  it('rejects tampered payloads, wrong URLs, wrong keys, and missing headers', async () => {
    const sig = await computeSquareWebhookSignature(rawBody, signatureKey, notificationUrl);
    expect(
      await verifySquareWebhookSignature({
        rawBody: rawBody + ' ',
        signatureHeader: sig,
        signatureKey,
        notificationUrl,
      }),
    ).toBe(false);
    expect(
      await verifySquareWebhookSignature({
        rawBody,
        signatureHeader: sig,
        signatureKey: 'wrong_key_0123456789012345',
        notificationUrl,
      }),
    ).toBe(false);
    expect(
      await verifySquareWebhookSignature({
        rawBody,
        signatureHeader: sig,
        signatureKey,
        notificationUrl: 'https://evil.example/api/webhooks/square',
      }),
    ).toBe(false);
    expect(
      await verifySquareWebhookSignature({
        rawBody,
        signatureHeader: null,
        signatureKey,
        notificationUrl,
      }),
    ).toBe(false);
  });
});

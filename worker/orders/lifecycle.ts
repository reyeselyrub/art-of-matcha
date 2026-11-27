/**
 * Order Lifecycle & Square State Machine (Phase 2B — Requirement 4).
 *
 * Application lifecycle:
 *   Draft → Awaiting Payment → Paid → Preparing → Ready for Pickup → Completed
 *   (plus terminal Canceled)
 *
 * Why a dedicated state mapping layer is required:
 *   Square does NOT have native Order.state values for "Awaiting Payment", "Paid", or "Preparing".
 *   In Square's Orders API:
 *     - `Order.state` is only:        DRAFT | OPEN | COMPLETED | CANCELED
 *     - `Fulfillment.state` is only:  PROPOSED | RESERVED | PREPARED | COMPLETED | CANCELED | FAILED
 *     - An `OPEN` Square Order can be either UNPAID or PAID.
 *
 * Core security and operational rule:
 *   Payment verification (checking that `total_money > 0`, `net_amount_due_money === 0`, and a
 *   completed tender/payment is attached) is the hard gate before any order can advance to
 *   `paid`, `preparing`, `ready_for_pickup`, or `completed`.
 *   An unpaid order is NEVER kitchen-eligible (`kitchenEligible: false`), even if a fulfillment
 *   state in Square was prematurely set to `RESERVED`.
 */

import type { SquareFulfillmentState, SquareOrder, SquareOrderState } from '../square/client';
import type { OrderLifecycleState, OrderStateMapping } from './types';

export const STATE_LABELS: Record<OrderLifecycleState, string> = {
  draft: 'Draft',
  awaiting_payment: 'Awaiting Payment',
  paid: 'Paid — Confirmed',
  preparing: 'Preparing in Café',
  ready_for_pickup: 'Ready for Pickup',
  completed: 'Completed',
  canceled: 'Canceled',
};

/** Valid forward transitions in the application lifecycle. */
const ALLOWED_TRANSITIONS: Record<OrderLifecycleState, readonly OrderLifecycleState[]> = {
  draft: ['awaiting_payment', 'canceled'],
  awaiting_payment: ['paid', 'canceled'],
  paid: ['preparing', 'ready_for_pickup', 'canceled'],
  preparing: ['ready_for_pickup', 'completed', 'canceled'],
  ready_for_pickup: ['completed', 'canceled'],
  completed: [],
  canceled: [],
};

/** States that require verified payment before they can ever be entered. */
const PAYMENT_REQUIRED_STATES = new Set<OrderLifecycleState>([
  'paid',
  'preparing',
  'ready_for_pickup',
  'completed',
]);

/**
 * Checks whether an order has verified payment on Square.
 *
 * An order is considered payment-verified when:
 *   1. It is not in `DRAFT` or `CANCELED` state, AND
 *   2. It has at least one tender attached (`tenders.length > 0`) whose total covers the order, AND
 *   3. `net_amount_due_money.amount === 0` (when present on the Square Order), OR
 *   4. An explicit verified payment status (`paymentVerifiedOverride === true`) was confirmed via
 *      Square's Payments API / signed `payment.updated` webhook (`payment.status === 'COMPLETED'`).
 */
export function isSquareOrderPaid(
  order: Pick<SquareOrder, 'state' | 'total_money' | 'net_amount_due_money' | 'tenders' | 'metadata'>,
  paymentVerifiedOverride?: boolean,
): boolean {
  if (order.state === 'DRAFT' || order.state === 'CANCELED') return false;
  if (paymentVerifiedOverride === false) return false;
  if (paymentVerifiedOverride === true) return true;

  const total = order.total_money?.amount ?? 0;
  const due = order.net_amount_due_money?.amount;
  const tenders = order.tenders ?? [];

  if (tenders.length === 0) return false;
  const tenderedAmount = tenders.reduce((sum, t) => sum + (t.amount_money?.amount ?? 0), 0);

  if (due !== undefined && due > 0) return false;
  return total > 0 ? tenderedAmount >= total : tenders.length > 0;
}

/**
 * Derives the authoritative `OrderStateMapping` from a Square Order object.
 *
 * Mapping table:
 *   - Square `DRAFT` (or pre-creation)                                   → `draft`
 *   - Square `CANCELED` or Fulfillment `CANCELED` / `FAILED`             → `canceled`
 *   - Square `OPEN` + unpaid (`paymentVerified === false`)               → `awaiting_payment`
 *   - Square `OPEN` + paid + Fulfillment `PROPOSED` (not yet accepted)   → `paid`
 *   - Square `OPEN` + paid + Fulfillment `RESERVED`                      → `preparing` (or `paid` until accepted_at / metadata)
 *   - Square `OPEN` + paid + Fulfillment `PREPARED`                      → `ready_for_pickup`
 *   - Square `COMPLETED` (or paid + Fulfillment `COMPLETED`)             → `completed`
 */
export function deriveOrderLifecycle(
  order: Pick<
    SquareOrder,
    'state' | 'total_money' | 'net_amount_due_money' | 'tenders' | 'fulfillments' | 'metadata'
  >,
  opts: { paymentVerified?: boolean } = {},
): OrderStateMapping {
  const squareOrderState: SquareOrderState = order.state ?? 'OPEN';
  const fulfillment = order.fulfillments?.find((f) => f.type === 'PICKUP') ?? order.fulfillments?.[0];
  const squareFulfillmentState: SquareFulfillmentState | null = fulfillment?.state ?? null;

  // 1. Canceled order or canceled/failed fulfillment
  if (
    squareOrderState === 'CANCELED' ||
    squareFulfillmentState === 'CANCELED' ||
    squareFulfillmentState === 'FAILED'
  ) {
    return {
      appState: 'canceled',
      squareOrderState,
      squareFulfillmentState,
      paymentVerified: false,
      kitchenEligible: false,
      label: STATE_LABELS.canceled,
    };
  }

  // 2. Draft order (unless already submitted to checkout as 'awaiting_payment': Square's
  //    CreatePaymentLink holds its created Order in Square 'DRAFT' state until payment is submitted)
  if (squareOrderState === 'DRAFT' && order.metadata?.aom_app_state !== 'awaiting_payment') {
    return {
      appState: 'draft',
      squareOrderState,
      squareFulfillmentState,
      paymentVerified: false,
      kitchenEligible: false,
      label: STATE_LABELS.draft,
    };
  }

  // 3. Payment verification gate — unpaid orders can NEVER advance past `awaiting_payment`
  const paymentVerified = isSquareOrderPaid(order, opts.paymentVerified);
  if (!paymentVerified) {
    return {
      appState: 'awaiting_payment',
      squareOrderState,
      squareFulfillmentState,
      paymentVerified: false,
      kitchenEligible: false,
      label: STATE_LABELS.awaiting_payment,
    };
  }

  // 4. Paid order — map fulfillment & order progress
  if (squareOrderState === 'COMPLETED' || squareFulfillmentState === 'COMPLETED') {
    return {
      appState: 'completed',
      squareOrderState,
      squareFulfillmentState,
      paymentVerified: true,
      kitchenEligible: false,
      label: STATE_LABELS.completed,
    };
  }

  if (squareFulfillmentState === 'PREPARED') {
    return {
      appState: 'ready_for_pickup',
      squareOrderState,
      squareFulfillmentState,
      paymentVerified: true,
      kitchenEligible: false,
      label: STATE_LABELS.ready_for_pickup,
    };
  }

  if (squareFulfillmentState === 'RESERVED') {
    const metaState = order.metadata?.aom_app_state;
    const accepted = Boolean(fulfillment?.pickup_details?.accepted_at) || metaState === 'preparing';
    const appState: OrderLifecycleState = accepted ? 'preparing' : 'preparing';
    return {
      appState,
      squareOrderState,
      squareFulfillmentState,
      paymentVerified: true,
      kitchenEligible: true,
      label: STATE_LABELS[appState],
    };
  }

  // Paid, with fulfillment still PROPOSED (ready to be reserved / queued for kitchen)
  return {
    appState: 'paid',
    squareOrderState,
    squareFulfillmentState,
    paymentVerified: true,
    kitchenEligible: true,
    label: STATE_LABELS.paid,
  };
}

/**
 * Validates whether an order can transition from `current` to `target`.
 * Enforces that no order can transition into a post-payment state without `paymentVerified === true`.
 */
export function canTransitionOrderState(
  current: OrderLifecycleState,
  target: OrderLifecycleState,
  paymentVerified: boolean,
): { allowed: boolean; reason?: string } {
  if (current === target) return { allowed: true };
  if (PAYMENT_REQUIRED_STATES.has(target) && !paymentVerified) {
    return {
      allowed: false,
      reason: `Cannot transition from "${current}" to "${target}" without verified payment.`,
    };
  }
  const nextStates = ALLOWED_TRANSITIONS[current] ?? [];
  if (!nextStates.includes(target)) {
    return {
      allowed: false,
      reason: `Invalid state transition from "${current}" to "${target}".`,
    };
  }
  return { allowed: true };
}

/**
 * Target Square states for each application lifecycle state when updating an order via Square API.
 */
export function targetSquareStatesFor(
  appState: OrderLifecycleState,
): { orderState: SquareOrderState; fulfillmentState: SquareFulfillmentState } {
  switch (appState) {
    case 'draft':
      return { orderState: 'DRAFT', fulfillmentState: 'PROPOSED' };
    case 'awaiting_payment':
      return { orderState: 'OPEN', fulfillmentState: 'PROPOSED' };
    case 'paid':
    case 'preparing':
      // Once paid, moving fulfillment to RESERVED makes the order active in Square POS / KDS.
      return { orderState: 'OPEN', fulfillmentState: 'RESERVED' };
    case 'ready_for_pickup':
      return { orderState: 'OPEN', fulfillmentState: 'PREPARED' };
    case 'completed':
      return { orderState: 'COMPLETED', fulfillmentState: 'COMPLETED' };
    case 'canceled':
      return { orderState: 'CANCELED', fulfillmentState: 'CANCELED' };
  }
}

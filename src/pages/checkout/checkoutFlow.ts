import { formatPrice, type Totals } from '../../domain/money';
import type { CheckoutFields } from '../../domain/validation';
import {
  createSquareCheckout,
  OrderApiError,
  orderService,
  saveLastOrder,
  savePendingCheckoutSession,
  toOrderLines,
  type Order,
  type OrderService,
  type PendingCheckoutSession,
  type PickupInput,
} from '../../services/orderService';
import type { ResolvedLine } from '../../store/cart';

export interface CheckoutSubmissionInput {
  publicDemoMode: boolean;
  fields: CheckoutFields;
  lines: ResolvedLine[];
  displayTotals: Totals;
  authoritativeSubtotal: number;
  displayTimeLabel: string;
  pickup: PickupInput;
  locationName: string;
  locationArea: string;
  idempotencyKey: string;
}

export interface CheckoutSubmissionDeps {
  createCheckout?: typeof createSquareCheckout;
  demoOrderService?: OrderService;
  savePending?: (s: PendingCheckoutSession) => void;
  saveOrder?: (o: Order) => void;
  clearBasket?: () => void;
}

export type CheckoutSubmissionResult =
  | { kind: 'demo_confirmed'; orderNo: string }
  | { kind: 'redirect'; checkoutUrl: string; orderNo: string; accessToken: string }
  | { kind: 'navigate_order'; orderNo: string; accessToken: string }
  | { kind: 'price_mismatch'; message: string }
  | { kind: 'error'; message: string; rotateIdempotencyKey?: boolean };

/**
 * Executes checkout submission with strict production fail-closed guarantees:
 *   - Demo checkout (`MockOrderService`) runs ONLY when `publicDemoMode === true`.
 *   - When `publicDemoMode === false`, ANY API failure (`network_error`, `404`, `5xx`, etc.)
 *     returns an error without creating a demo order, clearing the basket, or marking payment verified.
 *   - Real checkouts NEVER clear the basket or mark `paymentVerified: true` before backend Square verification.
 */
export async function executeCheckoutSubmission(
  input: CheckoutSubmissionInput,
  deps: CheckoutSubmissionDeps = {},
): Promise<CheckoutSubmissionResult> {
  const runSquareCheckout = deps.createCheckout ?? createSquareCheckout;
  const runDemoOrder = deps.demoOrderService ?? orderService;
  const persistPending = deps.savePending ?? savePendingCheckoutSession;
  const persistOrder = deps.saveOrder ?? saveLastOrder;
  const clearBasketFn = deps.clearBasket ?? (() => {});

  // Public Portfolio Demo Mode ONLY — never executes when publicDemoMode is false.
  if (input.publicDemoMode) {
    const demoOrder = await runDemoOrder.submit(
      {
        customer: { ...input.fields, time: input.displayTimeLabel },
        lines: input.lines,
        totals: input.displayTotals,
      },
      input.idempotencyKey,
    );
    persistOrder({
      ...demoOrder,
      subtotalStr: formatPrice(input.displayTotals.subtotal),
      taxStr: formatPrice(input.displayTotals.tax),
      totalStr: formatPrice(input.displayTotals.total),
      locationName: input.locationName,
      locationArea: input.locationArea,
      status: 'awaiting_payment',
      statusLabel: 'Demo — No payment processed',
      isDemo: true,
      paymentVerified: false,
    });
    clearBasketFn();
    return { kind: 'demo_confirmed', orderNo: demoOrder.no };
  }

  try {
    const session = await runSquareCheckout(
      {
        lines: toOrderLines(input.lines),
        customer: {
          name: input.fields.name.trim(),
          email: input.fields.email.trim(),
          ...(input.fields.phone.trim() ? { phone: input.fields.phone.trim() } : {}),
          ...(input.fields.notes.trim() ? { notes: input.fields.notes.trim() } : {}),
        },
        pickup: input.pickup,
        expectedSubtotal: input.authoritativeSubtotal,
      },
      input.idempotencyKey,
    );

    persistPending({
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      paymentLinkId: session.paymentLinkId,
      checkoutUrl: session.checkoutUrl,
      accessToken: session.accessToken,
      createdAt: session.createdAt,
    });

    persistOrder({
      no: session.orderNo,
      squareOrderId: session.squareOrderId,
      name: session.pickup.recipientName,
      time: session.pickup.displayTime.charAt(0).toLowerCase() + session.pickup.displayTime.slice(1),
      items: session.lines.map((l) => ({
        qty: l.qty,
        name: l.name,
        opts: l.optionsSummary,
        lineStr: formatPrice(l.lineTotal),
      })),
      subtotalStr: formatPrice(session.subtotal),
      taxStr: formatPrice(session.tax),
      ...(session.discount > 0 ? { discountStr: '-' + formatPrice(session.discount) } : {}),
      totalStr: formatPrice(session.total),
      createdAt: session.createdAt,
      status: session.status,
      statusLabel: session.lifecycle.label,
      paymentVerified: false,
      locationName: input.locationName,
      locationArea: input.locationArea,
      pickupAt: session.pickup.pickupAt,
      checkoutUrl: session.checkoutUrl,
      accessToken: session.accessToken,
      isDemo: false,
    });

    // Do NOT clear the basket before backend payment verification completes.
    if (/^https?:\/\//i.test(session.checkoutUrl)) {
      return {
        kind: 'redirect',
        checkoutUrl: session.checkoutUrl,
        orderNo: session.orderNo,
        accessToken: session.accessToken,
      };
    }
    return {
      kind: 'navigate_order',
      orderNo: session.orderNo,
      accessToken: session.accessToken,
    };
  } catch (err) {
    // NEVER fall back to MockOrderService on network_error, 404, or any API failure.
    if (err instanceof OrderApiError) {
      if (err.code === 'price_mismatch') {
        return {
          kind: 'price_mismatch',
          message:
            'Menu prices just updated in Square — we refreshed your order summary. Please review the updated total and continue.',
        };
      }
      if (err.code === 'network_error') {
        return {
          kind: 'error',
          message:
            'Unable to reach the checkout service. No order was placed and your basket has been saved — please check your connection and try again.',
        };
      }
      if (err.status === 404) {
        return {
          kind: 'error',
          message:
            'The checkout service is currently unavailable (404). No order was placed and your basket has been saved — please try again shortly.',
        };
      }
      return {
        kind: 'error',
        message: err.message || 'Could not start checkout right now. Your basket has been saved.',
        ...(err.code === 'idempotency_key_reused' ? { rotateIdempotencyKey: true } : {}),
      };
    }
    return {
      kind: 'error',
      message: 'Could not start checkout right now. No order was placed and your basket has been saved.',
    };
  }
}

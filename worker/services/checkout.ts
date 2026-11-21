/**
 * Checkout — PLANNED (Phase 3). Interface only; no endpoint exists and no payment is processed.
 *
 * Uses Square-hosted checkout (Checkout API → Payment Links: POST /v2/online-checkout/payment-links)
 * so card details never touch this site. Payment status arrives via a signed Square webhook
 * (verify the `x-square-hmacsha256-signature` header with a SQUARE_WEBHOOK_SIGNATURE_KEY secret).
 *
 * Planned endpoints:
 *   POST /api/checkout          → { checkoutUrl } for an order created by OrdersService
 *   POST /api/webhooks/square   → payment.updated / order.updated events
 */

import type { PricedOrder } from './orders';

export interface CheckoutSession {
  checkoutUrl: string;
  paymentLinkId: string;
  squareOrderId: string;
}

export interface CheckoutService {
  /** Creates a Square Payment Link for an already-priced order; redirects back to /order/:no. */
  createCheckout(order: PricedOrder, redirectUrl: string, idempotencyKey: string): Promise<CheckoutSession>;
  /** Verifies and handles a Square webhook delivery. Must reject unsigned/invalid requests. */
  handleWebhook(rawBody: string, signature: string, notificationUrl: string): Promise<void>;
}

/**
 * Square-Hosted Checkout, Payment Verification & Reconciliation Types (Phase 3).
 */

import type { QuoteLineRequest } from '../catalog/types';
import type { OrderNotificationSummary } from '../notifications/types';
import type {
  CreatedOrderLine,
  CustomerInput,
  OrderLifecycleState,
  OrderStateMapping,
  PickupInput,
  PickupMode,
} from '../orders/types';

export interface CreateCheckoutRequest {
  lines: QuoteLineRequest[];
  customer: CustomerInput;
  pickup: PickupInput;
  /** Optional pre-tax subtotal (cents) shown to the customer before submitting. */
  expectedSubtotal?: number;
  /** Optional idempotency key (can also be sent via the `Idempotency-Key` HTTP header). */
  idempotencyKey?: string;
}

export type PaymentAttemptStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'COMPLETED' | 'FAILED' | 'CANCELED';

/**
 * Durable record persisted in `CHECKOUT_STORE` (Cloudflare KV) and mirrored in Square Order `metadata`.
 * Never stores raw card numbers or raw customer `accessToken` (only `tokenHash` is persisted for verification,
 * plus the opaque `accessToken` only inside the idempotency replay record for identical-key retries).
 */
export interface CheckoutSessionRecord {
  orderNo: string;
  squareOrderId: string;
  paymentLinkId: string;
  checkoutUrl: string;
  longCheckoutUrl?: string;
  /** SHA-256 hex digest of the customer's unguessable order access token. */
  tokenHash: string;
  /** SHA-256 hex fingerprint of the canonical checkout request payload. */
  requestFingerprint: string;
  idempotencyScopeKey: string;
  environment: 'sandbox' | 'production';
  locationId: string;
  siteLocationId: string;
  locationName: string;
  timezone: string;
  status: OrderLifecycleState;
  lifecycle: OrderStateMapping;
  paymentVerified: boolean;
  kitchenEligible: boolean;
  /** Square Payment ID once a payment attempt is seen or verified. */
  paymentId?: string;
  lastPaymentStatus: PaymentAttemptStatus;
  /** Non-sensitive error code if a payment attempt failed (e.g. "CARD_DECLINED"). */
  lastFailureReason?: string;
  currency: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  netAmountDue: number;
  couponsSupported: boolean;
  lines: CreatedOrderLine[];
  pickup: {
    locationId: string;
    siteLocationId: string;
    locationName: string;
    timezone: string;
    mode: PickupMode;
    pickupAt: string;
    prepTimeMinutes: number;
    prepTimeDuration: string;
    displayTime: string;
    recipientName: string;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
  paidAt?: string;
  notifications?: OrderNotificationSummary;
}

/**
 * Response returned by `POST /api/checkout` when a checkout session is created or idempotently replayed.
 */
export interface CheckoutSessionResponse {
  orderNo: string;
  squareOrderId: string;
  paymentLinkId: string;
  /** Square-hosted checkout URL where the browser should redirect for payment. */
  checkoutUrl: string;
  /** Unguessable token required to view `/order/:orderNo?token=...` and query `/api/checkout/:orderNo`. */
  accessToken: string;
  /** Confirmation page path on this site (`/order/:orderNo?token=...`). */
  confirmationPath: string;
  status: OrderLifecycleState;
  lifecycle: OrderStateMapping;
  paymentVerified: boolean;
  kitchenEligible: boolean;
  environment: 'sandbox' | 'production';
  locationId: string;
  currency: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  netAmountDue: number;
  couponsSupported: boolean;
  lines: CreatedOrderLine[];
  pickup: CheckoutSessionRecord['pickup'];
  createdAt: string;
  idempotentReplay?: boolean;
}

/**
 * Customer-facing confirmation & status view returned by `GET /api/checkout/:orderNo?token=...`
 * and `POST /api/checkout/:orderNo/reconcile`.
 * Contains no card details, no raw email/phone, and no internal tokens.
 */
export interface CustomerOrderConfirmation {
  orderNo: string;
  squareOrderId: string;
  status: OrderLifecycleState;
  lifecycle: OrderStateMapping;
  paymentVerified: boolean;
  kitchenEligible: boolean;
  lastPaymentStatus: PaymentAttemptStatus;
  lastFailureReason?: string;
  /** Present only while the order is still `awaiting_payment` so the customer can resume payment. */
  checkoutUrl?: string;
  locationId: string;
  currency: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  netAmountDue: number;
  lines: {
    pid: string;
    name: string;
    variationName: string;
    qty: number;
    unitPrice: number;
    lineTotal: number;
    optionsSummary: string;
  }[];
  pickup: {
    locationId: string;
    siteLocationId: string;
    locationName: string;
    areaName: string;
    addressApproved?: boolean;
    locationAddress?: string | null;
    directionsUrl: string | null;
    contactEmail?: string;
    contactPhone?: string | null;
    timezone: string;
    mode: PickupMode;
    pickupAt: string;
    prepTimeMinutes: number;
    prepTimeDuration: string;
    displayTime: string;
    recipientName: string;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
  paidAt?: string;
  notifications?: OrderNotificationSummary;
}

export interface SquareWebhookPayload {
  merchant_id?: string;
  type?: string;
  event_id?: string;
  created_at?: string;
  data?: {
    type?: string;
    id?: string;
    object?: {
      payment?: {
        id?: string;
        order_id?: string;
        location_id?: string;
        status?: string;
      };
      order_updated?: {
        order_id?: string;
        location_id?: string;
        state?: string;
        version?: number;
      };
      order_fulfillment_updated?: {
        order_id?: string;
        location_id?: string;
        state?: string;
      };
      order?: {
        id?: string;
        location_id?: string;
        state?: string;
      };
    };
  };
}

export interface WebhookProcessResult {
  ok: true;
  eventId: string;
  eventType: string;
  duplicate: boolean;
  orderNo?: string;
  squareOrderId?: string;
  status?: OrderLifecycleState;
  paymentVerified?: boolean;
}

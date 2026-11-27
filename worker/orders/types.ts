/**
 * Order & Pickup domain types (Phase 2B).
 *
 * Defines:
 *   1. Application Order Lifecycle states and their mapping to Square's actual Order, Payment,
 *      and Fulfillment states.
 *   2. Location-specific Pickup Configuration (with development-only placeholder protection so
 *      unapproved hours/settings can never be activated in production).
 *   3. Order Creation & Retrieval contracts for POST /api/orders and GET /api/orders/:orderId.
 */

import type { QuoteIssue, QuoteLineRequest } from '../catalog/types';
import type { SquareFulfillmentState, SquareOrderState } from '../square/client';

/* ------------------------------------------------------------------ */
/* 1. Application Order Lifecycle & Square State Mapping              */
/* ------------------------------------------------------------------ */

/**
 * The café's application-level order lifecycle:
 *   Draft → Awaiting Payment → Paid → Preparing → Ready for Pickup → Completed
 * (plus terminal 'canceled').
 */
export type OrderLifecycleState =
  | 'draft'
  | 'awaiting_payment'
  | 'paid'
  | 'preparing'
  | 'ready_for_pickup'
  | 'completed'
  | 'canceled';

export interface OrderStateMapping {
  /** Application-level lifecycle status. */
  appState: OrderLifecycleState;
  /** Square's actual Order.state ('DRAFT' | 'OPEN' | 'COMPLETED' | 'CANCELED'). */
  squareOrderState: SquareOrderState;
  /** Square's actual OrderFulfillment.state ('PROPOSED' | 'RESERVED' | 'PREPARED' | 'COMPLETED' | 'CANCELED' | 'FAILED' | null). */
  squareFulfillmentState: SquareFulfillmentState | null;
  /** True ONLY when Square reports payment completed (tenders attached & net_amount_due_money === 0). */
  paymentVerified: boolean;
  /**
   * True ONLY when payment is verified AND the order is eligible to enter / stay in the barista
   * preparation queue. Unpaid orders are NEVER kitchen-eligible.
   */
  kitchenEligible: boolean;
  /** Customer-facing human-readable status label. */
  label: string;
}

/* ------------------------------------------------------------------ */
/* 2. Pickup Management & Location Policy                             */
/* ------------------------------------------------------------------ */

export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday .. 6 = Saturday

export interface DailyOperatingHours {
  /** True when the location is closed for the entire day of the week. */
  closed: boolean;
  /** 24-hour local opening time "HH:MM" (required when closed === false). */
  open: string;
  /** 24-hour local closing time "HH:MM" (required when closed === false). */
  close: string;
}

export interface PickupLocationPolicy {
  /** Square Location ID (e.g. "LSANDBOX123456"). */
  locationId: string;
  /** Website location identifier (e.g. "blush", "greenhouse", or "sandbox-default"). */
  siteLocationId: string;
  /** Display name of the pickup café. */
  name: string;
  /** IANA timezone of the café (e.g. "America/Chicago"). */
  timezone: string;
  /**
   * Safety flag: true ONLY when the café owner has explicitly approved these operating hours,
   * preparation times, and cutoff rules for live customers.
   * Development placeholder configs MUST set `businessApproved: false`, which prevents activation
   * when `APP_ENV === 'production'`.
   */
  businessApproved: boolean;
  /** Source of this policy. */
  source: 'development_placeholder' | 'business_approved';
  /** Master toggle for online pickup ordering at this location. */
  orderingEnabled: boolean;
  /** Whether ASAP pickup is offered when the location is currently open. */
  asapEnabled: boolean;
  /** Whether scheduled pickup slots are offered. */
  scheduledEnabled: boolean;
  /** Base preparation time in minutes for standard orders (1–4 items). */
  prepTimeMinutes: number;
  /** Item count above which extra preparation time is added. */
  largeOrderThresholdItems: number;
  /** Optional flat extra prep minutes added once total items exceed `largeOrderThresholdItems`. */
  largeOrderFlatExtraMinutes?: number;
  /** Additional preparation minutes added per item above `largeOrderThresholdItems`. */
  extraPrepMinutesPerItem: number;
  /** Maximum preparation time cap in minutes. */
  maxPrepTimeMinutes: number;
  /** Minimum advance notice (in minutes from `now`) required for scheduled pickup times. */
  minAdvanceMinutes: number;
  /** Maximum days ahead a customer may schedule a pickup (0 = same-day only). */
  maxAdvanceDays: number;
  /** Granularity of scheduled pickup slots in minutes (e.g. 15). */
  slotIntervalMinutes: number;
  /** Minutes before closing time after which no new orders are accepted for that day. */
  cutoffMinutesBeforeClose: number;
  /** Weekly schedule indexed by DayOfWeek (0 = Sunday .. 6 = Saturday). */
  operatingHours: Record<DayOfWeek, DailyOperatingHours>;
  /** Explicit closed dates / holidays in "YYYY-MM-DD" local date format. */
  closedDates: string[];
}

export type PickupMode = 'asap' | 'scheduled';

export interface PickupSlot {
  mode: PickupMode;
  /** RFC 3339 / ISO 8601 UTC timestamp for Square's `pickup_at`. */
  pickupAt: string;
  /** Human-readable label in the café's local timezone (e.g. "As soon as possible (~10 min)" or "Today at 2:15 PM"). */
  label: string;
  /** Local time "HH:MM" in the café's timezone. */
  localTime: string;
  /** Local date "YYYY-MM-DD" in the café's timezone. */
  localDate: string;
  /** Estimated preparation time in minutes. */
  prepTimeMinutes: number;
}

export interface PickupAvailability {
  locationId: string;
  siteLocationId: string;
  locationName: string;
  timezone: string;
  businessApproved: boolean;
  isDevelopmentPlaceholder: boolean;
  orderingEnabled: boolean;
  currentlyOpen: boolean;
  cutoffPassedForToday: boolean;
  prepTimeMinutes: number;
  minAdvanceMinutes: number;
  cutoffMinutesBeforeClose: number;
  asap: {
    available: boolean;
    reason?: PickupValidationCode;
    message?: string;
    slot?: PickupSlot;
  };
  scheduledSlots: PickupSlot[];
}

export type PickupValidationCode =
  | 'pickup_not_approved'
  | 'location_not_found'
  | 'location_disabled'
  | 'location_closed'
  | 'closed_date'
  | 'outside_hours'
  | 'cutoff_passed'
  | 'insufficient_notice'
  | 'too_far_in_advance'
  | 'asap_unavailable'
  | 'scheduled_unavailable'
  | 'invalid_pickup_time';

export interface ValidatedPickup {
  locationId: string;
  siteLocationId: string;
  locationName: string;
  timezone: string;
  mode: PickupMode;
  squareScheduleType: 'ASAP' | 'SCHEDULED';
  /** RFC 3339 timestamp sent to Square `pickup_details.pickup_at`. */
  pickupAt: string;
  /** ISO 8601 duration sent to Square `pickup_details.prep_time_duration` (e.g. "PT10M"). */
  prepTimeDuration: string;
  prepTimeMinutes: number;
  localDate: string;
  localTime: string;
  displayTime: string;
}

/* ------------------------------------------------------------------ */
/* 3. Order Creation & Retrieval Contracts                            */
/* ------------------------------------------------------------------ */

export interface CustomerInput {
  name: string;
  email: string;
  phone?: string;
  notes?: string;
}

export interface PickupInput {
  /** Optional location ID (Square location ID or website location ID); defaults to configured location. */
  locationId?: string;
  /** 'asap' | 'scheduled'. */
  mode: PickupMode;
  /** Required when mode === 'scheduled': RFC 3339 / ISO 8601 timestamp. */
  pickupAt?: string;
}

export interface CreateOrderRequest {
  lines: QuoteLineRequest[];
  customer: CustomerInput;
  pickup: PickupInput;
  /**
   * Optional pre-tax subtotal (cents) the customer saw before submitting.
   * When supplied, if the live Square Catalog subtotal differs, order creation is rejected with
   * 409 `price_mismatch` so the customer is never charged an unexpected amount.
   */
  expectedSubtotal?: number;
  /** Optional idempotency key (can also be sent via the `Idempotency-Key` HTTP header). */
  idempotencyKey?: string;
}

export interface ResolvedOrderModifier {
  kind: 'milk' | 'sweetness' | 'extras';
  optionId: string;
  name: string;
  squareModifierId: string;
  price: number;
}

export interface CreatedOrderLine {
  pid: string;
  name: string;
  variationId: string;
  variationName: string;
  squareVariationId: string;
  qty: number;
  baseUnitPrice: number;
  unitPrice: number;
  lineTotal: number;
  modifiers: ResolvedOrderModifier[];
  optionsSummary: string;
}

export interface CreatedOrder {
  /** Human-readable unique order reference (also stored in Square `reference_id`). */
  orderNo: string;
  /** Square's canonical Order ID. */
  squareOrderId: string;
  /** Application lifecycle status (always 'awaiting_payment' on initial creation in Phase 2B). */
  status: OrderLifecycleState;
  /** Detailed mapping between application state and Square Order/Payment/Fulfillment state. */
  lifecycle: OrderStateMapping;
  environment: 'sandbox' | 'production';
  locationId: string;
  currency: string;
  /** Amounts in integer cents from Square + authoritative Square Catalog. */
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  netAmountDue: number;
  lines: CreatedOrderLine[];
  pickup: {
    locationId: string;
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
  /** True when this response was served from the idempotency ledger on a duplicate/retry request. */
  idempotentReplay?: boolean;
}

export interface OrderFieldIssue {
  field: string;
  code: string;
  message: string;
}

export type OrderErrorDetails = {
  issues?: (QuoteIssue | OrderFieldIssue)[];
  pickupCode?: PickupValidationCode;
  expectedSubtotal?: number;
  actualSubtotal?: number;
  currency?: string;
};

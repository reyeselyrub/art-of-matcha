/**
 * Square-Hosted Checkout, Payment Verification, Webhook & Reconciliation Service (Phase 3).
 *
 * Architectural highlights:
 *   1. Single Canonical Square Order:
 *      `createCheckoutSession()` runs the non-persistent `prepareOrderSpec()` step (fresh Square
 *      Catalog & Location verification) and passes the `SquareOrderInput` directly to Square's
 *      `CreatePaymentLink` (`POST /v2/online-checkout/payment-links`). Square creates both the
 *      Payment Link and the single authoritative Square Order in one atomic call — avoiding duplicate
 *      Square Orders.
 *   2. Authoritative Server-Side Payment Verification:
 *      The success redirect (`/order/:orderNo?token=...`) never marks an order as paid on its own.
 *      Only `reconcileCheckoutOrder()` — invoked by a signed Square webhook or active server-side
 *      reconciliation — can mark an order as paid after fetching the live Square Order
 *      (`GET /v2/orders/{id}`) and Square Payment (`GET /v2/payments/{id}`) and verifying location,
 *      order association, currency, amount (`>= order.total_money`), `net_amount_due_money === 0`,
 *      and `payment.status === 'COMPLETED'`.
 *   3. Kitchen Release Gate:
 *      Only after payment is verified does `reconcileCheckoutOrder()` transition the Square Order's
 *      PICKUP fulfillment from `PROPOSED` to `RESERVED` (`PUT /v2/orders/{id}`), making the paid
 *      order eligible for café preparation (`kitchenEligible: true`).
 */

import { resolveCafeLocation } from '../locations/config';
import type { AppConfig, KVNamespaceBinding } from '../env';
import { ApiError } from '../http/errors';
import type { Logger } from '../lib/log';
import {
  dequeuePendingNotification,
  dispatchOrderNotification,
  listPendingNotifications,
  loadOrderNotificationSummary,
} from '../notifications/service';
import { sha256Hex as idemSha256 } from './store';
import { deriveOrderLifecycle } from '../orders/lifecycle';
import { buildDefaultPickupPolicies } from '../orders/pickup';
import { mapSquareUpstreamError, prepareOrderSpec } from '../orders/service';
import type { CreatedOrderLine, PickupLocationPolicy } from '../orders/types';
import {
  SquareApiError,
  SquareClient,
  type SquareOrder,
  type SquarePayment,
} from '../square/client';
import { verifySquareWebhookSignature } from '../square/webhook';
import {
  deriveOrderAccessToken,
  executeIdempotentCheckout,
  isWebhookEventProcessed,
  loadCheckoutSessionByOrderNo,
  loadCheckoutSessionBySquareOrderId,
  markWebhookEventProcessed,
  saveCheckoutSessionRecord,
  verifyOrderAccessToken,
} from './store';
import type {
  CheckoutSessionRecord,
  CheckoutSessionResponse,
  CreateCheckoutRequest,
  CustomerOrderConfirmation,
  PaymentAttemptStatus,
  SquareWebhookPayload,
  WebhookProcessResult,
} from './types';

function locationMetaFor(config: AppConfig | undefined, siteLocationId: string, fallbackName: string) {
  if (config) {
    const loc = resolveCafeLocation(config, siteLocationId);
    return {
      displayName: loc.name,
      areaName: loc.area,
      addressApproved: loc.addressApproved,
      locationAddress: loc.address,
      directionsUrl: loc.directionsUrl,
      contactEmail: loc.contactEmail,
      contactPhone: loc.contactPhone,
    };
  }
  return {
    displayName: fallbackName.replace(/\s*\(Sandbox Placeholder\)\s*/i, ''),
    areaName: '',
    addressApproved: false,
    locationAddress: null,
    directionsUrl: null,
    contactEmail: 'hello@artofmatcha.example',
    contactPhone: null,
  };
}

export interface CreateCheckoutSessionOptions {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  request: CreateCheckoutRequest;
  idempotencyKey: string;
  origin: string;
  now?: Date;
  policies?: PickupLocationPolicy[];
  log?: Logger;
}

/**
 * Validates the basket and pickup slot against fresh Square Catalog data, then creates an
 * idempotent Square-hosted Payment Link and single canonical Square Order.
 */
export async function createCheckoutSession(
  opts: CreateCheckoutSessionOptions,
): Promise<{ response: CheckoutSessionResponse; replayed: boolean }> {
  const { config, kv, request, idempotencyKey, origin } = opts;
  const now = opts.now ?? new Date();

  if (config.issues.length > 0) {
    throw new ApiError(503, 'checkout_unavailable', 'Online checkout is not configured yet.');
  }
  if (config.square.environment !== 'sandbox') {
    throw new ApiError(
      503,
      'checkout_not_active',
      'Live production payments are disabled until business-owner sign-off (Phase 3 runs exclusively on Square Sandbox).',
    );
  }

  const defaultLocationId = config.square.locationId!;
  const { accessToken, tokenHash } = await deriveOrderAccessToken(
    idempotencyKey,
    defaultLocationId,
    config.square.accessToken!,
  );

  // Run non-persistent order preparation & validation first (Validates inputs, pickup, and fresh catalog)
  const prepared = await prepareOrderSpec({
    config,
    fetch: opts.fetch,
    request,
    idempotencyKey,
    now,
    policies: opts.policies,
    extraMetadata: {
      aom_token_hash: tokenHash,
    },
  });

  const checkoutScopeKey = `checkout:${prepared.scopeKey}`;

  return executeIdempotentCheckout({
    kv,
    scopeKey: checkoutScopeKey,
    fingerprint: prepared.fingerprint,
    accessToken,
    work: async (): Promise<CheckoutSessionRecord> => {
      const {
        square,
        policy,
        customer,
        validatedPickup,
        resolvedLines,
        authoritativeSubtotal,
        currency,
        orderNo,
        squareOrderInput,
      } = prepared;

      const linkDigest = await idemSha256(`aom-plink-v1:${policy.locationId}:${idempotencyKey}`);
      const paymentLinkIdemKey = `aom-chk-${linkDigest.slice(0, 36)}`;
      const redirectUrl = `${origin.replace(/\/$/, '')}/order/${encodeURIComponent(orderNo)}?token=${encodeURIComponent(accessToken)}`;

      const baseLinkInput = {
        idempotency_key: paymentLinkIdemKey,
        description: `Art of Matcha Pickup Order ${orderNo}`,
        order: squareOrderInput,
        checkout_options: {
          redirect_url: redirectUrl,
          ask_for_shipping_address: false,
          enable_coupon: true,
          accepted_payment_methods: {
            apple_pay: true,
            google_pay: true,
            cash_app_pay: true,
            afterpay_clearpay: false,
          },
        },
      };

      let linkRes;
      let couponsSupported = true;
      try {
        linkRes = await square.createPaymentLink(baseLinkInput);
      } catch (e) {
        // If the Square account tier does not allow enable_coupon in checkout_options, fallback gracefully
        if (
          e instanceof SquareApiError &&
          (e.status === 400 || e.status === 422) &&
          e.errors.some((err) => (err.field ?? '').includes('enable_coupon') || (err.detail ?? '').toLowerCase().includes('coupon'))
        ) {
          couponsSupported = false;
          const fallbackDigest = await idemSha256(`aom-plink-nocoupon-v1:${policy.locationId}:${idempotencyKey}`);
          const { enable_coupon: _omit, ...restCheckoutOpts } = baseLinkInput.checkout_options;
          void _omit;
          try {
            linkRes = await square.createPaymentLink({
              ...baseLinkInput,
              idempotency_key: `aom-chk-${fallbackDigest.slice(0, 36)}`,
              checkout_options: restCheckoutOpts,
            });
          } catch (e2) {
            mapSquareUpstreamError(e2);
          }
        } else {
          mapSquareUpstreamError(e);
        }
      }

      const paymentLink = linkRes.payment_link;
      const squareOrderId = paymentLink.order_id;
      let sqOrder: SquareOrder | undefined = linkRes.related_resources?.orders?.find((o) => o.id === squareOrderId);
      if (!sqOrder) {
        try {
          sqOrder = await square.retrieveOrder(squareOrderId);
        } catch (e) {
          mapSquareUpstreamError(e);
        }
      }

      const tax = sqOrder.total_tax_money?.amount ?? 0;
      const discount = sqOrder.total_discount_money?.amount ?? 0;
      const total = sqOrder.total_money?.amount ?? authoritativeSubtotal + tax - discount;
      const netAmountDue = sqOrder.net_amount_due_money?.amount ?? total;
      const lifecycle = deriveOrderLifecycle(sqOrder, { paymentVerified: false });
      const createdIso = sqOrder.created_at ?? paymentLink.created_at ?? now.toISOString();

      return {
        orderNo: sqOrder.reference_id || orderNo,
        squareOrderId: sqOrder.id,
        paymentLinkId: paymentLink.id,
        checkoutUrl: paymentLink.url,
        ...(paymentLink.long_url ? { longCheckoutUrl: paymentLink.long_url } : {}),
        tokenHash,
        requestFingerprint: prepared.fingerprint,
        idempotencyScopeKey: checkoutScopeKey,
        environment: config.square.environment,
        locationId: policy.locationId,
        siteLocationId: validatedPickup.siteLocationId,
        locationName: policy.name,
        timezone: policy.timezone,
        status: lifecycle.appState,
        lifecycle,
        paymentVerified: false,
        kitchenEligible: false,
        lastPaymentStatus: 'NONE',
        currency: sqOrder.total_money?.currency ?? currency,
        subtotal: authoritativeSubtotal,
        tax,
        discount,
        total,
        netAmountDue,
        couponsSupported,
        lines: resolvedLines,
        pickup: {
          locationId: policy.locationId,
          siteLocationId: validatedPickup.siteLocationId,
          locationName: policy.name,
          timezone: policy.timezone,
          mode: validatedPickup.mode,
          pickupAt: validatedPickup.pickupAt,
          prepTimeMinutes: validatedPickup.prepTimeMinutes,
          prepTimeDuration: validatedPickup.prepTimeDuration,
          displayTime: validatedPickup.displayTime,
          recipientName: customer.name.split(/\s+/)[0] || customer.name,
          ...(customer.notes ? { notes: customer.notes } : {}),
        },
        createdAt: createdIso,
        updatedAt: createdIso,
      };
    },
  });
}

/**
 * Rebuilds a `CheckoutSessionRecord` from a raw Square Order when KV is cold or on another isolate.
 */
function reconstructSessionFromSquareOrder(
  sqOrder: SquareOrder,
  config: AppConfig,
): CheckoutSessionRecord {
  const orderNo = sqOrder.reference_id ?? sqOrder.metadata?.aom_order_no ?? sqOrder.id;
  const siteLocationId = sqOrder.metadata?.aom_site_location ?? 'blush';
  const policies = buildDefaultPickupPolicies(sqOrder.location_id);
  const policy = policies.find((p) => p.siteLocationId === siteLocationId) ?? policies[0];
  const fulfillment = sqOrder.fulfillments?.find((f) => f.type === 'PICKUP') ?? sqOrder.fulfillments?.[0];
  const pd = fulfillment?.pickup_details;

  const tax = sqOrder.total_tax_money?.amount ?? 0;
  const discount = sqOrder.total_discount_money?.amount ?? 0;
  const total = sqOrder.total_money?.amount ?? 0;
  const subtotal = Math.max(0, total - tax + discount);
  const lifecycle = deriveOrderLifecycle(sqOrder);

  const lines: CreatedOrderLine[] = (sqOrder.line_items ?? []).map((li, i) => {
    const qty = Number(li.quantity) || 1;
    const lineTotal = li.gross_sales_money?.amount ?? li.total_money?.amount ?? 0;
    const unitPrice = Math.round(lineTotal / qty);
    const modNames = (li.modifiers ?? []).map((m) => m.name ?? '').filter(Boolean);
    return {
      pid: `item-${i + 1}`,
      name: li.name ?? 'Item',
      variationId: 'regular',
      variationName: li.variation_name ?? 'Regular',
      squareVariationId: li.catalog_object_id ?? '',
      qty,
      baseUnitPrice: li.base_price_money?.amount ?? unitPrice,
      unitPrice,
      lineTotal,
      modifiers: (li.modifiers ?? []).map((m) => ({
        kind: 'extras',
        optionId: m.catalog_object_id ?? 'mod',
        name: m.name ?? 'Modifier',
        squareModifierId: m.catalog_object_id ?? '',
        price: m.base_price_money?.amount ?? 0,
      })),
      optionsSummary: modNames.join(' · ') || 'As made',
    };
  });

  const fullName = pd?.recipient?.display_name ?? 'Guest';
  const firstName = fullName.trim().split(/\s+/)[0] || 'Guest';
  const mode = sqOrder.metadata?.aom_pickup_mode === 'scheduled' || pd?.schedule_type === 'SCHEDULED' ? 'scheduled' : 'asap';
  const createdIso = sqOrder.created_at ?? new Date().toISOString();

  return {
    orderNo,
    squareOrderId: sqOrder.id,
    paymentLinkId: sqOrder.metadata?.aom_payment_link_id ?? '',
    checkoutUrl: '',
    tokenHash: sqOrder.metadata?.aom_token_hash ?? '',
    requestFingerprint: '',
    idempotencyScopeKey: '',
    environment: config.square.environment,
    locationId: sqOrder.location_id,
    siteLocationId,
    locationName: policy?.name ?? 'Art of Matcha Café',
    timezone: policy?.timezone ?? 'America/Chicago',
    status: lifecycle.appState,
    lifecycle,
    paymentVerified: lifecycle.paymentVerified,
    kitchenEligible: lifecycle.kitchenEligible,
    lastPaymentStatus: lifecycle.paymentVerified ? 'COMPLETED' : 'NONE',
    currency: sqOrder.total_money?.currency ?? 'USD',
    subtotal,
    tax,
    discount,
    total,
    netAmountDue: sqOrder.net_amount_due_money?.amount ?? (lifecycle.paymentVerified ? 0 : total),
    couponsSupported: true,
    lines,
    pickup: {
      locationId: sqOrder.location_id,
      siteLocationId,
      locationName: policy?.name ?? 'Art of Matcha Café',
      timezone: policy?.timezone ?? 'America/Chicago',
      mode,
      pickupAt: pd?.pickup_at ?? createdIso,
      prepTimeMinutes: 10,
      prepTimeDuration: pd?.prep_time_duration ?? 'PT10M',
      displayTime: mode === 'asap' ? 'As soon as possible (~10 min)' : (pd?.pickup_at ?? 'Scheduled'),
      recipientName: firstName,
      ...(pd?.note ? { notes: pd.note } : {}),
    },
    createdAt: createdIso,
    updatedAt: sqOrder.updated_at ?? createdIso,
  };
}

export interface ReconcileOrderOptions {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  orderNo?: string;
  squareOrderId?: string;
  paymentIdHint?: string;
  log?: Logger;
}

/**
 * Authoritative Payment Verification & Order Reconciliation (Step 4, Step 5, Step 7).
 *
 * Fetches the live Square Order and any linked Square Payment directly from Square's REST API,
 * validates location, order association, currency, amount, and payment status, and transitions
 * the pickup fulfillment from `PROPOSED` to `RESERVED` once payment is verified `COMPLETED`.
 */
export async function reconcileCheckoutOrder(
  opts: ReconcileOrderOptions,
): Promise<CheckoutSessionRecord> {
  const { config, kv, paymentIdHint, log } = opts;
  if (config.issues.length > 0) {
    throw new ApiError(503, 'checkout_unavailable', 'Online checkout is not configured yet.');
  }

  const square = new SquareClient({
    environment: config.square.environment,
    accessToken: config.square.accessToken!,
    fetch: opts.fetch,
  });

  // 1. Locate existing session record in KV / memory
  let session: CheckoutSessionRecord | null = null;
  if (opts.orderNo) {
    session = await loadCheckoutSessionByOrderNo(kv, opts.orderNo);
  }
  if (!session && opts.squareOrderId) {
    session = await loadCheckoutSessionBySquareOrderId(kv, opts.squareOrderId);
  }

  // If we only have paymentIdHint (e.g. from a payment.updated webhook before order id was indexed), fetch the payment first
  let hintedPayment: SquarePayment | null = null;
  if (paymentIdHint) {
    try {
      hintedPayment = await square.retrievePayment(paymentIdHint);
    } catch (e) {
      if (!(e instanceof SquareApiError && e.status === 404)) {
        mapSquareUpstreamError(e);
      }
    }
  }

  const targetSquareOrderId =
    session?.squareOrderId ?? opts.squareOrderId ?? hintedPayment?.order_id;

  let sqOrder: SquareOrder | null = null;
  if (targetSquareOrderId) {
    try {
      sqOrder = await square.retrieveOrder(targetSquareOrderId);
    } catch (e) {
      if (e instanceof SquareApiError && e.status === 404) {
        throw new ApiError(404, 'order_not_found', 'Order not found in Square.');
      }
      mapSquareUpstreamError(e);
    }
  } else if (opts.orderNo) {
    // Fallback recovery: search Square Orders at the configured location by reference_id
    try {
      const found = await square.searchOrders([config.square.locationId!]);
      sqOrder =
        found.find(
          (o) => o.reference_id === opts.orderNo || o.metadata?.aom_order_no === opts.orderNo,
        ) ?? null;
    } catch (e) {
      mapSquareUpstreamError(e);
    }
  }

  if (!sqOrder) {
    throw new ApiError(404, 'order_not_found', 'We could not find an order matching that reference.');
  }

  if (!session) {
    session = reconstructSessionFromSquareOrder(sqOrder, config);
  }

  // 2. Validate location ownership
  const expectedLocationId = config.square.locationId!;
  if (sqOrder.location_id !== expectedLocationId) {
    log?.warn('reconcile_location_mismatch', {
      squareOrderId: sqOrder.id,
      orderLocationId: sqOrder.location_id,
      expectedLocationId,
    });
    throw new ApiError(422, 'location_mismatch', 'Order location does not match the configured café location.');
  }

  // 3. Collect and inspect all candidate Square Payments for this Order
  const candidatePaymentIds = new Set<string>();
  if (paymentIdHint) candidatePaymentIds.add(paymentIdHint);
  for (const tender of sqOrder.tenders ?? []) {
    if (tender.payment_id) candidatePaymentIds.add(tender.payment_id);
    else if (tender.id) candidatePaymentIds.add(tender.id);
  }
  if (session.paymentId) candidatePaymentIds.add(session.paymentId);

  const payments: SquarePayment[] = [];
  for (const pid of candidatePaymentIds) {
    if (hintedPayment && hintedPayment.id === pid) {
      payments.push(hintedPayment);
      continue;
    }
    try {
      payments.push(await square.retrievePayment(pid));
    } catch (e) {
      // If a tender id is an internal Square tender rather than a /v2/payments id, ignore 404
      if (!(e instanceof SquareApiError && e.status === 404)) {
        mapSquareUpstreamError(e);
      }
    }
  }

  const orderCurrency = sqOrder.total_money?.currency ?? session.currency;
  const orderTotal = sqOrder.total_money?.amount ?? session.total;
  const orderTax = sqOrder.total_tax_money?.amount ?? session.tax;
  const orderDiscount = sqOrder.total_discount_money?.amount ?? session.discount;
  const orderDue = sqOrder.net_amount_due_money?.amount;

  let verifiedPayment: SquarePayment | null = null;
  let latestAttemptStatus: PaymentAttemptStatus = session.lastPaymentStatus;
  let latestFailureReason: string | undefined = session.lastFailureReason;
  let latestAttemptPaymentId: string | undefined = session.paymentId;

  for (const p of payments) {
    // Validate payment belongs to this location and this order
    if (p.location_id && p.location_id !== expectedLocationId) {
      log?.warn('payment_location_mismatch', { paymentId: p.id, squareOrderId: sqOrder.id });
      throw new ApiError(422, 'payment_location_mismatch', 'Payment location does not match the order location.');
    }
    if (p.order_id && p.order_id !== sqOrder.id) {
      log?.warn('payment_order_mismatch', {
        paymentId: p.id,
        paymentOrderId: p.order_id,
        expectedOrderId: sqOrder.id,
      });
      throw new ApiError(422, 'payment_order_mismatch', 'Payment does not belong to this order.');
    }
    if (p.amount_money?.currency && p.amount_money.currency !== orderCurrency) {
      log?.warn('payment_currency_mismatch', { paymentId: p.id, currency: p.amount_money.currency });
      throw new ApiError(422, 'payment_currency_mismatch', 'Payment currency does not match the order currency.');
    }

    const st = (p.status ?? 'PENDING').toUpperCase();
    latestAttemptPaymentId = p.id;

    if (st === 'COMPLETED') {
      const paidCents = p.amount_money?.amount ?? p.total_money?.amount ?? 0;
      if (orderTotal > 0 && paidCents >= orderTotal && (orderDue === undefined || orderDue === 0)) {
        verifiedPayment = p;
        latestAttemptStatus = 'COMPLETED';
        latestFailureReason = undefined;
        break;
      }
    } else if (st === 'FAILED' || st === 'CANCELED') {
      if (!verifiedPayment) {
        latestAttemptStatus = st as PaymentAttemptStatus;
        latestFailureReason =
          p.card_details?.errors?.[0]?.code ??
          (st === 'FAILED' ? 'PAYMENT_DECLINED' : 'PAYMENT_CANCELED');
      }
    } else if (st === 'APPROVED' || st === 'PENDING') {
      if (!verifiedPayment) {
        latestAttemptStatus = st as PaymentAttemptStatus;
      }
    }
  }

  // Also check if the order has completed tenders covering the full amount and no conflicting payment error
  const tenderCovered =
    !verifiedPayment &&
    payments.length === 0 &&
    (sqOrder.tenders?.length ?? 0) > 0 &&
    orderTotal > 0 &&
    (orderDue === undefined || orderDue === 0) &&
    (sqOrder.tenders ?? []).reduce((s, t) => s + (t.amount_money?.amount ?? 0), 0) >= orderTotal;

  const isPaid = Boolean(verifiedPayment) || tenderCovered;

  // 4. If payment is verified and fulfillment is still PROPOSED, transition fulfillment to RESERVED
  //    so the order is released to Square POS / KDS for barista preparation!
  const fulfillment = sqOrder.fulfillments?.find((f) => f.type === 'PICKUP') ?? sqOrder.fulfillments?.[0];
  const initialRecipient = fulfillment?.pickup_details?.recipient;
  if (isPaid && sqOrder.state === 'OPEN' && fulfillment && fulfillment.state === 'PROPOSED') {
    const reserveIdem = await idemSha256(`aom-reserve-v1:${sqOrder.id}`);
    try {
      sqOrder = await square.updateOrder(sqOrder.id, `aom-res-${reserveIdem.slice(0, 36)}`, {
        location_id: sqOrder.location_id,
        version: sqOrder.version ?? 1,
        fulfillments: [
          {
            ...fulfillment,
            uid: fulfillment.uid ?? 'pickup-primary',
            type: 'PICKUP',
            state: 'RESERVED',
          },
        ],
        metadata: {
          ...(sqOrder.metadata ?? {}),
          aom_app_state: 'preparing',
          ...(verifiedPayment?.id ? { aom_paid_payment_id: verifiedPayment.id } : {}),
        },
      });
    } catch (e) {
      // If a concurrent webhook already updated the order version, re-fetch the latest order
      if (e instanceof SquareApiError && (e.status === 409 || e.code === 'VERSION_MISMATCH')) {
        sqOrder = await square.retrieveOrder(sqOrder.id);
      } else {
        mapSquareUpstreamError(e);
      }
    }
  }

  // 5. Monotonic lifecycle guard: once an order was already verified paid, an out-of-order
  //    earlier webhook cannot downgrade it back to awaiting_payment unless the order was CANCELED.
  const effectivePaid = isPaid || (session.paymentVerified && sqOrder.state !== 'CANCELED');
  const lifecycle = deriveOrderLifecycle(sqOrder, { paymentVerified: effectivePaid });

  const nowIso = new Date().toISOString();
  const updatedRecord: CheckoutSessionRecord = {
    ...session,
    squareOrderId: sqOrder.id,
    status: lifecycle.appState,
    lifecycle,
    paymentVerified: lifecycle.paymentVerified,
    kitchenEligible: lifecycle.kitchenEligible,
    ...(verifiedPayment?.id || latestAttemptPaymentId
      ? { paymentId: verifiedPayment?.id ?? latestAttemptPaymentId }
      : {}),
    lastPaymentStatus: lifecycle.paymentVerified ? 'COMPLETED' : latestAttemptStatus,
    ...(lifecycle.paymentVerified ? { lastFailureReason: undefined } : latestFailureReason ? { lastFailureReason: latestFailureReason } : {}),
    currency: orderCurrency,
    tax: orderTax,
    discount: orderDiscount,
    total: orderTotal,
    netAmountDue: lifecycle.paymentVerified ? 0 : (orderDue ?? orderTotal),
    updatedAt: nowIso,
    ...(lifecycle.paymentVerified
      ? { paidAt: session.paidAt ?? verifiedPayment?.updated_at ?? nowIso }
      : {}),
  };

  // 6. Trigger idempotent customer email notifications based on verified lifecycle state:
  //    - `order_confirmed`: sent ONLY after payment is verified (`paymentVerified === true`).
  //    - `order_ready`:     sent ONLY when payment is verified AND fulfillment is `PREPARED` (`ready_for_pickup`).
  if (updatedRecord.paymentVerified) {
    const locMeta = locationMetaFor(config, updatedRecord.siteLocationId, updatedRecord.locationName);
    const recipient =
      (sqOrder.fulfillments?.find((f) => f.type === 'PICKUP') ?? sqOrder.fulfillments?.[0])
        ?.pickup_details?.recipient ?? initialRecipient;

    await dispatchOrderNotification({
      config,
      kv,
      fetch: opts.fetch,
      square,
      sqOrder,
      session: updatedRecord,
      kind: 'order_confirmed',
      recipientEmail: recipient?.email_address,
      recipientFullName: recipient?.display_name,
      locationDisplayName: locMeta.displayName,
      locationArea: locMeta.areaName,
      directionsUrl: locMeta.directionsUrl,
      log,
    });

    if (
      updatedRecord.status === 'ready_for_pickup' ||
      updatedRecord.lifecycle.squareFulfillmentState === 'PREPARED'
    ) {
      await dispatchOrderNotification({
        config,
        kv,
        fetch: opts.fetch,
        square,
        sqOrder,
        session: updatedRecord,
        kind: 'order_ready',
        recipientEmail: recipient?.email_address,
        recipientFullName: recipient?.display_name,
        locationDisplayName: locMeta.displayName,
        locationArea: locMeta.areaName,
        directionsUrl: locMeta.directionsUrl,
        log,
      });
    }
  }

  updatedRecord.notifications = await loadOrderNotificationSummary(
    kv,
    updatedRecord.orderNo,
    sqOrder,
  );

  await saveCheckoutSessionRecord(kv, updatedRecord);
  return updatedRecord;
}

/**
 * Formats a `CheckoutSessionRecord` into the customer-facing confirmation payload.
 */
export function toCustomerConfirmation(
  record: CheckoutSessionRecord,
  config?: AppConfig,
): CustomerOrderConfirmation {
  const locMeta = locationMetaFor(config, record.siteLocationId, record.locationName);
  return {
    orderNo: record.orderNo,
    squareOrderId: record.squareOrderId,
    status: record.status,
    lifecycle: record.lifecycle,
    paymentVerified: record.paymentVerified,
    kitchenEligible: record.kitchenEligible,
    lastPaymentStatus: record.lastPaymentStatus,
    ...(record.lastFailureReason ? { lastFailureReason: record.lastFailureReason } : {}),
    ...(!record.paymentVerified && record.status === 'awaiting_payment' && record.checkoutUrl
      ? { checkoutUrl: record.checkoutUrl }
      : {}),
    locationId: record.locationId,
    currency: record.currency,
    subtotal: record.subtotal,
    tax: record.tax,
    discount: record.discount,
    total: record.total,
    netAmountDue: record.netAmountDue,
    lines: record.lines.map((l) => ({
      pid: l.pid,
      name: l.name,
      variationName: l.variationName,
      qty: l.qty,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
      optionsSummary: l.optionsSummary,
    })),
    pickup: {
      locationId: record.pickup.locationId,
      siteLocationId: record.pickup.siteLocationId,
      locationName: locMeta.displayName,
      areaName: locMeta.areaName,
      addressApproved: locMeta.addressApproved,
      locationAddress: locMeta.locationAddress,
      directionsUrl: locMeta.directionsUrl,
      contactEmail: locMeta.contactEmail,
      contactPhone: locMeta.contactPhone,
      timezone: record.pickup.timezone,
      mode: record.pickup.mode,
      pickupAt: record.pickup.pickupAt,
      prepTimeMinutes: record.pickup.prepTimeMinutes,
      prepTimeDuration: record.pickup.prepTimeDuration,
      displayTime: record.pickup.displayTime,
      recipientName: record.pickup.recipientName,
      ...(record.pickup.notes ? { notes: record.pickup.notes } : {}),
    },
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.paidAt ? { paidAt: record.paidAt } : {}),
    ...(record.notifications ? { notifications: record.notifications } : {}),
  };
}

/**
 * Verifies the customer's unguessable `accessToken` and returns the confirmation state,
 * reconciling with Square when requested or when still awaiting payment.
 */
export async function getCustomerOrderConfirmation(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  orderNo: string;
  accessToken: string | null | undefined;
  reconcile?: boolean;
  log?: Logger;
}): Promise<CustomerOrderConfirmation> {
  const { config, kv, orderNo, accessToken, log } = opts;
  if (config.issues.length > 0) {
    throw new ApiError(503, 'checkout_unavailable', 'Online checkout is not configured yet.');
  }
  if (!/^AOM-[A-Za-z0-9-]{4,40}$/.test(orderNo)) {
    throw new ApiError(400, 'invalid_order_no', 'Invalid order number format.');
  }

  let session = await loadCheckoutSessionByOrderNo(kv, orderNo);
  if (!session) {
    // Recover from Square if KV does not have it in this isolate
    session = await reconcileCheckoutOrder({
      config,
      kv,
      fetch: opts.fetch,
      orderNo,
      log,
    });
  }

  const validToken = await verifyOrderAccessToken(accessToken, session.tokenHash);
  if (!validToken) {
    throw new ApiError(
      403,
      'invalid_order_token',
      'A valid order access token is required to view this order confirmation.',
    );
  }

  if (opts.reconcile || session.status === 'awaiting_payment') {
    session = await reconcileCheckoutOrder({
      config,
      kv,
      fetch: opts.fetch,
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      log,
    });
  }

  return toCustomerConfirmation(session, config);
}

/**
 * Verifies and processes a signed Square webhook delivery (`POST /api/webhooks/square`).
 */
export async function processSquareWebhook(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  rawBody: string;
  signatureHeader: string | null | undefined;
  requestUrl: string;
  log?: Logger;
}): Promise<WebhookProcessResult> {
  const { config, kv, rawBody, signatureHeader, requestUrl, log } = opts;

  if (!config.square.webhookSignatureKey) {
    throw new ApiError(
      503,
      'webhook_not_configured',
      'Square webhook signature key is not configured on the server.',
    );
  }

  const notificationUrl = config.square.webhookNotificationUrl ?? requestUrl;
  const verified = await verifySquareWebhookSignature({
    rawBody,
    signatureHeader,
    signatureKey: config.square.webhookSignatureKey,
    notificationUrl,
  });

  if (!verified) {
    log?.warn('webhook_signature_invalid', { path: '/api/webhooks/square' });
    throw new ApiError(401, 'invalid_webhook_signature', 'Webhook signature verification failed.');
  }

  let payload: SquareWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as SquareWebhookPayload;
  } catch {
    throw new ApiError(400, 'invalid_json', 'Webhook payload is not valid JSON.');
  }

  const eventId = typeof payload?.event_id === 'string' ? payload.event_id.trim() : '';
  const eventType = typeof payload?.type === 'string' ? payload.type.trim() : '';
  if (!eventId || !eventType) {
    throw new ApiError(400, 'invalid_webhook_payload', 'Webhook payload must include event_id and type.');
  }

  // Deduplicate already-processed webhook event deliveries
  if (await isWebhookEventProcessed(kv, eventId)) {
    log?.info('webhook_duplicate_ignored', { eventId, eventType });
    return {
      ok: true,
      eventId,
      eventType,
      duplicate: true,
    };
  }

  const obj = payload.data?.object ?? {};
  const paymentObj = obj.payment;
  const orderUpdatedObj = obj.order_updated;
  const fulfillmentUpdatedObj = obj.order_fulfillment_updated;
  const orderObj = obj.order;

  const paymentIdHint =
    paymentObj?.id ?? (payload.data?.type === 'payment' ? payload.data?.id : undefined);
  const squareOrderId =
    paymentObj?.order_id ??
    orderUpdatedObj?.order_id ??
    fulfillmentUpdatedObj?.order_id ??
    orderObj?.id ??
    (payload.data?.type === 'order' ? payload.data?.id : undefined);

  const eventLocationId =
    paymentObj?.location_id ??
    orderUpdatedObj?.location_id ??
    fulfillmentUpdatedObj?.location_id ??
    orderObj?.location_id;

  if (eventLocationId && config.square.locationId && eventLocationId !== config.square.locationId) {
    log?.warn('webhook_location_ignored', { eventId, eventType, eventLocationId });
    await markWebhookEventProcessed(kv, {
      eventId,
      eventType,
      processedAt: new Date().toISOString(),
    });
    return {
      ok: true,
      eventId,
      eventType,
      duplicate: false,
    };
  }

  if (!squareOrderId && !paymentIdHint) {
    await markWebhookEventProcessed(kv, {
      eventId,
      eventType,
      processedAt: new Date().toISOString(),
    });
    return {
      ok: true,
      eventId,
      eventType,
      duplicate: false,
    };
  }

  const reconciled = await reconcileCheckoutOrder({
    config,
    kv,
    fetch: opts.fetch,
    squareOrderId,
    paymentIdHint,
    log,
  });

  // If a required notification encountered a transient provider failure or is still held by an
  // active in-flight lease on another isolate, return 503 without marking event_id processed so
  // Square retries the webhook delivery cleanly (recovering from mid-flight crashes).
  const confirmNotSent =
    reconciled.notifications?.confirmationEmail.status === 'failed' ||
    reconciled.notifications?.confirmationEmail.status === 'pending';
  const readyNotSent =
    reconciled.status === 'ready_for_pickup' &&
    (reconciled.notifications?.readyEmail.status === 'failed' ||
      reconciled.notifications?.readyEmail.status === 'pending');
  if (confirmNotSent || readyNotSent) {
    throw new ApiError(
      503,
      'notification_delivery_failed',
      'Temporary notification delivery error or active lease; webhook will be retried.',
      undefined,
      { 'Retry-After': '15' },
    );
  }

  await markWebhookEventProcessed(kv, {
    eventId,
    eventType,
    processedAt: new Date().toISOString(),
    orderNo: reconciled.orderNo,
    squareOrderId: reconciled.squareOrderId,
  });

  log?.info('webhook_processed', {
    eventId,
    eventType,
    orderNo: reconciled.orderNo,
    squareOrderId: reconciled.squareOrderId,
    status: reconciled.status,
    paymentVerified: reconciled.paymentVerified,
  });

  return {
    ok: true,
    eventId,
    eventType,
    duplicate: false,
    orderNo: reconciled.orderNo,
    squareOrderId: reconciled.squareOrderId,
    status: reconciled.status,
    paymentVerified: reconciled.paymentVerified,
  };
}

/**
 * Drains the durable pending-notification outbox (`aom:notif:pending_queue`), reconciling each
 * order with Square so any notification whose Worker crashed after claiming a lease is recovered.
 * Safe to invoke from a Cloudflare Cron Trigger (`scheduled()`) or ops reconciliation endpoint.
 */
export async function drainPendingNotifications(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  log?: Logger;
}): Promise<{ checked: number; recovered: number; remaining: number }> {
  const jobs = await listPendingNotifications(opts.kv);
  let recovered = 0;
  for (const job of jobs) {
    try {
      const reconciled = await reconcileCheckoutOrder({
        config: opts.config,
        kv: opts.kv,
        fetch: opts.fetch,
        orderNo: job.orderNo,
        squareOrderId: job.squareOrderId,
        log: opts.log,
      });
      const st =
        job.kind === 'order_confirmed'
          ? reconciled.notifications?.confirmationEmail.status
          : reconciled.notifications?.readyEmail.status;
      if (st === 'sent' || st === 'delivered' || st === 'skipped') {
        await dequeuePendingNotification(opts.kv, job.orderNo, job.kind);
        recovered++;
      }
    } catch (e) {
      opts.log?.warn('pending_notification_sweep_error', {
        orderNo: job.orderNo,
        kind: job.kind,
        errorName: (e as Error)?.name,
      });
    }
  }
  const remaining = (await listPendingNotifications(opts.kv)).length;
  return { checked: jobs.length, recovered, remaining };
}

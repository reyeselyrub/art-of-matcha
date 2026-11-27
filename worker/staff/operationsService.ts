/**
 * Real Business Operations Service for Café Owners & Staff (Phases 3, 4, 6, 7).
 *
 * Connects the protected `/staff` console directly to real Square APIs (Orders, Payments,
 * Refunds, Catalog) and durable Cloudflare KV checkout records — ZERO fabricated data.
 *
 * Safety invariants:
 *   - Never exposes Square credentials to browser JS.
 *   - Never allows an unpaid or unverified order to enter preparation/ready/completed states.
 *   - Enforces optimistic version locking (`PUT /v2/orders/{id}` & `POST /v2/catalog/batch-upsert`)
 *     to handle simultaneous staff updates safely.
 *   - Clears the 60s menu cache immediately after owner price or availability edits.
 */

import { PRODUCTS } from '../../src/data/catalog';
import { reconcileCheckoutOrder } from '../checkout/service';
import {
  loadCheckoutSessionByOrderNo,
  loadCheckoutSessionBySquareOrderId,
  sha256Hex,
} from '../checkout/store';
import type { CheckoutSessionRecord } from '../checkout/types';
import { buildMenu } from '../catalog/menu';
import { clearMenuCache, locationCurrency } from '../catalog/menuService';
import { keys } from '../catalog/proposal';
import { CATALOG_TYPES, indexCatalog } from '../catalog/squareCatalog';
import type { SquareCatalogObject, SquareItem, SquareVariation } from '../catalog/types';
import type { AppConfig, KVNamespaceBinding } from '../env';
import { ApiError } from '../http/errors';
import type { Logger } from '../lib/log';
import { resolveCafeLocation } from '../locations/config';
import { loadOrderNotificationSummary } from '../notifications/service';
import type { OrderNotificationSummary } from '../notifications/types';
import {
  SquareApiError,
  SquareClient,
  SquareNetworkError,
  type SquareFulfillmentState,
  type SquareOrder,
  type SquarePayment,
  type SquarePaymentRefund,
} from '../square/client';

export type StaffOrderAppStatus =
  | 'awaiting_payment'
  | 'payment_failed'
  | 'paid'
  | 'preparing'
  | 'ready_for_pickup'
  | 'completed'
  | 'canceled';

export interface StaffOrderLineItem {
  name: string;
  quantity: number;
  modifiers: string[];
  totalCents: number;
  note?: string;
}

export interface StaffOrderRefundRecord {
  id: string;
  status: string;
  amountCents: number;
  createdAt?: string;
  reason?: string;
}

export interface StaffOrderSummary {
  orderNo: string;
  squareOrderId: string;
  version: number;
  /** Authoritative ISO-8601 timestamp from Square Order (`order.created_at`). */
  createdAt: string;
  /** Location IANA timezone (e.g. "America/Chicago"). */
  timezone: string;
  /** Short timezone label for the order timestamp (e.g. "CST" or "CDT"). */
  timezoneShort: string;
  /** Authoritative placed date in location timezone (e.g. "Tue, Nov 24, 2026"). */
  placedDate: string;
  /** Authoritative placed time in location timezone (e.g. "6:38 PM CST"). */
  placedTime: string;
  status: StaffOrderAppStatus;
  squareOrderState: string;
  squareFulfillmentState: string;
  paymentVerified: boolean;
  paymentIds: string[];
  refundedCents: number;
  refundStatus: 'none' | 'partial' | 'full';
  /** Latest Square refund status (e.g. "PENDING" | "COMPLETED" | "REJECTED" | "FAILED"). */
  latestRefundStatus?: string;
  /** All Square refund records linked to this order's payment(s). */
  refunds: StaffOrderRefundRecord[];
  customerName: string;
  pickupLocation: string;
  pickupAt?: string;
  /** Authoritative pickup date & time in location timezone (e.g. "Tue, Nov 24, 2026 · 6:53 PM CST"). */
  pickupDateTime: string;
  pickupDisplayTime: string;
  baristaNotes?: string;
  lines: StaffOrderLineItem[];
  subtotalCents: number;
  taxCents: number;
  discountCents: number;
  tipCents: number;
  totalCents: number;
  currency: string;
  notifications?: OrderNotificationSummary;
}

export interface StaffOrdersListResponse {
  ok: true;
  environment: 'sandbox' | 'production';
  locationId: string;
  orders: StaffOrderSummary[];
  counts: Record<StaffOrderAppStatus, number>;
}

export interface StaffSalesReportResponse {
  ok: true;
  environment: 'sandbox' | 'production';
  locationId: string;
  currency: string;
  note: string;
  totals: {
    grossCollectedCents: number;
    refundsTotalCents: number;
    netCollectedCents: number;
    taxCollectedCents: number;
    tipsCollectedCents: number;
    discountsTotalCents: number;
    paidOrderCount: number;
    unpaidOrderCount: number;
    canceledOrderCount: number;
    paymentCount: number;
    refundCount: number;
  };
  itemSales: { name: string; quantitySold: number; grossCents: number }[];
  recentPayments: {
    id: string;
    orderId?: string;
    referenceId?: string;
    status: string;
    amountCents: number;
    tipCents: number;
    refundedCents: number;
    cardSummary?: string;
    receiptUrl?: string;
    createdAt?: string;
  }[];
  recentRefunds: {
    id: string;
    paymentId?: string;
    orderId?: string;
    status: string;
    amountCents: number;
    reason?: string;
    createdAt?: string;
  }[];
}

export interface StaffCatalogItemSummary {
  pid: string;
  name: string;
  category: string;
  squareItemId: string;
  squareVariationId: string;
  itemVersion: number;
  variationVersion: number;
  priceCents: number;
  currency: string;
  available: boolean;
  unavailableReason?: string;
  markedUnavailableAtLocation: boolean;
}

function squareClientFor(config: AppConfig, fetchFn: typeof fetch): { square: SquareClient; locationId: string } {
  const { accessToken, locationId, environment } = config.square;
  if (!accessToken || !locationId) {
    throw new ApiError(503, 'square_not_configured', 'Square credentials are not configured for this environment.');
  }
  return {
    square: new SquareClient({ environment, accessToken, fetch: fetchFn }),
    locationId,
  };
}

function wrapSquareError(e: unknown): never {
  if (e instanceof SquareApiError) {
    if (e.code === 'VERSION_MISMATCH' || e.status === 409) {
      throw new ApiError(
        409,
        'version_conflict',
        'This record was just updated by another staff member or in Square Dashboard. Please refresh and try again.',
        { square: { status: e.status, code: e.code } },
      );
    }
    throw new ApiError(502, 'square_error', e.errors[0]?.detail ?? 'Square returned an error.', {
      square: { status: e.status, code: e.code },
    });
  }
  if (e instanceof SquareNetworkError) {
    throw new ApiError(504, 'square_unreachable', e.message + '.');
  }
  throw e;
}

const memIssuedRefunds = new Map<string, StaffOrderRefundRecord[]>();
const REFUND_KV_KEY = (paymentId: string) => `aom:staff:refunds:${paymentId}`;

export function clearRecordedRefundCache(): void {
  memIssuedRefunds.clear();
}

async function recordIssuedRefund(
  kv: KVNamespaceBinding | undefined,
  paymentId: string,
  refund: StaffOrderRefundRecord,
): Promise<void> {
  const existing = await loadRecordedRefunds(kv, paymentId);
  const next = [...existing.filter((r) => r.id !== refund.id), refund];
  memIssuedRefunds.set(paymentId, next);
  if (kv) {
    await kv.put(REFUND_KV_KEY(paymentId), JSON.stringify(next), {
      expirationTtl: 30 * 24 * 60 * 60,
    });
  }
}

async function loadRecordedRefunds(
  kv: KVNamespaceBinding | undefined,
  paymentId: string,
): Promise<StaffOrderRefundRecord[]> {
  const cached = memIssuedRefunds.get(paymentId);
  if (cached) return cached;
  if (!kv) return [];
  const raw = await kv.get(REFUND_KV_KEY(paymentId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as StaffOrderRefundRecord[];
    if (Array.isArray(parsed)) {
      memIssuedRefunds.set(paymentId, parsed);
      return parsed;
    }
  } catch {
    /* ignore malformed KV entry */
  }
  return [];
}

function formatTimestampInTz(iso: string | undefined, timeZone: string): {
  date: string;
  time: string;
  dateTime: string;
  tzShort: string;
} {
  const parsed = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(parsed)) {
    return { date: '—', time: '—', dateTime: '—', tzShort: '' };
  }
  const dt = new Date(parsed);
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dt);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(dt);
  const tzPart =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
      .formatToParts(dt)
      .find((p) => p.type === 'timeZoneName')?.value ?? '';
  return {
    date,
    time,
    dateTime: `${date} · ${time}`,
    tzShort: tzPart,
  };
}

function deriveAppStatus(
  order: SquareOrder,
  paymentVerified: boolean,
  session: CheckoutSessionRecord | null,
): StaffOrderAppStatus {
  const f = order.fulfillments?.find((x) => x.type === 'PICKUP') ?? order.fulfillments?.[0];
  const fState = (f?.state ?? 'PROPOSED').toUpperCase();
  const oState = (order.state ?? 'OPEN').toUpperCase();
  const metaState = order.metadata?.aom_app_state;
  const staffState = order.metadata?.aom_staff_status;

  if (oState === 'CANCELED' || fState === 'CANCELED') return 'canceled';
  if (oState === 'COMPLETED' || fState === 'COMPLETED') return 'completed';
  if (!paymentVerified) {
    if (session?.lastPaymentStatus === 'FAILED') return 'payment_failed';
    return 'awaiting_payment';
  }
  if (fState === 'PREPARED' || staffState === 'ready_for_pickup' || metaState === 'ready_for_pickup') {
    return 'ready_for_pickup';
  }
  if (staffState === 'preparing') return 'preparing';
  if (fState === 'RESERVED') return 'paid';
  return 'paid';
}

export async function listStaffOrders(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  limit?: number;
}): Promise<StaffOrdersListResponse> {
  const { square, locationId } = squareClientFor(opts.config, opts.fetch);
  let sqOrders: SquareOrder[];
  let sqPayments: SquarePayment[];
  let sqRefunds: SquarePaymentRefund[];

  try {
    [sqOrders, sqPayments, sqRefunds] = await Promise.all([
      square.searchOrders(
        [locationId],
        { sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' } },
        opts.limit ?? 30,
      ),
      square.listPayments({ locationId, limit: 100 }).catch(() => []),
      square.listRefunds({ locationId, limit: 100 }).catch(() => []),
    ]);
  } catch (e) {
    wrapSquareError(e);
  }

  const paymentsByOrder = new Map<string, SquarePayment[]>();
  for (const p of sqPayments) {
    if (!p.order_id) continue;
    paymentsByOrder.set(p.order_id, [...(paymentsByOrder.get(p.order_id) ?? []), p]);
  }

  const refundsByPayment = new Map<string, SquarePaymentRefund[]>();
  for (const r of sqRefunds) {
    if (!r.payment_id) continue;
    refundsByPayment.set(r.payment_id, [...(refundsByPayment.get(r.payment_id) ?? []), r]);
  }

  const counts: Record<StaffOrderAppStatus, number> = {
    awaiting_payment: 0,
    payment_failed: 0,
    paid: 0,
    preparing: 0,
    ready_for_pickup: 0,
    completed: 0,
    canceled: 0,
  };

  // Square's SearchOrders index can lag RetrieveOrder by ~500ms after payment/fulfillment
  // updates. Refresh up to 5 recently modified active orders via strong-consistency RetrieveOrder
  // so staff always see authoritative version numbers and fulfillment states.
  const recentCutoffMs = Date.now() - 120_000;
  const freshIndices: number[] = [];
  for (let i = 0; i < sqOrders.length && freshIndices.length < 5; i++) {
    const o = sqOrders[i];
    const st = (o.state ?? 'OPEN').toUpperCase();
    const ts = Date.parse(o.updated_at || o.created_at || '');
    if (st !== 'COMPLETED' && st !== 'CANCELED' && (!Number.isFinite(ts) || ts >= recentCutoffMs)) {
      freshIndices.push(i);
    }
  }
  if (freshIndices.length > 0) {
    await Promise.all(
      freshIndices.map(async (idx) => {
        try {
          sqOrders[idx] = await square.retrieveOrder(sqOrders[idx].id);
        } catch {
          // Keep SearchOrders snapshot if RetrieveOrder transiently fails
        }
      }),
    );
  }

  const summaries: StaffOrderSummary[] = [];
  for (const order of sqOrders) {
    const orderNo = order.reference_id || order.metadata?.aom_order_no || order.id;
    let session = await loadCheckoutSessionBySquareOrderId(opts.kv, order.id);
    if (!session && order.reference_id) {
      session = await loadCheckoutSessionByOrderNo(opts.kv, order.reference_id);
    }

    const orderPayments = paymentsByOrder.get(order.id) ?? [];
    const completedPayments = orderPayments.filter((p) => p.status === 'COMPLETED');
    const tenderIds = (order.tenders ?? []).map((t) => t.payment_id || t.id).filter(Boolean) as string[];
    const paymentIds = [
      ...new Set([
        ...completedPayments.map((p) => p.id),
        ...(session?.paymentId ? [session.paymentId] : []),
        ...tenderIds,
      ]),
    ];
    const netDue = order.net_amount_due_money?.amount;
    const totalCents = order.total_money?.amount ?? session?.total ?? 0;
    const paymentVerified = Boolean(
      session?.paymentVerified ||
        completedPayments.length > 0 ||
        (totalCents > 0 && netDue === 0 && (order.tenders?.length ?? 0) > 0),
    );

    // Reconcile refunds from Square ListPaymentRefunds + KV-recorded refunds (eliminates
    // Square ~1-2s indexing lag right after clicking Issue Refund) + payment.refunded_money.
    const refundMap = new Map<string, StaffOrderRefundRecord>();
    for (const pid of paymentIds) {
      for (const rec of await loadRecordedRefunds(opts.kv, pid)) {
        refundMap.set(rec.id, rec);
      }
      for (const r of refundsByPayment.get(pid) ?? []) {
        refundMap.set(r.id, {
          id: r.id,
          status: r.status ?? 'PENDING',
          amountCents: r.amount_money?.amount ?? 0,
          createdAt: r.created_at,
          reason: r.reason,
        });
      }
    }
    const orderRefunds = [...refundMap.values()];
    let refundedCents = 0;
    for (const r of orderRefunds) {
      if (r.status === 'COMPLETED' || r.status === 'PENDING') {
        refundedCents += r.amountCents;
      }
    }
    if (refundedCents === 0) {
      for (const p of completedPayments) {
        refundedCents += p.refunded_money?.amount ?? 0;
      }
    }
    const refundStatus: 'none' | 'partial' | 'full' =
      refundedCents <= 0 ? 'none' : refundedCents >= totalCents && totalCents > 0 ? 'full' : 'partial';
    const latestRefundStatus =
      orderRefunds.find((r) => r.status === 'COMPLETED')?.status ??
      orderRefunds.find((r) => r.status === 'PENDING')?.status ??
      orderRefunds[0]?.status ??
      (refundedCents > 0 ? 'COMPLETED' : undefined);

    const status = deriveAppStatus(order, paymentVerified, session);
    counts[status]++;

    const fulfillment = order.fulfillments?.find((f) => f.type === 'PICKUP') ?? order.fulfillments?.[0];
    const recipient = fulfillment?.pickup_details?.recipient;
    const siteLocId = session?.siteLocationId ?? (order.metadata?.aom_site_location === 'greenhouse' ? 'greenhouse' : 'blush');
    const locMeta = resolveCafeLocation(opts.config, siteLocId);
    const timezone = locMeta.timezone || 'America/Chicago';
    const createdAt = order.created_at ?? session?.createdAt ?? new Date().toISOString();
    const placedFmt = formatTimestampInTz(createdAt, timezone);

    const pickupAt = fulfillment?.pickup_details?.pickup_at ?? session?.pickup.pickupAt;
    const pickupLocation =
      session?.pickup.locationName ??
      (siteLocId === 'greenhouse' ? 'The Greenhouse' : 'The Blush House');
    const pickupFmt = pickupAt ? formatTimestampInTz(pickupAt, timezone) : null;
    const pickupDateTime = pickupFmt ? pickupFmt.dateTime : session?.pickup.displayTime ?? 'ASAP';
    const pickupDisplayTime = session?.pickup.displayTime ?? pickupDateTime;

    const lines: StaffOrderLineItem[] = (order.line_items ?? []).map((li) => ({
      name: li.name ?? 'Menu Item',
      quantity: Math.max(1, Number(li.quantity) || 1),
      modifiers: (li.modifiers ?? []).map((m) => m.name).filter((n): n is string => Boolean(n)),
      totalCents: li.total_money?.amount ?? li.gross_sales_money?.amount ?? 0,
      ...(li.note ? { note: li.note } : {}),
    }));

    const taxCents = order.total_tax_money?.amount ?? session?.tax ?? 0;
    const discountCents = order.total_discount_money?.amount ?? session?.discount ?? 0;
    const tipCents = order.total_tip_money?.amount ?? completedPayments.reduce((s, p) => s + (p.tip_money?.amount ?? 0), 0);
    const subtotalCents = session?.subtotal ?? Math.max(0, totalCents - taxCents - tipCents + discountCents);

    const notifications = session
      ? await loadOrderNotificationSummary(opts.kv, session.orderNo)
      : undefined;

    summaries.push({
      orderNo,
      squareOrderId: order.id,
      version: order.version ?? 1,
      createdAt,
      timezone,
      timezoneShort: placedFmt.tzShort,
      placedDate: placedFmt.date,
      placedTime: placedFmt.time,
      status,
      squareOrderState: order.state ?? 'OPEN',
      squareFulfillmentState: fulfillment?.state ?? 'PROPOSED',
      paymentVerified,
      paymentIds,
      refundedCents,
      refundStatus,
      ...(latestRefundStatus ? { latestRefundStatus } : {}),
      refunds: orderRefunds,
      customerName: recipient?.display_name ?? session?.pickup.recipientName ?? 'Guest',
      pickupLocation,
      pickupAt,
      pickupDateTime,
      pickupDisplayTime,
      ...(fulfillment?.pickup_details?.note ? { baristaNotes: fulfillment.pickup_details.note } : {}),
      lines,
      subtotalCents,
      taxCents,
      discountCents,
      tipCents,
      totalCents,
      currency: order.total_money?.currency ?? 'USD',
      ...(notifications ? { notifications } : {}),
    });
  }

  return {
    ok: true,
    environment: opts.config.square.environment,
    locationId,
    orders: summaries,
    counts,
  };
}

export type StaffOrderTargetStatus = 'preparing' | 'ready_for_pickup' | 'completed' | 'canceled';

const TARGET_TO_FULFILLMENT: Record<StaffOrderTargetStatus, SquareFulfillmentState> = {
  preparing: 'RESERVED',
  ready_for_pickup: 'PREPARED',
  completed: 'COMPLETED',
  canceled: 'CANCELED',
};

const VALID_TRANSITIONS: Record<StaffOrderAppStatus, StaffOrderTargetStatus[]> = {
  awaiting_payment: ['canceled'],
  payment_failed: ['canceled'],
  paid: ['preparing', 'ready_for_pickup', 'canceled'],
  preparing: ['ready_for_pickup', 'completed', 'canceled'],
  ready_for_pickup: ['completed', 'canceled'],
  completed: [],
  canceled: [],
};

export async function transitionStaffOrderStatus(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  orderNoOrId: string;
  targetStatus: StaffOrderTargetStatus;
  expectedVersion?: number;
  actorEmail: string;
  log?: Logger;
}): Promise<{
  ok: true;
  orderNo: string;
  squareOrderId: string;
  status: StaffOrderAppStatus;
  squareFulfillmentState: SquareFulfillmentState;
  version: number;
  paymentVerified: boolean;
  replayed: boolean;
}> {
  const { square, locationId } = squareClientFor(opts.config, opts.fetch);

  let session =
    (await loadCheckoutSessionByOrderNo(opts.kv, opts.orderNoOrId)) ??
    (await loadCheckoutSessionBySquareOrderId(opts.kv, opts.orderNoOrId));

  const squareOrderId = session?.squareOrderId ?? opts.orderNoOrId;

  // Reconcile payment authoritatively with Square first if we have a session
  if (session) {
    session = await reconcileCheckoutOrder({
      config: opts.config,
      kv: opts.kv,
      fetch: opts.fetch,
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      log: opts.log,
    });
  }

  let sqOrder: SquareOrder;
  try {
    sqOrder = await square.retrieveOrder(squareOrderId);
  } catch (e) {
    wrapSquareError(e);
  }

  const netDue = sqOrder.net_amount_due_money?.amount;
  const totalCents = sqOrder.total_money?.amount ?? 0;
  const paymentVerified = Boolean(
    session?.paymentVerified ||
      (totalCents > 0 && netDue === 0 && (sqOrder.tenders?.length ?? 0) > 0),
  );

  // CRITICAL SAFETY INVARIANT: Never allow an unpaid / unverified order into preparation!
  if (opts.targetStatus !== 'canceled' && !paymentVerified) {
    throw new ApiError(
      422,
      'payment_required',
      `Order ${session?.orderNo ?? sqOrder.id} has not been paid and verified in Square. Unpaid orders cannot enter preparation.`,
    );
  }

  const currentStatus = deriveAppStatus(sqOrder, paymentVerified, session);
  const currentVersion = sqOrder.version ?? 1;

  // Idempotent repeat of same status succeeds cleanly without erroring
  if (currentStatus === opts.targetStatus) {
    return {
      ok: true,
      orderNo: session?.orderNo ?? sqOrder.reference_id ?? sqOrder.id,
      squareOrderId: sqOrder.id,
      status: currentStatus,
      squareFulfillmentState: TARGET_TO_FULFILLMENT[opts.targetStatus],
      version: currentVersion,
      paymentVerified,
      replayed: true,
    };
  }

  // Optimistic concurrency guard for simultaneous staff updates
  if (typeof opts.expectedVersion === 'number' && opts.expectedVersion !== currentVersion) {
    throw new ApiError(
      409,
      'version_conflict',
      'This order was updated by another staff member. Refreshing order queue.',
      { currentVersion, currentStatus },
    );
  }

  if (!VALID_TRANSITIONS[currentStatus].includes(opts.targetStatus)) {
    throw new ApiError(
      409,
      'invalid_transition',
      `Cannot transition order from "${currentStatus}" to "${opts.targetStatus}".`,
      { currentStatus, targetStatus: opts.targetStatus },
    );
  }

  const fulfillment =
    sqOrder.fulfillments?.find((f) => f.type === 'PICKUP') ?? sqOrder.fulfillments?.[0];
  const uid = fulfillment?.uid ?? 'pickup-primary';
  const targetFulfillment = TARGET_TO_FULFILLMENT[opts.targetStatus];

  const updDigest = await sha256Hex(
    `aom-staff-status:${sqOrder.id}:${opts.targetStatus}:${currentVersion}`,
  );

  let updatedOrder: SquareOrder;
  try {
    updatedOrder = await square.updateOrder(sqOrder.id, `aom-stf-${updDigest.slice(0, 36)}`, {
      location_id: locationId,
      version: currentVersion,
      ...(opts.targetStatus === 'completed'
        ? { state: 'COMPLETED' }
        : opts.targetStatus === 'canceled'
          ? { state: 'CANCELED' }
          : {}),
      fulfillments: [
        {
          ...(fulfillment ?? {}),
          uid,
          type: 'PICKUP',
          state: targetFulfillment,
        },
      ],
      metadata: {
        ...(sqOrder.metadata ?? {}),
        aom_app_state: opts.targetStatus,
        aom_staff_status: opts.targetStatus,
        aom_last_staff_action: `${opts.targetStatus}@${new Date().toISOString().slice(0, 19)}Z`,
      },
    });
  } catch (e) {
    wrapSquareError(e);
  }

  // Reconcile KV session & trigger Ready-for-Pickup notification automatically when marked ready
  let finalVersion = updatedOrder.version ?? currentVersion + 1;
  if (session) {
    await reconcileCheckoutOrder({
      config: opts.config,
      kv: opts.kv,
      fetch: opts.fetch,
      orderNo: session.orderNo,
      squareOrderId: sqOrder.id,
      log: opts.log,
    });
    // Square can asynchronously bump `order.version` on fulfillment state hooks (e.g. PREPARED).
    // Read back the authoritative version so callers chaining transitions stay in sync.
    try {
      const latest = await square.retrieveOrder(sqOrder.id);
      if (typeof latest.version === 'number') finalVersion = latest.version;
    } catch {
      // Keep updatedOrder.version
    }
  }

  opts.log?.info('staff_order_status_updated', {
    orderNo: session?.orderNo ?? sqOrder.reference_id ?? sqOrder.id,
    squareOrderId: sqOrder.id,
    from: currentStatus,
    to: opts.targetStatus,
    actor: opts.actorEmail,
  });

  return {
    ok: true,
    orderNo: session?.orderNo ?? sqOrder.reference_id ?? sqOrder.id,
    squareOrderId: sqOrder.id,
    status: opts.targetStatus,
    squareFulfillmentState: targetFulfillment,
    version: finalVersion,
    paymentVerified,
    replayed: false,
  };
}

export async function refundStaffOrder(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  orderNoOrId: string;
  reason?: string;
  amountCents?: number;
  actorEmail: string;
  log?: Logger;
}): Promise<{
  ok: true;
  orderNo: string;
  squareOrderId: string;
  paymentId: string;
  refund: SquarePaymentRefund;
}> {
  const { square, locationId } = squareClientFor(opts.config, opts.fetch);

  const session =
    (await loadCheckoutSessionByOrderNo(opts.kv, opts.orderNoOrId)) ??
    (await loadCheckoutSessionBySquareOrderId(opts.kv, opts.orderNoOrId));
  const squareOrderId = session?.squareOrderId ?? opts.orderNoOrId;

  let sqOrder: SquareOrder;
  try {
    sqOrder = await square.retrieveOrder(squareOrderId);
  } catch (e) {
    wrapSquareError(e);
  }

  const paymentId =
    session?.paymentId ??
    sqOrder.tenders?.find((t) => t.payment_id)?.payment_id ??
    sqOrder.tenders?.[0]?.id;

  if (!paymentId) {
    throw new ApiError(422, 'payment_required', 'No verified Square payment found for this order to refund.');
  }

  let payment: SquarePayment;
  try {
    payment = await square.retrievePayment(paymentId);
  } catch (e) {
    wrapSquareError(e);
  }

  if (payment.status !== 'COMPLETED') {
    throw new ApiError(422, 'payment_not_completed', `Payment ${paymentId} is "${payment.status}" and cannot be refunded yet.`);
  }

  const paidAmount = payment.total_money?.amount ?? payment.amount_money?.amount ?? 0;
  const recordedRefunds = await loadRecordedRefunds(opts.kv, paymentId);
  const recordedRefundedCents = recordedRefunds
    .filter((r) => r.status === 'COMPLETED' || r.status === 'PENDING')
    .reduce((sum, r) => sum + r.amountCents, 0);
  const alreadyRefunded = Math.max(payment.refunded_money?.amount ?? 0, recordedRefundedCents);
  const remaining = Math.max(0, paidAmount - alreadyRefunded);
  if (remaining <= 0) {
    throw new ApiError(409, 'already_refunded', `Payment ${paymentId} already has a full Square refund on file.`);
  }

  const refundAmount = opts.amountCents && opts.amountCents > 0 ? Math.min(opts.amountCents, remaining) : remaining;
  const currency = payment.amount_money?.currency ?? 'USD';
  const digest = await sha256Hex(`aom-refund:${paymentId}:${refundAmount}:${alreadyRefunded}`);
  const reasonText = (opts.reason?.trim() || `Owner refund via Art of Matcha staff portal (${locationId})`).slice(0, 192);

  let refund: SquarePaymentRefund;
  try {
    refund = await square.refundPayment({
      idempotency_key: `aom-ref-${digest.slice(0, 36)}`,
      payment_id: paymentId,
      amount_money: { amount: refundAmount, currency },
      reason: reasonText,
    });
  } catch (e) {
    wrapSquareError(e);
  }

  await recordIssuedRefund(opts.kv, paymentId, {
    id: refund.id,
    status: refund.status ?? 'PENDING',
    amountCents: refund.amount_money?.amount ?? refundAmount,
    createdAt: refund.created_at ?? new Date().toISOString(),
    reason: reasonText,
  });

  opts.log?.info('staff_order_refunded', {
    orderNo: session?.orderNo ?? sqOrder.reference_id ?? sqOrder.id,
    squareOrderId: sqOrder.id,
    paymentId,
    refundId: refund.id,
    refundAmount,
    actor: opts.actorEmail,
  });

  return {
    ok: true,
    orderNo: session?.orderNo ?? sqOrder.reference_id ?? sqOrder.id,
    squareOrderId: sqOrder.id,
    paymentId,
    refund,
  };
}

export async function getStaffSalesReport(opts: {
  config: AppConfig;
  fetch: typeof fetch;
}): Promise<StaffSalesReportResponse> {
  const { square, locationId } = squareClientFor(opts.config, opts.fetch);

  let payments: SquarePayment[];
  let refunds: SquarePaymentRefund[];
  let orders: SquareOrder[];
  let currency: string;

  try {
    [payments, refunds, orders, currency] = await Promise.all([
      square.listPayments({ locationId, limit: 100 }),
      square.listRefunds({ locationId, limit: 100 }),
      square.searchOrders([locationId], { sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' } }, 50),
      locationCurrency(square, locationId),
    ]);
  } catch (e) {
    wrapSquareError(e);
  }

  const completedPayments = payments.filter((p) => p.status === 'COMPLETED');
  const activeRefunds = refunds.filter((r) => r.status === 'COMPLETED' || r.status === 'PENDING');

  const grossCollectedCents = completedPayments.reduce((s, p) => s + (p.amount_money?.amount ?? 0), 0);
  const tipsCollectedCents = completedPayments.reduce((s, p) => s + (p.tip_money?.amount ?? 0), 0);
  // Square's ListPaymentRefunds index can lag ListPayments by ~1s immediately after a refund;
  // reconcile against both ListPaymentRefunds and payment.refunded_money so totals are instant.
  const refundsFromRefundsApi = activeRefunds.reduce((s, r) => s + (r.amount_money?.amount ?? 0), 0);
  const refundsFromPaymentsApi = completedPayments.reduce((s, p) => s + (p.refunded_money?.amount ?? 0), 0);
  const refundsTotalCents = Math.max(refundsFromRefundsApi, refundsFromPaymentsApi);
  const refundCount = Math.max(
    activeRefunds.length,
    completedPayments.reduce(
      (s, p) => s + (p.refund_ids?.length ?? ((p.refunded_money?.amount ?? 0) > 0 ? 1 : 0)),
      0,
    ),
  );
  const netCollectedCents = grossCollectedCents + tipsCollectedCents - refundsTotalCents;

  const paidOrderIds = new Set(completedPayments.map((p) => p.order_id).filter(Boolean));
  let paidOrderCount = 0;
  let unpaidOrderCount = 0;
  let canceledOrderCount = 0;
  let taxCollectedCents = 0;
  let discountsTotalCents = 0;
  const itemAgg = new Map<string, { name: string; quantitySold: number; grossCents: number }>();

  for (const o of orders) {
    const isCanceled = o.state === 'CANCELED';
    const isPaid = paidOrderIds.has(o.id) || ((o.total_money?.amount ?? 0) > 0 && (o.net_amount_due_money?.amount ?? 1) === 0 && (o.tenders?.length ?? 0) > 0);
    if (isCanceled) {
      canceledOrderCount++;
      continue;
    }
    if (isPaid) {
      paidOrderCount++;
      taxCollectedCents += o.total_tax_money?.amount ?? 0;
      discountsTotalCents += o.total_discount_money?.amount ?? 0;
      for (const li of o.line_items ?? []) {
        const name = li.name ?? 'Menu Item';
        const qty = Math.max(1, Number(li.quantity) || 1);
        const gross = li.total_money?.amount ?? li.gross_sales_money?.amount ?? 0;
        const cur = itemAgg.get(name) ?? { name, quantitySold: 0, grossCents: 0 };
        cur.quantitySold += qty;
        cur.grossCents += gross;
        itemAgg.set(name, cur);
      }
    } else {
      unpaidOrderCount++;
    }
  }

  return {
    ok: true,
    environment: opts.config.square.environment,
    locationId,
    currency,
    note:
      opts.config.square.environment === 'sandbox'
        ? 'Square Sandbox test transactions only — simulated charges never settle into a real bank account.'
        : 'Live Square merchant transactions.',
    totals: {
      grossCollectedCents,
      refundsTotalCents,
      netCollectedCents,
      taxCollectedCents,
      tipsCollectedCents,
      discountsTotalCents,
      paidOrderCount,
      unpaidOrderCount,
      canceledOrderCount,
      paymentCount: completedPayments.length,
      refundCount,
    },
    itemSales: [...itemAgg.values()].sort((a, b) => b.grossCents - a.grossCents),
    recentPayments: payments.slice(0, 20).map((p) => ({
      id: p.id,
      orderId: p.order_id,
      referenceId: p.reference_id,
      status: p.status ?? 'UNKNOWN',
      amountCents: p.amount_money?.amount ?? 0,
      tipCents: p.tip_money?.amount ?? 0,
      refundedCents: p.refunded_money?.amount ?? 0,
      cardSummary: p.card_details?.card?.card_brand
        ? `${p.card_details.card.card_brand} •••• ${p.card_details.card.last_4 ?? '????'}`
        : p.source_type,
      receiptUrl: p.receipt_url,
      createdAt: p.created_at,
    })),
    recentRefunds: refunds.slice(0, 20).map((r) => ({
      id: r.id,
      paymentId: r.payment_id,
      orderId: r.order_id,
      status: r.status ?? 'UNKNOWN',
      amountCents: r.amount_money?.amount ?? 0,
      reason: r.reason,
      createdAt: r.created_at,
    })),
  };
}

export async function listStaffCatalog(opts: {
  config: AppConfig;
  fetch: typeof fetch;
}): Promise<{ ok: true; environment: 'sandbox' | 'production'; locationId: string; items: StaffCatalogItemSummary[] }> {
  const { square, locationId } = squareClientFor(opts.config, opts.fetch);
  let raw: SquareCatalogObject[];
  let currency: string;
  try {
    [raw, currency] = await Promise.all([
      square.listCatalog<SquareCatalogObject>(CATALOG_TYPES),
      locationCurrency(square, locationId),
    ]);
  } catch (e) {
    wrapSquareError(e);
  }

  const index = indexCatalog(raw);
  const publicMenu = buildMenu(index, { locationId, currency, environment: opts.config.square.environment });
  const menuByPid = new Map(publicMenu.products.map((p) => [p.id, p]));

  const items: StaffCatalogItemSummary[] = [];
  for (const prod of PRODUCTS) {
    const sqItem = index.byKey.get(keys.product(prod.id)) as SquareItem | undefined;
    const sqVar = index.byKey.get(keys.variation(prod.id)) as SquareVariation | undefined;
    const mp = menuByPid.get(prod.id);
    if (!sqItem || !sqVar) continue;
    const varOv = sqVar.item_variation_data?.location_overrides?.find((o) => o.location_id === locationId);
    const priceCents = varOv?.price_money?.amount ?? sqVar.item_variation_data?.price_money?.amount ?? prod.price;
    const absentOnVar = (sqVar.absent_at_location_ids ?? []).includes(locationId);
    const absentOnItem = (sqItem.absent_at_location_ids ?? []).includes(locationId);
    items.push({
      pid: prod.id,
      name: prod.name,
      category: prod.cat,
      squareItemId: sqItem.id,
      squareVariationId: sqVar.id,
      itemVersion: sqItem.version ?? 1,
      variationVersion: sqVar.version ?? 1,
      priceCents,
      currency,
      available: mp?.available ?? false,
      ...(mp?.reason ? { unavailableReason: mp.reason } : {}),
      markedUnavailableAtLocation: absentOnVar || absentOnItem,
    });
  }

  return { ok: true, environment: opts.config.square.environment, locationId, items };
}

export async function updateStaffCatalogItem(opts: {
  config: AppConfig;
  fetch: typeof fetch;
  pid: string;
  priceCents?: number;
  available?: boolean;
  actorEmail: string;
  log?: Logger;
}): Promise<{ ok: true; item: StaffCatalogItemSummary }> {
  const { square, locationId } = squareClientFor(opts.config, opts.fetch);
  if (!PRODUCTS.some((p) => p.id === opts.pid)) {
    throw new ApiError(404, 'product_not_found', `Unknown menu product "${opts.pid}".`);
  }
  if (opts.priceCents !== undefined) {
    if (!Number.isInteger(opts.priceCents) || opts.priceCents < 50 || opts.priceCents > 25_000) {
      throw new ApiError(422, 'invalid_price', 'priceCents must be an integer between 50 ($0.50) and 25000 ($250.00).');
    }
  }
  if (opts.priceCents === undefined && opts.available === undefined) {
    throw new ApiError(400, 'invalid_request', 'Provide priceCents and/or available.');
  }

  let raw: SquareCatalogObject[];
  let currency: string;
  try {
    [raw, currency] = await Promise.all([
      square.listCatalog<SquareCatalogObject>(CATALOG_TYPES),
      locationCurrency(square, locationId),
    ]);
  } catch (e) {
    wrapSquareError(e);
  }

  const index = indexCatalog(raw);
  const sqItem = index.byKey.get(keys.product(opts.pid)) as SquareItem | undefined;
  const sqVar = index.byKey.get(keys.variation(opts.pid)) as SquareVariation | undefined;
  if (!sqItem || !sqVar || typeof sqVar.version !== 'number') {
    throw new ApiError(404, 'catalog_item_missing', `Product "${opts.pid}" is not mapped in Square Catalog.`);
  }

  // Clone the existing Square ITEM_VARIATION verbatim (preserving ID, version, aom_id, and all fields)
  const clonedVar = JSON.parse(JSON.stringify(sqVar)) as SquareVariation;
  if (opts.priceCents !== undefined && clonedVar.item_variation_data) {
    clonedVar.item_variation_data.price_money = {
      amount: opts.priceCents,
      currency: clonedVar.item_variation_data.price_money?.currency ?? currency,
    };
    if (Array.isArray(clonedVar.item_variation_data.location_overrides)) {
      clonedVar.item_variation_data.location_overrides = clonedVar.item_variation_data.location_overrides.map((ov) =>
        ov.location_id === locationId && ov.price_money
          ? { ...ov, price_money: { amount: opts.priceCents!, currency: ov.price_money.currency ?? currency } }
          : ov,
      );
    }
  }

  if (opts.available !== undefined) {
    const applyAvailability = (obj: { present_at_all_locations?: boolean; present_at_location_ids?: string[]; absent_at_location_ids?: string[] }) => {
      if (opts.available === false) {
        if (obj.present_at_all_locations === false) {
          obj.present_at_location_ids = (obj.present_at_location_ids ?? []).filter((id) => id !== locationId);
        } else {
          obj.present_at_all_locations = true;
          const absent = new Set(obj.absent_at_location_ids ?? []);
          absent.add(locationId);
          obj.absent_at_location_ids = [...absent];
        }
      } else {
        if (obj.present_at_all_locations === false) {
          const present = new Set(obj.present_at_location_ids ?? []);
          present.add(locationId);
          obj.present_at_location_ids = [...present];
        }
        obj.absent_at_location_ids = (obj.absent_at_location_ids ?? []).filter((id) => id !== locationId);
      }
    };
    applyAvailability(clonedVar);
  }

  const digest = await sha256Hex(
    `aom-cat-edit:${sqVar.id}:${sqVar.version}:${opts.priceCents ?? 'keep'}:${opts.available ?? 'keep'}`,
  );

  try {
    await square.batchUpsertCatalog(`aom-cat-${digest.slice(0, 36)}`, [{ objects: [clonedVar] }]);
  } catch (e) {
    wrapSquareError(e);
  }

  // Immediately invalidate the 60s menu cache so customer GET /api/menu reflects the change right away
  clearMenuCache();

  opts.log?.info('staff_catalog_updated', {
    pid: opts.pid,
    priceCents: opts.priceCents,
    available: opts.available,
    actor: opts.actorEmail,
  });

  const refreshed = await listStaffCatalog({ config: opts.config, fetch: opts.fetch });
  const updated = refreshed.items.find((x) => x.pid === opts.pid);
  if (!updated) throw new ApiError(500, 'catalog_reload_failed', 'Updated item could not be reloaded from Square.');
  return { ok: true, item: updated };
}

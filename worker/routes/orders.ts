/**
 * Order & Pickup HTTP route handlers (Phase 2B).
 *
 *   GET  /api/pickup/config       → location pickup policy & valid ASAP / scheduled slots
 *   POST /api/orders              → create a real pickup order in Square Sandbox (no payment)
 *   GET  /api/orders/:orderId     → public order lifecycle status (PII redacted)
 *   GET  /api/dev/orders/:orderId → dev-only raw Square Order + lifecycle inspection
 */

import { readJson } from '../http/body';
import { requireDevAccess } from '../http/devGuard';
import { ApiError } from '../http/errors';
import { enforceRateLimit, type RateLimitPolicy } from '../http/rateLimit';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { resolveIdempotencyKey } from '../orders/idempotency';
import { deriveOrderLifecycle } from '../orders/lifecycle';
import {
  buildDefaultPickupPolicies,
  getPickupAvailability,
  PickupValidationError,
  resolvePickupPolicy,
} from '../orders/pickup';
import { createPickupOrder, getOrderStatus } from '../orders/service';
import type { CreateOrderRequest } from '../orders/types';
import { SquareApiError, SquareClient, SquareNetworkError } from '../square/client';

export const ORDERS_CREATE_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'orders_create',
  maxRequests: 10,
  windowMs: 60_000,
};

export const ORDERS_READ_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'orders_read',
  maxRequests: 30,
  windowMs: 60_000,
};

/**
 * GET /api/pickup/config
 * Returns pickup policy and computed valid pickup slots for the location.
 */
export async function pickupConfig(ctx: RequestContext): Promise<Response> {
  if (ctx.config.issues.length > 0) {
    throw new ApiError(503, 'ordering_unavailable', 'Online ordering is not configured yet.');
  }

  const locationParam = ctx.url.searchParams.get('locationId') ?? undefined;
  const itemCountParam = Number(ctx.url.searchParams.get('itemCount') ?? '1');
  const totalItemCount = Number.isFinite(itemCountParam) && itemCountParam >= 1 ? Math.min(50, Math.floor(itemCountParam)) : 1;

  // In development, allow `?now=<ISO>` or `X-Debug-Now` header to inspect slot calculation at different times of day
  let now = new Date();
  const nowParam = ctx.url.searchParams.get('now') ?? ctx.request.headers.get('X-Debug-Now');
  if (nowParam && ctx.config.appEnv === 'development') {
    const parsed = Date.parse(nowParam);
    if (!Number.isFinite(parsed)) {
      throw new ApiError(400, 'invalid_request', 'Query parameter "now" is not a valid ISO timestamp.');
    }
    now = new Date(parsed);
  }

  const defaultLocationId = ctx.config.square.locationId!;
  const allPolicies = buildDefaultPickupPolicies(defaultLocationId);

  let policy;
  try {
    policy = resolvePickupPolicy({
      appEnv: ctx.config.appEnv,
      defaultSquareLocationId: defaultLocationId,
      requestedLocationId: locationParam,
      policies: allPolicies,
    });
  } catch (e) {
    if (e instanceof PickupValidationError) {
      throw new ApiError(e.status, e.code, e.message, { pickupCode: e.code });
    }
    throw e;
  }

  const availability = getPickupAvailability({ policy, totalItemCount, now });
  return json({
    ...availability,
    locations: allPolicies.map((p) => ({
      locationId: p.locationId,
      siteLocationId: p.siteLocationId,
      name: p.name,
      timezone: p.timezone,
      orderingEnabled: p.orderingEnabled,
      businessApproved: p.businessApproved,
      prepTimeMinutes: p.prepTimeMinutes,
      minAdvanceMinutes: p.minAdvanceMinutes,
      cutoffMinutesBeforeClose: p.cutoffMinutesBeforeClose,
    })),
  });
}

/**
 * POST /api/orders
 * Validates basket against a fresh Square Catalog read, validates pickup window, and creates a
 * real Square Order with PICKUP fulfillment in `awaiting_payment` state.
 */
export async function createOrder(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, ORDERS_CREATE_RATE_LIMIT);
  const body = await readJson<CreateOrderRequest>(ctx.request, 32 * 1024);
  if (!body || typeof body !== 'object') {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }

  const idempotencyKey = resolveIdempotencyKey(
    ctx.request.headers.get('Idempotency-Key'),
    body.idempotencyKey,
  );

  // In development only, allow an optional header X-Debug-Now for deterministic time testing
  let now: Date | undefined;
  const debugNow = ctx.request.headers.get('X-Debug-Now');
  if (debugNow && ctx.config.appEnv === 'development') {
    const parsed = Date.parse(debugNow);
    if (Number.isFinite(parsed)) now = new Date(parsed);
  }

  const { order, replayed } = await createPickupOrder({
    config: ctx.config,
    fetch: ctx.fetch,
    request: body,
    idempotencyKey,
    now,
  });

  // Log operational telemetry only — never customer name, email, phone, or notes
  ctx.log.info(replayed ? 'order_replayed' : 'order_created', {
    orderNo: order.orderNo,
    squareOrderId: order.squareOrderId,
    status: order.status,
    pickupMode: order.pickup.mode,
    pickupAt: order.pickup.pickupAt,
    lineCount: order.lines.length,
    itemCount: order.lines.reduce((s, l) => s + l.qty, 0),
    subtotal: order.subtotal,
    tax: order.tax,
    total: order.total,
    replayed,
  });

  return json(order, replayed ? 200 : 201, {
    ...rlHeaders,
    ...(replayed ? { 'X-Idempotent-Replay': 'true' } : {}),
  });
}

/**
 * GET /api/orders/:orderId
 * Public order status lookup (PII-free).
 */
export async function getOrder(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, ORDERS_READ_RATE_LIMIT);
  const orderId = ctx.params?.orderId ?? '';
  const ref = ctx.url.searchParams.get('ref') ?? undefined;
  const status = await getOrderStatus({
    config: ctx.config,
    fetch: ctx.fetch,
    squareOrderId: orderId,
    expectedOrderNo: ref,
  });
  return json(status, 200, rlHeaders);
}

/**
 * GET /api/dev/orders/:orderId
 * Development-only diagnostics endpoint (Sandbox + DIAGNOSTICS_TOKEN; 404 in production).
 * Inspects the raw Square Order and our derived application lifecycle state.
 */
export async function devInspectOrder(ctx: RequestContext): Promise<Response> {
  const sq = requireDevAccess(ctx);
  const orderId = ctx.params?.orderId ?? '';
  if (!orderId) throw new ApiError(400, 'invalid_order_id', 'Missing orderId parameter.');

  const square = new SquareClient({
    environment: 'sandbox',
    accessToken: sq.accessToken,
    fetch: ctx.fetch,
  });

  try {
    const order = await square.retrieveOrder(orderId);
    const lifecycle = deriveOrderLifecycle(order);
    return json({
      ok: true,
      lifecycle,
      squareOrder: order,
    });
  } catch (e) {
    if (e instanceof SquareApiError) {
      if (e.status === 404) throw new ApiError(404, 'order_not_found', 'Square order not found.');
      throw new ApiError(502, 'square_error', 'Square returned an error.', {
        square: { status: e.status, code: e.code },
      });
    }
    if (e instanceof SquareNetworkError) {
      throw new ApiError(504, 'square_unreachable', e.message + '.');
    }
    throw e;
  }
}

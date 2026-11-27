/**
 * Square-Hosted Checkout, Reconciliation & Webhook HTTP Routes (Phase 3).
 *
 *   POST /api/checkout                     → creates idempotent Square Payment Link & canonical Square Order
 *   GET  /api/checkout/:orderNo            → token-authorized customer confirmation & payment verification
 *   POST /api/checkout/:orderNo/reconcile  → token-authorized active payment reconciliation with Square
 *   POST /api/webhooks/square              → HMAC-SHA256 verified Square webhook receiver
 *   POST /api/dev/checkout/:orderNo/pay    → dev-only Sandbox payment execution (cnon:card-nonce-ok / declined)
 */

import {
  createCheckoutSession,
  getCustomerOrderConfirmation,
  processSquareWebhook,
  reconcileCheckoutOrder,
  toCustomerConfirmation,
} from '../checkout/service';
import {
  loadCheckoutSessionByOrderNo,
  saveCheckoutSessionRecord,
  sha256Hex,
} from '../checkout/store';
import type { CreateCheckoutRequest } from '../checkout/types';
import { readJson } from '../http/body';
import { requireDevAccess } from '../http/devGuard';
import { ApiError } from '../http/errors';
import { enforceRateLimit, type RateLimitPolicy } from '../http/rateLimit';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import {
  loadNotificationRecord,
  loadSandboxOutboxMessage,
} from '../notifications/service';
import { resolveIdempotencyKey } from '../orders/idempotency';
import {
  SquareApiError,
  SquareClient,
  SquareNetworkError,
  type SquareFulfillmentState,
} from '../square/client';
import { SQUARE_WEBHOOK_SIGNATURE_HEADER } from '../square/webhook';

export const CHECKOUT_CREATE_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'checkout_create',
  maxRequests: 10,
  windowMs: 60_000,
};

export const CHECKOUT_READ_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'checkout_read',
  maxRequests: 30,
  windowMs: 60_000,
};

export const CHECKOUT_RECONCILE_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'checkout_reconcile',
  maxRequests: 15,
  windowMs: 60_000,
};

function extractOrderToken(request: Request, url: URL, bodyToken?: unknown): string | undefined {
  const header = request.headers.get('X-Order-Token')?.trim();
  if (header) return header;
  const auth = request.headers.get('Authorization')?.trim();
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const query = url.searchParams.get('token')?.trim();
  if (query) return query;
  if (typeof bodyToken === 'string' && bodyToken.trim()) return bodyToken.trim();
  return undefined;
}

/**
 * POST /api/checkout
 * Validates basket & pickup against fresh Square Catalog data, then creates a Square-hosted
 * Payment Link and single canonical Square Order.
 */
export async function createCheckout(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, CHECKOUT_CREATE_RATE_LIMIT);
  const body = await readJson<CreateCheckoutRequest>(ctx.request, 32 * 1024);
  if (!body || typeof body !== 'object') {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }

  const idempotencyKey = resolveIdempotencyKey(
    ctx.request.headers.get('Idempotency-Key'),
    body.idempotencyKey,
  );

  let now: Date | undefined;
  const debugNow = ctx.request.headers.get('X-Debug-Now');
  if (debugNow && ctx.config.appEnv === 'development') {
    const parsed = Date.parse(debugNow);
    if (Number.isFinite(parsed)) now = new Date(parsed);
  }

  const reqOrigin = ctx.request.headers.get('Origin');
  const origin =
    reqOrigin && (reqOrigin === ctx.url.origin || ctx.config.allowedOrigins.includes(reqOrigin))
      ? reqOrigin
      : ctx.url.origin;

  const { response, replayed } = await createCheckoutSession({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    request: body,
    idempotencyKey,
    origin,
    now,
    log: ctx.log,
  });

  // Never log accessToken or customer PII
  ctx.log.info(replayed ? 'checkout_replayed' : 'checkout_created', {
    orderNo: response.orderNo,
    squareOrderId: response.squareOrderId,
    paymentLinkId: response.paymentLinkId,
    status: response.status,
    pickupMode: response.pickup.mode,
    pickupAt: response.pickup.pickupAt,
    subtotal: response.subtotal,
    tax: response.tax,
    total: response.total,
    couponsSupported: response.couponsSupported,
    replayed,
  });

  return json(response, replayed ? 200 : 201, {
    ...rlHeaders,
    ...(replayed ? { 'X-Idempotent-Replay': 'true' } : {}),
  });
}

/**
 * GET /api/checkout/:orderNo
 * Token-protected customer confirmation endpoint. Automatically reconciles with Square when
 * `?reconcile=1` is passed or when the session is still `awaiting_payment`.
 */
export async function getCheckout(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, CHECKOUT_READ_RATE_LIMIT);
  const orderNo = ctx.params?.orderNo ?? '';
  const accessToken = extractOrderToken(ctx.request, ctx.url);
  const reconcile = ctx.url.searchParams.get('reconcile') === '1';

  const confirmation = await getCustomerOrderConfirmation({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    orderNo,
    accessToken,
    reconcile,
    log: ctx.log,
  });

  return json(confirmation, 200, rlHeaders);
}

/**
 * POST /api/checkout/:orderNo/reconcile
 * Explicitly triggers server-side payment verification against Square's Orders & Payments APIs.
 */
export async function reconcileCheckout(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, CHECKOUT_RECONCILE_RATE_LIMIT);
  const orderNo = ctx.params?.orderNo ?? '';
  let bodyToken: unknown;
  if (ctx.request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    const body = await readJson<{ token?: unknown }>(ctx.request, 4 * 1024);
    bodyToken = body?.token;
  }
  const accessToken = extractOrderToken(ctx.request, ctx.url, bodyToken);

  const confirmation = await getCustomerOrderConfirmation({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    orderNo,
    accessToken,
    reconcile: true,
    log: ctx.log,
  });

  return json(confirmation, 200, rlHeaders);
}

/**
 * POST /api/webhooks/square
 * Authenticated Square webhook endpoint (`x-square-hmacsha256-signature`).
 */
export async function squareWebhook(ctx: RequestContext): Promise<Response> {
  const declared = Number(ctx.request.headers.get('Content-Length') ?? '0');
  if (declared > 64 * 1024) {
    throw new ApiError(413, 'payload_too_large', 'Webhook payload is too large.');
  }
  const rawBody = await ctx.request.text();
  if (new TextEncoder().encode(rawBody).length > 64 * 1024) {
    throw new ApiError(413, 'payload_too_large', 'Webhook payload is too large.');
  }

  const signature = ctx.request.headers.get(SQUARE_WEBHOOK_SIGNATURE_HEADER);
  const result = await processSquareWebhook({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    rawBody,
    signatureHeader: signature,
    requestUrl: ctx.url.toString(),
    log: ctx.log,
  });

  return json(result, 200);
}

/**
 * POST /api/dev/checkout/:orderNo/pay
 * Development-only Square Sandbox payment test endpoint (requires DIAGNOSTICS_TOKEN, 404 in production).
 * Calls Square Sandbox `POST /v2/payments` with a Sandbox test nonce (default `cnon:card-nonce-ok`
 * or `cnon:card-nonce-declined`) against the checkout session's canonical Square Order, then runs
 * full server-side payment verification & reconciliation.
 */
export async function devPayCheckoutOrder(ctx: RequestContext): Promise<Response> {
  const sq = requireDevAccess(ctx);
  const orderNo = ctx.params?.orderNo ?? '';
  const body = await readJson<{ sourceId?: string; idempotencyKey?: string }>(ctx.request, 4 * 1024);
  const sourceId = typeof body?.sourceId === 'string' && body.sourceId.trim() ? body.sourceId.trim() : 'cnon:card-nonce-ok';

  const session = await loadCheckoutSessionByOrderNo(ctx.env.CHECKOUT_STORE, orderNo);
  if (!session) {
    throw new ApiError(404, 'order_not_found', `Checkout session ${orderNo} not found.`);
  }

  const square = new SquareClient({
    environment: 'sandbox',
    accessToken: sq.accessToken,
    fetch: ctx.fetch,
  });

  let sqOrder = await square.retrieveOrder(session.squareOrderId);
  // Square's CreatePaymentLink creates the underlying Order in DRAFT state so coupons/options can
  // be edited on the hosted page, then transitions it to OPEN when the buyer submits payment.
  if (sqOrder.state === 'DRAFT') {
    const openDigest = await sha256Hex(`aom-open:${session.squareOrderId}:${sqOrder.version ?? 1}`);
    sqOrder = await square.updateOrder(session.squareOrderId, `aom-opn-${openDigest.slice(0, 36)}`, {
      location_id: sq.locationId,
      version: sqOrder.version ?? 1,
      state: 'OPEN',
    });
  }
  const amount = sqOrder.net_amount_due_money?.amount ?? sqOrder.total_money?.amount ?? session.total;
  const currency = sqOrder.total_money?.currency ?? session.currency;
  const payDigest = await sha256Hex(`aom-devpay:${session.squareOrderId}:${sourceId}:${body?.idempotencyKey ?? Date.now()}`);

  try {
    const payment = await square.createPayment({
      source_id: sourceId,
      idempotency_key: `aom-pay-${payDigest.slice(0, 36)}`,
      amount_money: { amount, currency },
      order_id: session.squareOrderId,
      location_id: sq.locationId,
      autocomplete: true,
      reference_id: session.orderNo,
    });

    const reconciled = await reconcileCheckoutOrder({
      config: ctx.config,
      kv: ctx.env.CHECKOUT_STORE,
      fetch: ctx.fetch,
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      paymentIdHint: payment.id,
      log: ctx.log,
    });

    return json({
      ok: true,
      paymentId: payment.id,
      paymentStatus: payment.status,
      confirmation: toCustomerConfirmation(reconciled, ctx.config),
    });
  } catch (e) {
    if (e instanceof SquareApiError) {
      const declineCode = e.errors[0]?.code ?? 'PAYMENT_DECLINED';
      const updated = {
        ...session,
        lastPaymentStatus: 'FAILED' as const,
        lastFailureReason: declineCode,
        updatedAt: new Date().toISOString(),
      };
      await saveCheckoutSessionRecord(ctx.env.CHECKOUT_STORE, updated);
      return json(
        {
          ok: false,
          code: 'payment_declined',
          squareCode: declineCode,
          message: e.errors[0]?.detail ?? 'Card was declined by Square Sandbox.',
          confirmation: toCustomerConfirmation(updated, ctx.config),
        },
        422,
      );
    }
    if (e instanceof SquareNetworkError) {
      throw new ApiError(504, 'square_unreachable', e.message + '.');
    }
    throw e;
  }
}

/**
 * POST /api/dev/checkout/:orderNo/fulfillment
 * Development-only staff fulfillment status update endpoint (Sandbox + DIAGNOSTICS_TOKEN; 404 in production).
 * Transitions the live Square Order's PICKUP fulfillment state (`RESERVED` → `PREPARED` → `COMPLETED`)
 * via Square's `UpdateOrder` API (`PUT /v2/orders/{id}`), enforces that unpaid orders cannot be
 * marked ready/completed, and triggers the idempotent `order_ready` notification when marked `PREPARED`.
 */
export async function devUpdateFulfillment(ctx: RequestContext): Promise<Response> {
  const sq = requireDevAccess(ctx);
  const orderNo = ctx.params?.orderNo ?? '';
  const body = await readJson<{ state?: string }>(ctx.request, 4 * 1024);
  const targetState = (body?.state ?? '').trim().toUpperCase() as SquareFulfillmentState;

  const allowedStates: SquareFulfillmentState[] = ['RESERVED', 'PREPARED', 'COMPLETED', 'CANCELED'];
  if (!allowedStates.includes(targetState)) {
    throw new ApiError(
      400,
      'invalid_fulfillment_state',
      'state must be one of: RESERVED, PREPARED, COMPLETED, CANCELED.',
    );
  }

  let session = await loadCheckoutSessionByOrderNo(ctx.env.CHECKOUT_STORE, orderNo);
  if (!session) {
    throw new ApiError(404, 'order_not_found', `Checkout session ${orderNo} not found.`);
  }

  // Reconcile first so we have authoritative payment status from Square
  session = await reconcileCheckoutOrder({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    orderNo: session.orderNo,
    squareOrderId: session.squareOrderId,
    log: ctx.log,
  });

  if (targetState !== 'CANCELED' && !session.paymentVerified) {
    throw new ApiError(
      422,
      'payment_required',
      `Cannot transition order ${orderNo} to ${targetState} before payment is verified.`,
    );
  }

  const square = new SquareClient({
    environment: 'sandbox',
    accessToken: sq.accessToken,
    fetch: ctx.fetch,
  });

  try {
    const sqOrder = await square.retrieveOrder(session.squareOrderId);
    const fulfillment =
      sqOrder.fulfillments?.find((f) => f.type === 'PICKUP') ?? sqOrder.fulfillments?.[0];
    const uid = fulfillment?.uid ?? 'pickup-primary';
    const appStateMeta =
      targetState === 'PREPARED'
        ? 'ready_for_pickup'
        : targetState === 'COMPLETED'
          ? 'completed'
          : targetState === 'CANCELED'
            ? 'canceled'
            : 'preparing';

    const updDigest = await sha256Hex(
      `aom-fulfill:${sqOrder.id}:${targetState}:${sqOrder.version ?? 1}`,
    );
    await square.updateOrder(sqOrder.id, `aom-flf-${updDigest.slice(0, 36)}`, {
      location_id: sq.locationId,
      version: sqOrder.version ?? 1,
      ...(targetState === 'COMPLETED'
        ? { state: 'COMPLETED' }
        : targetState === 'CANCELED'
          ? { state: 'CANCELED' }
          : {}),
      fulfillments: [
        {
          ...(fulfillment ?? {}),
          uid,
          type: 'PICKUP',
          state: targetState,
        },
      ],
      metadata: {
        ...(sqOrder.metadata ?? {}),
        aom_app_state: appStateMeta,
      },
    });

    const reconciled = await reconcileCheckoutOrder({
      config: ctx.config,
      kv: ctx.env.CHECKOUT_STORE,
      fetch: ctx.fetch,
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      log: ctx.log,
    });

    return json({
      ok: true,
      fulfillmentState: targetState,
      confirmation: toCustomerConfirmation(reconciled, ctx.config),
    });
  } catch (e) {
    if (e instanceof SquareApiError) {
      throw new ApiError(502, 'square_error', e.errors[0]?.detail ?? 'Square rejected the fulfillment update.', {
        square: { status: e.status, code: e.code },
      });
    }
    if (e instanceof SquareNetworkError) {
      throw new ApiError(504, 'square_unreachable', e.message + '.');
    }
    throw e;
  }
}

/**
 * GET /api/dev/notifications/:orderNo
 * Development-only notification inspection endpoint (Sandbox + DIAGNOSTICS_TOKEN; 404 in production).
 * Returns durable notification records and rendered Sandbox outbox messages (with masked email recipient).
 */
export async function devInspectNotifications(ctx: RequestContext): Promise<Response> {
  requireDevAccess(ctx);
  const orderNo = ctx.params?.orderNo ?? '';
  if (!orderNo) throw new ApiError(400, 'invalid_order_no', 'Missing orderNo parameter.');

  const [confirmedRecord, readyRecord, confirmedOutbox, readyOutbox] = await Promise.all([
    loadNotificationRecord(ctx.env.CHECKOUT_STORE, orderNo, 'order_confirmed'),
    loadNotificationRecord(ctx.env.CHECKOUT_STORE, orderNo, 'order_ready'),
    loadSandboxOutboxMessage(ctx.env.CHECKOUT_STORE, orderNo, 'order_confirmed'),
    loadSandboxOutboxMessage(ctx.env.CHECKOUT_STORE, orderNo, 'order_ready'),
  ]);

  return json({
    ok: true,
    orderNo,
    emailMode: ctx.config.email.mode,
    records: {
      order_confirmed: confirmedRecord,
      order_ready: readyRecord,
    },
    outbox: {
      order_confirmed: confirmedOutbox,
      order_ready: readyOutbox,
    },
  });
}

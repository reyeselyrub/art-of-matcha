/**
 * Protected Business Operations HTTP Routes for `/staff` (Orders, Refunds, Sales, Catalog, Emails).
 *
 * All routes enforce Cloudflare Access RS256 JWT + least-privilege 5-role RBAC (or local dev
 * HttpOnly preview cookie in APP_ENV=development). Hard-blocked in PUBLIC_DEMO_MODE.
 * Never exposes Square or Resend secrets to browser JavaScript.
 */

import { readJson } from '../http/body';
import { ApiError } from '../http/errors';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { listSandboxEmailPreviews } from '../notifications/sandboxEmailLog';
import { authenticateStaffRequest } from '../staff/auth';
import {
  getStaffSalesReport,
  listStaffCatalog,
  listStaffOrders,
  refundStaffOrder,
  transitionStaffOrderStatus,
  updateStaffCatalogItem,
  type StaffOrderTargetStatus,
} from '../staff/operationsService';

export async function staffListOrdersRoute(ctx: RequestContext): Promise<Response> {
  await authenticateStaffRequest(ctx, 'viewOrders');
  const limit = Math.max(1, Math.min(50, Number(ctx.url.searchParams.get('limit') ?? '30') || 30));
  const data = await listStaffOrders({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    limit,
  });
  return json(data, 200, { 'Cache-Control': 'no-store' });
}

export async function staffUpdateOrderStatusRoute(ctx: RequestContext): Promise<Response> {
  const actor = await authenticateStaffRequest(ctx, 'updateOrderStatus');
  const orderNo = ctx.params?.orderNo ?? '';
  if (!orderNo) throw new ApiError(400, 'invalid_order_no', 'Missing orderNo parameter.');

  const body = await readJson<{ status?: unknown; expectedVersion?: unknown }>(ctx.request, 4 * 1024);
  const status = typeof body?.status === 'string' ? body.status.trim() : '';
  const allowed: StaffOrderTargetStatus[] = ['preparing', 'ready_for_pickup', 'completed', 'canceled'];
  if (!allowed.includes(status as StaffOrderTargetStatus)) {
    throw new ApiError(400, 'invalid_status', `status must be one of: ${allowed.join(', ')}.`);
  }

  const expectedVersion =
    typeof body?.expectedVersion === 'number' && Number.isInteger(body.expectedVersion)
      ? body.expectedVersion
      : undefined;

  const result = await transitionStaffOrderStatus({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    orderNoOrId: orderNo,
    targetStatus: status as StaffOrderTargetStatus,
    expectedVersion,
    actorEmail: actor.email,
    log: ctx.log,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffRefundOrderRoute(ctx: RequestContext): Promise<Response> {
  const actor = await authenticateStaffRequest(ctx, 'issueRefund');
  const orderNo = ctx.params?.orderNo ?? '';
  if (!orderNo) throw new ApiError(400, 'invalid_order_no', 'Missing orderNo parameter.');

  const body = await readJson<{ reason?: unknown; amountCents?: unknown }>(ctx.request, 4 * 1024).catch(() => ({}));
  const reason = typeof (body as { reason?: unknown })?.reason === 'string' ? (body as { reason: string }).reason : undefined;
  const amountCents =
    typeof (body as { amountCents?: unknown })?.amountCents === 'number'
      ? (body as { amountCents: number }).amountCents
      : undefined;

  const result = await refundStaffOrder({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    orderNoOrId: orderNo,
    reason,
    amountCents,
    actorEmail: actor.email,
    log: ctx.log,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffSalesReportRoute(ctx: RequestContext): Promise<Response> {
  await authenticateStaffRequest(ctx, 'viewSales');
  const report = await getStaffSalesReport({
    config: ctx.config,
    fetch: ctx.fetch,
  });
  return json(report, 200, { 'Cache-Control': 'no-store' });
}

export async function staffListCatalogRoute(ctx: RequestContext): Promise<Response> {
  await authenticateStaffRequest(ctx, 'manageCatalog');
  const data = await listStaffCatalog({
    config: ctx.config,
    fetch: ctx.fetch,
  });
  return json(data, 200, { 'Cache-Control': 'no-store' });
}

export async function staffUpdateCatalogRoute(ctx: RequestContext): Promise<Response> {
  const actor = await authenticateStaffRequest(ctx, 'manageCatalog');
  const pid = ctx.params?.pid ?? '';
  if (!pid) throw new ApiError(400, 'invalid_pid', 'Missing product ID.');

  const body = await readJson<{ priceCents?: unknown; available?: unknown }>(ctx.request, 4 * 1024);
  const priceCents = typeof body?.priceCents === 'number' ? body.priceCents : undefined;
  const available = typeof body?.available === 'boolean' ? body.available : undefined;

  const result = await updateStaffCatalogItem({
    config: ctx.config,
    fetch: ctx.fetch,
    pid,
    priceCents,
    available,
    actorEmail: actor.email,
    log: ctx.log,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffEmailPreviewsRoute(ctx: RequestContext): Promise<Response> {
  await authenticateStaffRequest(ctx, 'viewEmails');
  const previews = await listSandboxEmailPreviews(ctx.env.CHECKOUT_STORE);
  return json(
    {
      ok: true,
      emailMode: ctx.config.email.mode,
      environment: ctx.config.square.environment,
      previews,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
}

import { applyImport, PlanChangedError, previewImport } from '../catalog/importer';
import { clearMenuCache, locationCurrency } from '../catalog/menuService';
import {
  applyApprovedPriceSync,
  previewApprovedPriceSync,
  PriceSyncIntegrityError,
} from '../catalog/priceSync';
import { readJson } from '../http/body';
import { requireDevAccess } from '../http/devGuard';
import { ApiError } from '../http/errors';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { SquareApiError, SquareClient, SquareNetworkError } from '../square/client';

/**
 * Development-only catalog tools (Sandbox + diagnostics token; 404 in production).
 *
 *   GET  /api/dev/catalog/preview  → what an import would create / map / skip. Read-only.
 *   POST /api/dev/catalog/import   → { "confirm": "<hash from the preview>" }. Create-only.
 */

function squareFor(ctx: RequestContext) {
  const sq = requireDevAccess(ctx);
  return { square: new SquareClient({ environment: 'sandbox', accessToken: sq.accessToken, fetch: ctx.fetch }), locationId: sq.locationId };
}

function upstream(ctx: RequestContext, e: unknown): never {
  if (e instanceof SquareApiError) {
    ctx.log.warn('catalog_square_error', { status: e.status, squareCode: e.code });
    throw new ApiError(502, 'square_error', 'Square returned an error.', { square: { status: e.status, code: e.code, errors: e.errors.map((x) => ({ code: x.code, field: x.field, detail: x.detail })) } });
  }
  if (e instanceof SquareNetworkError) throw new ApiError(504, 'square_unreachable', e.message + '.');
  throw e;
}

export async function catalogPreview(ctx: RequestContext): Promise<Response> {
  const { square, locationId } = squareFor(ctx);
  try {
    const plan = await previewImport(square, locationId, await locationCurrency(square, locationId));
    const { objects, ...rest } = plan;
    return json({ ...rest, objectsToCreate: objects.length, objects });
  } catch (e) {
    upstream(ctx, e);
  }
}

export async function catalogImport(ctx: RequestContext): Promise<Response> {
  const { square, locationId } = squareFor(ctx);
  const body = await readJson<{ confirm?: unknown }>(ctx.request, 4 * 1024);
  const confirm = typeof body?.confirm === 'string' ? body.confirm.trim() : '';
  if (!/^[a-f0-9]{64}$/.test(confirm)) throw new ApiError(400, 'confirmation_required', 'Pass { "confirm": "<hash>" } with the hash from the preview.');
  try {
    const result = await applyImport(square, locationId, await locationCurrency(square, locationId), confirm);
    clearMenuCache();
    ctx.log.info('catalog_import_done', { created: result.created });
    return json({ ok: true, created: result.created, summary: result.plan.summary, hash: result.plan.hash });
  } catch (e) {
    if (e instanceof PlanChangedError) throw new ApiError(409, 'plan_changed', e.message, { currentHash: e.currentHash });
    upstream(ctx, e);
  }
}

export async function catalogPricesPreview(ctx: RequestContext): Promise<Response> {
  const { square, locationId } = squareFor(ctx);
  try {
    const plan = await previewApprovedPriceSync(square, locationId, await locationCurrency(square, locationId));
    const { objectsToUpsert, ...rest } = plan;
    return json({ ...rest, objectsToUpdate: objectsToUpsert.length });
  } catch (e) {
    if (e instanceof PriceSyncIntegrityError) {
      throw new ApiError(409, e.code, e.message, e.details);
    }
    upstream(ctx, e);
  }
}

export async function catalogPricesApply(ctx: RequestContext): Promise<Response> {
  const { square, locationId } = squareFor(ctx);
  const body = await readJson<{ confirm?: unknown }>(ctx.request, 4 * 1024);
  const confirm = typeof body?.confirm === 'string' ? body.confirm.trim() : '';
  if (!/^[a-f0-9]{64}$/.test(confirm)) {
    throw new ApiError(400, 'confirmation_required', 'Pass { "confirm": "<hash>" } with the fresh 64-character hash from the price preview.');
  }
  try {
    const result = await applyApprovedPriceSync(square, locationId, await locationCurrency(square, locationId), confirm);
    clearMenuCache();
    ctx.log.info('catalog_price_sync_done', { updatedCount: result.updatedCount, locationId });
    return json(result);
  } catch (e) {
    if (e instanceof PlanChangedError) {
      throw new ApiError(409, 'plan_changed', e.message, { currentHash: e.currentHash });
    }
    if (e instanceof PriceSyncIntegrityError) {
      throw new ApiError(409, e.code, e.message, e.details);
    }
    upstream(ctx, e);
  }
}

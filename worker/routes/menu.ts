import { getMenu } from '../catalog/menuService';
import { quoteCart, QUOTE_LIMITS } from '../catalog/pricing';
import type { QuoteLineRequest } from '../catalog/types';
import { readJson } from '../http/body';
import { ApiError } from '../http/errors';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { SquareApiError, SquareNetworkError } from '../square/client';

async function loadMenu(ctx: RequestContext) {
  if (ctx.config.issues.length) throw new ApiError(503, 'menu_unavailable', 'The online menu is not configured yet.');
  try {
    return await getMenu(ctx.config, ctx.fetch);
  } catch (e) {
    ctx.log.warn('menu_load_failed', {
      error: e instanceof SquareApiError ? `square_${e.status}` : e instanceof SquareNetworkError ? `square_${e.reason}` : (e as Error)?.name,
      squareCode: e instanceof SquareApiError ? e.code : undefined,
    });
    throw new ApiError(503, 'menu_unavailable', 'The menu is temporarily unavailable. Please try again shortly.', undefined, { 'Retry-After': '30' });
  }
}

/**
 * GET /api/menu — public. Square's prices and availability for every website product.
 * Contains no credentials or customer data; browsers/CDN may cache it briefly.
 */
export async function menu(ctx: RequestContext): Promise<Response> {
  const data = await loadMenu(ctx);
  return json(data, 200, { 'Cache-Control': data.stale ? 'no-store' : 'public, max-age=30' });
}

/**
 * POST /api/cart/quote — prices a basket on the server from Square data.
 * Body: { lines: [{ pid, qty, config?, variation? }] }. Creates nothing (no order, no payment).
 */
export async function cartQuote(ctx: RequestContext): Promise<Response> {
  const body = await readJson<{ lines?: unknown }>(ctx.request, 32 * 1024);
  if (!body || typeof body !== 'object' || !Array.isArray(body.lines))
    throw new ApiError(400, 'invalid_request', 'Body must be { "lines": [ … ] }.');
  if (body.lines.length > QUOTE_LIMITS.maxLines) throw new ApiError(400, 'invalid_request', `At most ${QUOTE_LIMITS.maxLines} lines.`);
  const data = await loadMenu(ctx);
  const quote = quoteCart(data, body.lines as QuoteLineRequest[]);
  return json({ ...quote, stale: data.stale }, quote.ok ? 200 : 422);
}

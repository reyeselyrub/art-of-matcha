/**
 * Art of Matcha — Cloudflare Worker entry.
 *
 * One Worker serves the whole site:
 *   /api/*   → this code (wrangler.jsonc: assets.run_worker_first = ["/api/*"])
 *   anything else → the built React app in dist/ via the ASSETS binding (unchanged behaviour,
 *                   including the single-page-application fallback)
 */

import { drainPendingNotifications } from './checkout/service';
import { handlePublicDemoRoute } from './demo/publicDemo';
import { loadConfig, type Env } from './env';
import { ApiError } from './http/errors';
import { checkCors } from './http/cors';
import { errorResponse, withHeaders } from './http/respond';
import { Router, type RequestContext } from './http/router';
import { createLogger, type LogSink } from './lib/log';
import {
  catalogImport,
  catalogPreview,
  catalogPricesApply,
  catalogPricesPreview,
} from './routes/catalogDev';
import {
  createCheckout,
  devInspectNotifications,
  devPayCheckoutOrder,
  devUpdateFulfillment,
  getCheckout,
  reconcileCheckout,
  squareWebhook,
} from './routes/checkout';
import {
  devClubOutbox,
  devClubSummary,
  subscribeClub,
  unsubscribeClubGet,
  unsubscribeClubPost,
} from './routes/club';
import { squareDiagnostics } from './routes/diagnostics';
import { health } from './routes/health';
import { cafeLocations } from './routes/locations';
import { cartQuote, menu } from './routes/menu';
import { createOrder, devInspectOrder, getOrder, pickupConfig } from './routes/orders';
import {
  cancelReservation,
  createReservation,
  devReservationOutboxRoute,
  getReservation,
  modifyReservation,
  reservationAvailability,
  reservationLocations,
  staffAuditLogRoute,
  staffBlockDateRoute,
  staffDevLoginRoute,
  staffDevLogoutRoute,
  staffExportReservationsRoute,
  staffListReservationsRoute,
  staffMeRoute,
  staffUnblockDateRoute,
  staffUpdateSettingsRoute,
  staffUpdateStatusRoute,
} from './routes/reservations';
import {
  staffEmailPreviewsRoute,
  staffListCatalogRoute,
  staffListOrdersRoute,
  staffRefundOrderRoute,
  staffSalesReportRoute,
  staffUpdateCatalogRoute,
  staffUpdateOrderStatusRoute,
} from './routes/staffOps';

export { ReservationLedgerDO } from './reservations/durableObject';

export const router = new Router()
  .get('/api/health', health)
  .get('/api/locations', cafeLocations)
  .get('/api/menu', menu)
  .post('/api/cart/quote', cartQuote)
  .get('/api/pickup/config', pickupConfig)
  .post('/api/orders', createOrder)
  .get('/api/orders/:orderId', getOrder)
  .post('/api/checkout', createCheckout)
  .get('/api/checkout/:orderNo', getCheckout)
  .post('/api/checkout/:orderNo/reconcile', reconcileCheckout)
  .post('/api/webhooks/square', squareWebhook)
  .post('/api/club/subscribe', subscribeClub)
  .get('/api/club/unsubscribe', unsubscribeClubGet)
  .post('/api/club/unsubscribe', unsubscribeClubPost)
  .get('/api/reservations/locations', reservationLocations)
  .get('/api/reservations/availability', reservationAvailability)
  .post('/api/reservations', createReservation)
  .get('/api/reservations/:reference', getReservation)
  .patch('/api/reservations/:reference', modifyReservation)
  .post('/api/reservations/:reference/cancel', cancelReservation)
  .get('/api/staff/me', staffMeRoute)
  .post('/api/staff/dev-login', staffDevLoginRoute)
  .post('/api/staff/dev-logout', staffDevLogoutRoute)
  .get('/api/staff/reservations/audit', staffAuditLogRoute)
  .get('/api/staff/reservations/export', staffExportReservationsRoute)
  .get('/api/staff/reservations', staffListReservationsRoute)
  .patch('/api/staff/reservations/:reference/status', staffUpdateStatusRoute)
  .post('/api/staff/reservations/:locationId/blocked-dates', staffBlockDateRoute)
  .delete('/api/staff/reservations/:locationId/blocked-dates/:date', staffUnblockDateRoute)
  .patch('/api/staff/reservations/:locationId/settings', staffUpdateSettingsRoute)
  .get('/api/staff/orders', staffListOrdersRoute)
  .post('/api/staff/orders/:orderNo/status', staffUpdateOrderStatusRoute)
  .post('/api/staff/orders/:orderNo/refund', staffRefundOrderRoute)
  .get('/api/staff/sales', staffSalesReportRoute)
  .get('/api/staff/catalog', staffListCatalogRoute)
  .patch('/api/staff/catalog/:pid', staffUpdateCatalogRoute)
  .get('/api/staff/emails', staffEmailPreviewsRoute)
  .get('/api/dev/square', squareDiagnostics)
  .get('/api/dev/catalog/preview', catalogPreview)
  .post('/api/dev/catalog/import', catalogImport)
  .get('/api/dev/catalog/prices/preview', catalogPricesPreview)
  .post('/api/dev/catalog/prices/apply', catalogPricesApply)
  .get('/api/dev/orders/:orderId', devInspectOrder)
  .post('/api/dev/checkout/:orderNo/pay', devPayCheckoutOrder)
  .post('/api/dev/checkout/:orderNo/fulfillment', devUpdateFulfillment)
  .get('/api/dev/notifications/:orderNo', devInspectNotifications)
  .get('/api/dev/club/summary', devClubSummary)
  .get('/api/dev/club/outbox', devClubOutbox)
  .get('/api/dev/reservations/:reference/outbox', devReservationOutboxRoute);

export interface WorkerDeps {
  fetch?: typeof fetch;
  logSink?: LogSink;
}

export function createWorker(deps: WorkerDeps = {}) {
  const outbound: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));

  async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
    const requestId = request.headers.get('cf-ray') ?? crypto.randomUUID();
    const config = loadConfig(env);
    const log = createLogger({ requestId, env: config.appEnv }, deps.logSink);
    const started = Date.now();
    let cors: Record<string, string> = {};
    let res: Response;
    try {
      const decision = checkCors(request, url, config.allowedOrigins);
      cors = decision.headers;
      if (decision.preflight) res = decision.preflight;
      else if (config.publicDemoMode) {
        const ctx: RequestContext = { request, url, env, config, requestId, log, fetch: outbound };
        res = await handlePublicDemoRoute(ctx);
      } else {
        const handler = router.resolve(request.method, url.pathname);
        const ctx: RequestContext = { request, url, env, config, requestId, log, fetch: outbound };
        res = await handler(ctx);
      }
    } catch (e) {
      if (e instanceof ApiError) {
        res = errorResponse(e, requestId);
        if (e.status >= 500) log.warn('api_error', { code: e.code, status: e.status });
      } else {
        log.error('unhandled_error', { errorName: (e as Error)?.name, errorMessage: (e as Error)?.message });
        res = errorResponse(new ApiError(500, 'internal_error', 'Something went wrong. Please try again.'), requestId);
      }
    }
    // Path only — query strings may carry personal data.
    log.info('request', { method: request.method, path: url.pathname, status: res.status, durationMs: Date.now() - started });
    return withHeaders(res, { ...cors, 'X-Request-Id': requestId });
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handleApi(request, env, url);
      return env.ASSETS.fetch(request);
    },
    async scheduled(_event: { cron?: string; scheduledTime?: number }, env: Env): Promise<void> {
      const config = loadConfig(env);
      if (config.publicDemoMode) return;
      const log = createLogger({ requestId: `cron-${crypto.randomUUID()}`, env: config.appEnv }, deps.logSink);
      try {
        const result = await drainPendingNotifications({
          config,
          kv: env.CHECKOUT_STORE,
          fetch: outbound,
          log,
        });
        if (result.checked > 0) {
          log.info('cron_notifications_drained', result);
        }
      } catch (e) {
        log.error('cron_notifications_error', {
          errorName: (e as Error)?.name,
          errorMessage: (e as Error)?.message,
        });
      }
    },
  };
}

export default createWorker();

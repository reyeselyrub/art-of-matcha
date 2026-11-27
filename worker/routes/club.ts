/**
 * Join the Club & Email Marketing HTTP Routes (Phase 5).
 *
 *   POST /api/club/subscribe      → public signup (Join the Club & Newsletter forms)
 *   GET  /api/club/unsubscribe    → public one-click unsubscribe (branded HTML or JSON)
 *   POST /api/club/unsubscribe    → RFC 8058 one-click unsubscribe (List-Unsubscribe-Post)
 *   GET  /api/dev/club/summary    → dev-only aggregate subscriber counts (no raw emails)
 *   GET  /api/dev/club/outbox     → dev-only masked subscriber & Sandbox welcome outbox lookup
 *
 * Security & privacy:
 *   - No public API ever exposes subscriber lists, raw email addresses, or consent records.
 *   - Raw emails are never logged or returned in API responses.
 */

import {
  MATCHA_CLUB_GROUP_NAME,
  subscribeToClub,
  unsubscribeFromClub,
} from '../club/service';
import {
  getClubSummaryStats,
  hashEmail,
  loadClubWelcomeOutbox,
  loadSubscriber,
  normalizeEmail,
} from '../club/store';
import { renderUnsubscribeErrorPage, renderUnsubscribePage } from '../club/templates';
import type { ClubSubscribeRequest } from '../club/types';
import { readJson } from '../http/body';
import { requireDevAccess } from '../http/devGuard';
import { ApiError } from '../http/errors';
import { clientIdentifier, enforceRateLimit, type RateLimitPolicy } from '../http/rateLimit';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';

export const CLUB_SUBSCRIBE_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'club_subscribe',
  maxRequests: 5,
  windowMs: 10 * 60_000,
};

export const CLUB_UNSUBSCRIBE_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'club_unsubscribe',
  maxRequests: 20,
  windowMs: 60_000,
};

function resolvePublicOrigin(ctx: RequestContext): string {
  const reqOrigin = ctx.request.headers.get('Origin');
  if (
    reqOrigin &&
    (reqOrigin === ctx.url.origin || ctx.config.allowedOrigins.includes(reqOrigin))
  ) {
    return reqOrigin;
  }
  return ctx.url.origin;
}

function prefersJson(request: Request): boolean {
  const accept = (request.headers.get('Accept') ?? '').toLowerCase();
  if (!accept) return false;
  if (accept.includes('application/json') && !accept.includes('text/html')) return true;
  return accept.startsWith('application/json');
}

/**
 * POST /api/club/subscribe
 * Validates email, optional firstName, explicit marketing consent, honeypot / Turnstile,
 * syncs to Square Customer Directory ("The Matcha Club"), and sends an idempotent Welcome Email.
 */
export async function subscribeClub(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, CLUB_SUBSCRIBE_RATE_LIMIT);
  const body = await readJson<ClubSubscribeRequest>(ctx.request, 8 * 1024);
  if (!body || typeof body !== 'object') {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }

  let now: Date | undefined;
  const debugNow = ctx.request.headers.get('X-Debug-Now');
  if (debugNow && ctx.config.appEnv === 'development') {
    const parsed = Date.parse(debugNow);
    if (Number.isFinite(parsed)) now = new Date(parsed);
  }

  const response = await subscribeToClub({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    request: body,
    origin: resolvePublicOrigin(ctx),
    remoteIp: clientIdentifier(ctx.request),
    now,
    log: ctx.log,
  });

  const statusCode = response.status === 'already_subscribed' ? 200 : 201;
  return json(response, statusCode, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

/**
 * GET /api/club/unsubscribe?token=<token>
 * Immediately unsubscribes and suppresses the subscriber.
 * Returns a branded Art of Matcha HTML confirmation page for browsers, or JSON when requested.
 */
export async function unsubscribeClubGet(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, CLUB_UNSUBSCRIBE_RATE_LIMIT);
  const token = ctx.url.searchParams.get('token');
  const wantJson = prefersJson(ctx.request);
  const siteUrl = ctx.url.origin;

  try {
    const result = await unsubscribeFromClub({
      config: ctx.config,
      kv: ctx.env.CHECKOUT_STORE,
      fetch: ctx.fetch,
      token,
      log: ctx.log,
    });

    if (wantJson) {
      return json(result, 200, {
        ...rlHeaders,
        'Cache-Control': 'no-store',
      });
    }

    const html = renderUnsubscribePage(result.status === 'already_unsubscribed', siteUrl);
    return new Response(html, {
      status: 200,
      headers: {
        ...rlHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    if (!wantJson && e instanceof ApiError) {
      const html = renderUnsubscribeErrorPage(e.message, siteUrl);
      return new Response(html, {
        status: e.status,
        headers: {
          ...rlHeaders,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
    throw e;
  }
}

/**
 * POST /api/club/unsubscribe
 * Supports RFC 8058 One-Click Unsubscribe (`?token=...` with form-encoded body) and JSON `{ token }`.
 */
export async function unsubscribeClubPost(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, CLUB_UNSUBSCRIBE_RATE_LIMIT);
  let token = ctx.url.searchParams.get('token')?.trim() || undefined;

  if (!token) {
    const ct = (ctx.request.headers.get('Content-Type') ?? '').toLowerCase();
    if (ct.includes('application/json')) {
      const body = await readJson<{ token?: string }>(ctx.request, 4 * 1024);
      if (typeof body?.token === 'string' && body.token.trim()) {
        token = body.token.trim();
      }
    }
  }

  const result = await unsubscribeFromClub({
    config: ctx.config,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    token,
    log: ctx.log,
  });

  return json(result, 200, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

/**
 * GET /api/dev/club/summary
 * Dev-only aggregate counts (never exposes subscriber lists or raw emails; 404 in production).
 */
export async function devClubSummary(ctx: RequestContext): Promise<Response> {
  requireDevAccess(ctx);
  const stats = await getClubSummaryStats(ctx.env.CHECKOUT_STORE);
  return json(
    {
      ok: true,
      squareGroupName: MATCHA_CLUB_GROUP_NAME,
      emailMode: ctx.config.email.mode,
      mailingAddressApproved: ctx.config.email.mailingAddressApproved,
      stats,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
}

/**
 * GET /api/dev/club/outbox?email=<email> or ?emailHash=<sha256>
 * Dev-only inspection of masked subscriber metadata and captured Sandbox welcome email (404 in prod).
 */
export async function devClubOutbox(ctx: RequestContext): Promise<Response> {
  requireDevAccess(ctx);
  const rawEmail = ctx.url.searchParams.get('email')?.trim();
  const rawHash = ctx.url.searchParams.get('emailHash')?.trim();

  let emailHash: string | undefined;
  if (rawHash) {
    emailHash = rawHash.toLowerCase();
  } else if (rawEmail) {
    emailHash = await hashEmail(normalizeEmail(rawEmail));
  }

  if (!emailHash) {
    throw new ApiError(400, 'invalid_request', 'Provide ?email= or ?emailHash= query parameter.');
  }

  const [subscriber, welcomeOutbox] = await Promise.all([
    loadSubscriber(ctx.env.CHECKOUT_STORE, emailHash),
    loadClubWelcomeOutbox(ctx.env.CHECKOUT_STORE, emailHash),
  ]);

  if (!subscriber && !welcomeOutbox) {
    throw new ApiError(404, 'subscriber_not_found', 'No Matcha Club record found for that lookup.');
  }

  return json(
    {
      ok: true,
      subscriber: subscriber
        ? {
            emailHash: subscriber.emailHash,
            emailMasked: subscriber.emailMasked,
            firstName: subscriber.firstName,
            status: subscriber.status,
            marketingConsent: subscriber.marketingConsent,
            consentTimestamp: subscriber.consentTimestamp,
            consentSource: subscriber.consentSource,
            squareCustomerId: subscriber.squareCustomerId,
            squareGroupId: subscriber.squareGroupId,
            resendContactId: subscriber.resendContactId,
            welcomeEmailStatus: subscriber.welcomeEmailStatus,
            welcomeEmailId: subscriber.welcomeEmailId,
            welcomeEmailSentAt: subscriber.welcomeEmailSentAt,
            unsubscribedAt: subscriber.unsubscribedAt,
            createdAt: subscriber.createdAt,
            updatedAt: subscriber.updatedAt,
          }
        : null,
      welcomeOutbox,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
}

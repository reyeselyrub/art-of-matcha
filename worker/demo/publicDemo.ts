/**
 * Isolated Public Portfolio Demo Mode (`PUBLIC_DEMO_MODE=true`).
 *
 * Security & Isolation Guarantees:
 *   1. ZERO external network calls (never calls Square API or Resend API).
 *   2. ZERO persistent writes (never writes to Cloudflare KV or SQLite Durable Objects).
 *   3. ZERO credentials required or exposed (no Square/Resend/Staff/Diagnostics secrets).
 *   4. All `/api/dev/:path` routes and `/api/staff/dev-login` return `404` (indistinguishable from unknown paths).
 *   5. All `/api/staff/:path` routes fail closed (`401`/`403`) — staff showcase runs purely client-side
 *      on synthetic sample data so real staff APIs and customer records are never exposed.
 *   6. All mutating commerce/reservation endpoints (`POST /api/orders`, `POST /api/checkout`,
 *      `POST /api/webhooks/square`, `POST /api/reservations`, `PATCH /api/reservations/:ref`,
 *      `POST /api/reservations/:ref/cancel`) return `403 demo_mode_read_only` so anonymous public
 *      visitors can never create genuine merchant orders, exhaust table capacity, or email anyone.
 */

import { EXTRAS, MILKS, PRODUCTS, SWEETNESS, isDrink } from '../../src/data/catalog';
import { quoteCart, QUOTE_LIMITS } from '../catalog/pricing';
import type { MenuProduct, PublicMenu, QuoteLineRequest } from '../catalog/types';
import { readJson } from '../http/body';
import { ApiError } from '../http/errors';
import { enforceRateLimit } from '../http/rateLimit';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { buildDefaultPlaceholderContact, buildDefaultPlaceholderLocations } from '../locations/config';
import { buildDefaultPickupPolicies, getPickupAvailability } from '../orders/pickup';
import {
  buildDefaultSandboxReservationPolicies,
  computeCandidateSlots,
  countAvailableTables,
  ReservationPolicyError,
} from '../reservations/policy';
import type { ReservationAvailabilityResponse } from '../reservations/types';

const DEMO_LOCATION_PLACEHOLDER = 'DEMO_PORTFOLIO_LOC';
const DEMO_CLUB_RL = { bucket: 'demo_club', maxRequests: 10, windowMs: 10 * 60_000 };
const DEMO_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Builds the synchronized 11-product demo menu directly from catalog defaults (zero Square calls). */
export function buildDemoPublicMenu(now = new Date()): PublicMenu {
  const products: MenuProduct[] = PRODUCTS.map((p) => ({
    id: p.id,
    name: p.name,
    available: true,
    price: p.price,
    variations: [{ id: 'regular', name: 'Regular', price: p.price, available: true }],
    groups: isDrink(p)
      ? [
          {
            kind: 'milk',
            name: 'Milk',
            min: 1,
            max: 1,
            options: MILKS.map((m) => ({
              id: m.id,
              name: m.name,
              price: m.id === p.baseMilk ? 0 : m.price,
              available: true,
              onByDefault: m.id === p.baseMilk,
            })),
          },
          {
            kind: 'sweetness',
            name: 'Sweetness',
            min: 1,
            max: 1,
            options: SWEETNESS.map((s) => ({
              id: s,
              name: s,
              price: 0,
              available: true,
              onByDefault: s === 'Regular',
            })),
          },
          {
            kind: 'extras',
            name: 'Add-ons',
            min: 0,
            max: 0,
            options: EXTRAS.map((e) => ({
              id: e.id,
              name: e.name,
              price: e.price,
              available: true,
              onByDefault: false,
            })),
          },
        ]
      : [],
  }));

  return {
    source: 'square',
    environment: 'sandbox',
    currency: 'USD',
    fetchedAt: now.toISOString(),
    stale: false,
    products,
  };
}

/**
 * Stateless synthetic reservation availability for Public Demo Mode.
 * Applies deterministic sample occupancy (e.g. popular midday slots showing fewer remaining
 * tables) without ever touching a shared Durable Object or allowing traffic to exhaust capacity.
 */
export function buildDemoReservationAvailability(opts: {
  locationId: string;
  date: string;
  partySize: number;
  now?: Date;
}): ReservationAvailabilityResponse {
  const policies = buildDefaultSandboxReservationPolicies('hello@artofmatcha.example');
  const policy = policies.find((p) => p.locationId === opts.locationId);
  if (!policy) {
    throw new ApiError(404, 'location_not_found', `Unknown demo café location "${opts.locationId}".`);
  }

  let computed;
  try {
    computed = computeCandidateSlots({
      policy,
      effectiveHours: policy.weeklyHours,
      blockedDates: new Map(),
      dateStr: opts.date,
      partySize: opts.partySize,
      now: opts.now ?? new Date(),
    });
  } catch (e) {
    if (e instanceof ReservationPolicyError) {
      throw new ApiError(e.status, e.code, e.message);
    }
    throw e;
  }

  const totalMatchingTables = countAvailableTables(policy.tables, opts.partySize, new Set());
  const slots = computed.candidates.map((c, idx) => {
    // Deterministic realistic midday demand simulation: never exhausts capacity across a full day
    const sampleBooked =
      totalMatchingTables > 2 && (idx === 3 || idx === 4 || idx === 6)
        ? Math.min(totalMatchingTables - 1, 2)
        : totalMatchingTables > 1 && idx === 5
          ? 1
          : 0;
    const remainingTables = Math.max(0, totalMatchingTables - sampleBooked);
    return {
      startsAt: new Date(c.startsAtMs).toISOString(),
      endsAt: new Date(c.endsAtMs).toISOString(),
      localTime: c.localTime,
      durationMinutes: computed.durationMinutes,
      available: remainingTables > 0,
      remainingTables,
      ...(remainingTables === 0 ? { unavailableReason: 'All suitable tables are booked at this time.' } : {}),
    };
  });

  return {
    ok: true,
    locationId: policy.locationId,
    displayName: policy.displayName,
    date: opts.date,
    partySize: opts.partySize,
    timezone: policy.timezone,
    closed: computed.closed,
    ...(computed.closedReason ? { closedReason: computed.closedReason } : {}),
    ...(computed.schedule ? { schedule: computed.schedule } : {}),
    slots,
    isPlaceholderConfig: true,
  };
}

/**
 * Complete API firewall for `PUBLIC_DEMO_MODE=true`.
 * Every `/api/*` request passes through here and NEVER reaches production/sandbox handlers.
 */
export async function handlePublicDemoRoute(ctx: RequestContext): Promise<Response> {
  const { method } = ctx.request;
  const path = ctx.url.pathname;

  // 1. Hard-hide all privileged dev endpoints & dev-login routes (404 indistinguishable from unknown)
  if (
    path.startsWith('/api/dev/') ||
    path === '/api/dev' ||
    path === '/api/staff/dev-login' ||
    path === '/api/staff/dev-logout'
  ) {
    throw new ApiError(404, 'not_found', 'Not found.');
  }

  // 2. Public health check (reports isolated public demo mode)
  if (method === 'GET' && path === '/api/health') {
    return json({
      status: 'ok',
      service: 'art-of-matcha-api',
      environment: 'demo',
      publicDemoMode: true,
      time: new Date().toISOString(),
      checks: {
        config: 'ok',
        square: 'demo_isolated',
        kv: 'demo_isolated',
        reservationsLedger: 'demo_isolated',
      },
    });
  }

  // 3. Synchronized demo menu & server-side cart quote (zero Square calls)
  if (method === 'GET' && path === '/api/menu') {
    return json(buildDemoPublicMenu(), 200, { 'Cache-Control': 'public, max-age=60' });
  }

  if (method === 'POST' && path === '/api/cart/quote') {
    const body = await readJson<{ lines?: unknown }>(ctx.request, 32 * 1024);
    if (!body || typeof body !== 'object' || !Array.isArray(body.lines)) {
      throw new ApiError(400, 'invalid_request', 'Body must be { "lines": [ … ] }.');
    }
    if (body.lines.length > QUOTE_LIMITS.maxLines) {
      throw new ApiError(400, 'invalid_request', `At most ${QUOTE_LIMITS.maxLines} lines.`);
    }
    const menuData = buildDemoPublicMenu();
    const quote = quoteCart(menuData, body.lines as QuoteLineRequest[]);
    return json({ ...quote, stale: false, demoMode: true }, quote.ok ? 200 : 422);
  }

  // 4. Fictional Dallas Demo Locations (directions disabled cleanly)
  if (method === 'GET' && path === '/api/locations') {
    const locations = buildDefaultPlaceholderLocations('hello@artofmatcha.example');
    const contact = buildDefaultPlaceholderContact();
    return json(
      {
        locations,
        contact,
        allAddressesApproved: false,
        demoMode: true,
      },
      200,
      { 'Cache-Control': 'public, max-age=60' },
    );
  }

  // 5. Simulated Pickup Availability Slots (zero Square calls)
  if (method === 'GET' && path === '/api/pickup/config') {
    const policies = buildDefaultPickupPolicies(DEMO_LOCATION_PLACEHOLDER);
    const requestedLoc = ctx.url.searchParams.get('locationId')?.trim() || 'blush';
    const policy =
      policies.find((p) => p.siteLocationId === requestedLoc || p.locationId === requestedLoc) ??
      policies[0];
    const itemCount = Math.max(1, Math.min(20, Number(ctx.url.searchParams.get('itemCount') ?? '1') || 1));
    const avail = getPickupAvailability({ policy, totalItemCount: itemCount, now: new Date() });
    return json({ ...avail, demoMode: true }, 200, { 'Cache-Control': 'no-store' });
  }

  // 6. Read-only Reservation Locations & Stateless Synthetic Availability (zero DO writes)
  if (method === 'GET' && path === '/api/reservations/locations') {
    const policies = buildDefaultSandboxReservationPolicies('hello@artofmatcha.example');
    return json(
      {
        mode: 'custom_do',
        demoMode: true,
        locations: policies.map((p) => ({
          locationId: p.locationId,
          displayName: p.displayName,
          operational: true,
          isPlaceholderConfig: true,
          mode: p.mode,
          address: p.address,
          timezone: p.timezone,
          minPartySize: p.minPartySize,
          maxPartySize: p.maxPartySize,
          maxAdvanceDays: p.maxAdvanceDays,
          cancellationCutoffMinutes: p.cancellationCutoffMinutes,
          lateArrivalGraceMinutes: p.lateArrivalGraceMinutes,
        })),
      },
      200,
      { 'Cache-Control': 'public, max-age=60' },
    );
  }

  if (method === 'GET' && path === '/api/reservations/availability') {
    const locationId = ctx.url.searchParams.get('locationId')?.trim() ?? '';
    const date = ctx.url.searchParams.get('date')?.trim() ?? '';
    const partySize = Number(ctx.url.searchParams.get('partySize') ?? '2');
    if (!locationId) throw new ApiError(400, 'invalid_request', 'Query parameter "locationId" is required.');
    if (!date) throw new ApiError(400, 'invalid_request', 'Query parameter "date" (YYYY-MM-DD) is required.');
    const availability = buildDemoReservationAvailability({ locationId, date, partySize });
    return json({ ...availability, demoMode: true }, 200, { 'Cache-Control': 'no-store' });
  }

  // 7. Stateless Matcha Club Demo Preview (validates inputs, NEVER writes to Square/KV or emails anyone)
  if (method === 'POST' && path === '/api/club/subscribe') {
    const rlHeaders = enforceRateLimit(ctx.request, DEMO_CLUB_RL);
    const body = await readJson<{ email?: unknown; consent?: unknown; website?: unknown }>(ctx.request, 8 * 1024);
    if (!body || typeof body !== 'object') {
      throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
    }
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      throw new ApiError(400, 'invalid_submission', 'Invalid form submission.');
    }
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!DEMO_EMAIL_RE.test(email)) {
      throw new ApiError(422, 'invalid_email', 'Please enter a valid email address.');
    }
    if (body.consent !== true) {
      throw new ApiError(422, 'consent_required', 'Please confirm you would like to receive promotional emails.');
    }
    return json(
      {
        ok: true,
        status: 'subscribed',
        demoMode: true,
        welcomeEmailStatus: 'demo_skipped',
        message: 'Portfolio demo — your sample Matcha Club signup was previewed locally. No real email was sent and no subscriber data was stored.',
      },
      200,
      { ...rlHeaders, 'Cache-Control': 'no-store' },
    );
  }

  // 8. Protected Staff APIs — NEVER expose real staff APIs, auth tokens, or customer records in public demo
  if (path === '/api/staff/me') {
    throw new ApiError(
      401,
      'demo_mode_protected',
      'Real staff authentication is disabled in the public portfolio demo. Use the interactive synthetic Staff Showcase instead.',
      { devPreviewAvailable: false, demoShowcaseAvailable: true },
    );
  }
  if (path.startsWith('/api/staff/')) {
    throw new ApiError(
      403,
      'demo_mode_protected',
      'Live staff APIs are protected and disabled in Public Demo Mode.',
    );
  }

  // 9. Hard-block ALL real commerce, payment, webhook, and persistent reservation write routes
  if (
    path === '/api/orders' ||
    path.startsWith('/api/orders/') ||
    path === '/api/checkout' ||
    path.startsWith('/api/checkout/') ||
    path === '/api/webhooks/square' ||
    path === '/api/reservations' ||
    path.startsWith('/api/reservations/') ||
    path === '/api/club/unsubscribe'
  ) {
    throw new ApiError(
      403,
      'demo_mode_read_only',
      'Public portfolio demo mode is isolated: no real orders, payments, emails, or persistent reservations are processed on the server.',
    );
  }

  throw new ApiError(404, 'not_found', 'Not found.');
}

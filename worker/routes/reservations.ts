/**
 * Table Reservations HTTP Route Handlers (Phase 6).
 *
 * Public customer routes:
 *   GET    /api/reservations/locations
 *   GET    /api/reservations/availability?locationId=&date=&partySize=
 *   POST   /api/reservations
 *   GET    /api/reservations/:reference           (requires reservation access token)
 *   PATCH  /api/reservations/:reference           (requires reservation access token)
 *   POST   /api/reservations/:reference/cancel    (requires reservation access token)
 *
 * Authenticated café staff / owner routes (Bearer STAFF_API_TOKEN):
 *   GET    /api/staff/reservations?locationId=&date=&from=&to=&status=
 *   PATCH  /api/staff/reservations/:reference/status
 *   POST   /api/staff/reservations/:locationId/blocked-dates
 *   DELETE /api/staff/reservations/:locationId/blocked-dates/:date
 *   PATCH  /api/staff/reservations/:locationId/settings
 *
 * Dev-only inspection route (404 in production):
 *   GET    /api/dev/reservations/:reference/outbox
 */

import { readJson } from '../http/body';
import { requireDevAccess } from '../http/devGuard';
import { ApiError } from '../http/errors';
import { enforceRateLimit, type RateLimitPolicy } from '../http/rateLimit';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { resolveIdempotencyKey } from '../orders/idempotency';
import { loadReservationOutbox } from '../reservations/emails';
import {
  cancelTableReservation,
  createTableReservation,
  getReservationAvailability,
  getTableReservation,
  listPublicReservationLocations,
  modifyTableReservation,
  staffBlockDate,
  staffGetAuditLog,
  staffListReservations,
  staffRecordExportAudit,
  staffUnblockDate,
  staffUpdateLocationSettings,
  staffUpdateReservationStatus,
} from '../reservations/service';
import type {
  CancelReservationRequest,
  CreateReservationRequest,
  ModifyReservationRequest,
  ReservationStatus,
  TableInventoryItem,
  WeeklyReservationHours,
} from '../reservations/types';
import {
  authenticateStaffRequest,
  clearDevStaffCookie,
  createDevStaffCookie,
  SIMULATED_STAFF_ROSTER,
  VALID_STAFF_ROLES,
  type StaffRole,
} from '../staff/auth';

export const RESERVATIONS_CREATE_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'reservations_create',
  maxRequests: 10,
  windowMs: 10 * 60_000,
};

export const RESERVATIONS_READ_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'reservations_read',
  maxRequests: 60,
  windowMs: 60_000,
};

function resolveNow(ctx: RequestContext): Date {
  const debugNow = ctx.request.headers.get('X-Debug-Now') ?? ctx.url.searchParams.get('now');
  if (debugNow && ctx.config.appEnv === 'development') {
    const parsed = Date.parse(debugNow);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }
  return new Date();
}

function resolveOrigin(ctx: RequestContext): string {
  const reqOrigin = ctx.request.headers.get('Origin');
  if (
    reqOrigin &&
    (reqOrigin === ctx.url.origin || ctx.config.allowedOrigins.includes(reqOrigin))
  ) {
    return reqOrigin;
  }
  return ctx.url.origin;
}

function extractReservationToken(request: Request, url: URL): string | undefined {
  const header = request.headers.get('X-Reservation-Token')?.trim();
  if (header) return header;
  const auth = request.headers.get('Authorization')?.trim();
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const query = url.searchParams.get('token')?.trim();
  if (query) return query;
  return undefined;
}

export async function reservationLocations(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, RESERVATIONS_READ_RATE_LIMIT);
  const locations = listPublicReservationLocations(ctx.config);
  return json(
    {
      ok: true,
      mode: ctx.config.reservations.mode,
      locations,
    },
    200,
    { ...rlHeaders, 'Cache-Control': 'no-store' },
  );
}

export async function reservationAvailability(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, RESERVATIONS_READ_RATE_LIMIT);
  const locationId = ctx.url.searchParams.get('locationId')?.trim() ?? '';
  const date = ctx.url.searchParams.get('date')?.trim() ?? '';
  const partySize = Number(ctx.url.searchParams.get('partySize') ?? '2');

  if (!locationId) {
    throw new ApiError(400, 'invalid_request', 'Query parameter "locationId" is required.');
  }
  if (!date) {
    throw new ApiError(400, 'invalid_request', 'Query parameter "date" (YYYY-MM-DD) is required.');
  }

  const availability = await getReservationAvailability({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    locationId,
    date,
    partySize,
    now: resolveNow(ctx),
  });

  return json(availability, 200, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

export async function createReservation(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, RESERVATIONS_CREATE_RATE_LIMIT);
  const body = await readJson<CreateReservationRequest>(ctx.request, 16 * 1024);
  if (!body || typeof body !== 'object') {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }

  const idempotencyKey = resolveIdempotencyKey(
    ctx.request.headers.get('Idempotency-Key'),
    body.idempotencyKey,
  );

  const result = await createTableReservation({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    request: body,
    idempotencyKey,
    origin: resolveOrigin(ctx),
    now: resolveNow(ctx),
    log: ctx.log,
  });

  return json(result, result.replayed ? 200 : 201, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

export async function getReservation(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, RESERVATIONS_READ_RATE_LIMIT);
  const reference = ctx.params?.reference ?? '';
  const accessToken = extractReservationToken(ctx.request, ctx.url);

  const result = await getTableReservation({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    reference,
    accessToken,
    now: resolveNow(ctx),
  });

  return json(result, 200, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

export async function modifyReservation(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, RESERVATIONS_CREATE_RATE_LIMIT);
  const reference = ctx.params?.reference ?? '';
  const accessToken = extractReservationToken(ctx.request, ctx.url);
  const body = await readJson<ModifyReservationRequest>(ctx.request, 8 * 1024);

  const result = await modifyTableReservation({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    reference,
    accessToken,
    patch: body,
    origin: resolveOrigin(ctx),
    now: resolveNow(ctx),
    log: ctx.log,
  });

  return json(result, 200, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

export async function cancelReservation(ctx: RequestContext): Promise<Response> {
  const rlHeaders = enforceRateLimit(ctx.request, RESERVATIONS_CREATE_RATE_LIMIT);
  const reference = ctx.params?.reference ?? '';
  const accessToken = extractReservationToken(ctx.request, ctx.url);
  let body: CancelReservationRequest = {};
  if ((ctx.request.headers.get('Content-Type') ?? '').toLowerCase().includes('application/json')) {
    body = await readJson<CancelReservationRequest>(ctx.request, 4 * 1024);
  }

  const result = await cancelTableReservation({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    reference,
    accessToken,
    staff: false,
    request: body,
    now: resolveNow(ctx),
    log: ctx.log,
  });

  return json(result, 200, {
    ...rlHeaders,
    'Cache-Control': 'no-store',
  });
}

// --- Staff / Owner Routes (Cloudflare Access JWT + Least-Privilege RBAC) ---

export async function staffMeRoute(ctx: RequestContext): Promise<Response> {
  try {
    const actor = await authenticateStaffRequest(ctx, 'viewReservations', resolveNow(ctx).getTime());
    return json(
      {
        ok: true,
        actor,
        environment: ctx.config.appEnv,
        accessConfigured: ctx.config.staffAuth.accessConfigured,
        devPreviewAvailable: ctx.config.appEnv === 'development',
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  } catch (e) {
    if (e instanceof ApiError && ctx.config.appEnv === 'development') {
      throw new ApiError(e.status, e.code, e.message, {
        ...(e.details ?? {}),
        devPreviewAvailable: true,
      });
    }
    throw e;
  }
}

/**
 * POST /api/staff/dev-login (DEVELOPMENT ONLY — hard 404 in production).
 * Sets an HttpOnly HMAC-signed preview cookie so developers can test Owner & Host UI views
 * locally without ever putting STAFF_API_TOKEN or secrets in browser JS.
 */
export async function staffDevLoginRoute(ctx: RequestContext): Promise<Response> {
  if (ctx.config.appEnv !== 'development') {
    throw new ApiError(404, 'not_found', 'Route not found.');
  }
  const body = await readJson<{ role?: StaffRole; email?: string }>(ctx.request, 2048);
  const requestedRole: StaffRole =
    body?.role && VALID_STAFF_ROLES.includes(body.role) ? body.role : 'owner';
  const preset =
    SIMULATED_STAFF_ROSTER.find((m) => m.role === requestedRole) ?? SIMULATED_STAFF_ROSTER[0];
  const email =
    typeof body?.email === 'string' && body.email.includes('@')
      ? body.email.trim().toLowerCase()
      : preset.email;
  const cookie = await createDevStaffCookie(ctx.config, {
    name: preset.name,
    email,
    role: requestedRole,
    nowMs: resolveNow(ctx).getTime(),
  });
  return json(
    { ok: true, name: preset.name, email, role: requestedRole, authMethod: 'dev_preview_cookie' },
    200,
    {
      'Set-Cookie': cookie,
      'Cache-Control': 'no-store',
    },
  );
}

/** POST /api/staff/dev-logout (DEVELOPMENT ONLY — hard 404 in production). */
export async function staffDevLogoutRoute(ctx: RequestContext): Promise<Response> {
  if (ctx.config.appEnv !== 'development') {
    throw new ApiError(404, 'not_found', 'Route not found.');
  }
  return json(
    { ok: true },
    200,
    {
      'Set-Cookie': clearDevStaffCookie(),
      'Cache-Control': 'no-store',
    },
  );
}

export async function staffListReservationsRoute(ctx: RequestContext): Promise<Response> {
  await authenticateStaffRequest(ctx, 'viewReservations', resolveNow(ctx).getTime());
  const locationId = ctx.url.searchParams.get('locationId')?.trim() ?? 'blush';
  const result = await staffListReservations({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    locationId,
    date: ctx.url.searchParams.get('date')?.trim() || undefined,
    from: ctx.url.searchParams.get('from')?.trim() || undefined,
    to: ctx.url.searchParams.get('to')?.trim() || undefined,
    status: ctx.url.searchParams.get('status')?.trim() || undefined,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffUpdateStatusRoute(ctx: RequestContext): Promise<Response> {
  const now = resolveNow(ctx);
  const actor = await authenticateStaffRequest(ctx, 'updateReservationStatus', now.getTime());
  const reference = ctx.params?.reference ?? '';
  const body = await readJson<{ status: ReservationStatus; reason?: string }>(ctx.request, 4 * 1024);
  if (!body?.status) {
    throw new ApiError(400, 'invalid_request', 'Field "status" is required.');
  }
  const result = await staffUpdateReservationStatus({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    kv: ctx.env.CHECKOUT_STORE,
    fetch: ctx.fetch,
    reference,
    status: body.status,
    reason: body.reason,
    actor: { email: actor.email, role: actor.role },
    now,
    log: ctx.log,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffBlockDateRoute(ctx: RequestContext): Promise<Response> {
  const now = resolveNow(ctx);
  const actor = await authenticateStaffRequest(ctx, 'manageBlockedDates', now.getTime());
  const locationId = ctx.params?.locationId ?? '';
  const body = await readJson<{ date: string; reason?: string }>(ctx.request, 4 * 1024);
  if (!body?.date) {
    throw new ApiError(400, 'invalid_request', 'Field "date" (YYYY-MM-DD) is required.');
  }
  const result = await staffBlockDate({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    locationId,
    date: body.date,
    reason: body.reason,
    actor: { email: actor.email, role: actor.role },
    now,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffUnblockDateRoute(ctx: RequestContext): Promise<Response> {
  const now = resolveNow(ctx);
  const actor = await authenticateStaffRequest(ctx, 'manageBlockedDates', now.getTime());
  const locationId = ctx.params?.locationId ?? '';
  const date = ctx.params?.date ?? '';
  const result = await staffUnblockDate({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    locationId,
    date,
    actor: { email: actor.email, role: actor.role },
    now,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffUpdateSettingsRoute(ctx: RequestContext): Promise<Response> {
  const now = resolveNow(ctx);
  const actor = await authenticateStaffRequest(ctx, 'manageSettings', now.getTime());
  const locationId = ctx.params?.locationId ?? '';
  const body = await readJson<{
    tables?: TableInventoryItem[];
    weeklyHours?: WeeklyReservationHours;
    lastSeatingMinutesBeforeClose?: number;
  }>(ctx.request, 16 * 1024);
  const result = await staffUpdateLocationSettings({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    locationId,
    tables: body.tables,
    weeklyHours: body.weeklyHours,
    lastSeatingMinutesBeforeClose: body.lastSeatingMinutesBeforeClose,
    actor: { email: actor.email, role: actor.role },
    now,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function staffAuditLogRoute(ctx: RequestContext): Promise<Response> {
  await authenticateStaffRequest(ctx, 'viewAuditLog', resolveNow(ctx).getTime());
  const locationId = ctx.url.searchParams.get('locationId')?.trim() ?? 'blush';
  const limit = Number(ctx.url.searchParams.get('limit') ?? '50');
  const result = await staffGetAuditLog({
    config: ctx.config,
    ledger: ctx.env.RESERVATION_LEDGER,
    locationId,
    limit: Number.isFinite(limit) ? limit : 50,
  });
  return json(result, 200, { 'Cache-Control': 'no-store' });
}

export async function devReservationOutboxRoute(ctx: RequestContext): Promise<Response> {
  requireDevAccess(ctx);
  const reference = (ctx.params?.reference ?? '').trim().toUpperCase();
  const outbox = await loadReservationOutbox(ctx.env.CHECKOUT_STORE, reference);
  return json({ ok: true, reference, outbox }, 200, { 'Cache-Control': 'no-store' });
}

function csvSafeCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * GET /api/staff/reservations/export?locationId=blush&format=json|csv
 * Owner-only authenticated backup/export endpoint for the SQLite Durable Object reservation ledger.
 */
export async function staffExportReservationsRoute(ctx: RequestContext): Promise<Response> {
  const now = resolveNow(ctx);
  const actor = await authenticateStaffRequest(ctx, 'exportData', now.getTime());
  const locationId = ctx.url.searchParams.get('locationId')?.trim() ?? 'blush';
  const format = (ctx.url.searchParams.get('format') ?? 'json').toLowerCase();
  const auditFormat = (ctx.url.searchParams.get('auditFormat') ?? format).toLowerCase();
  const dateParam = ctx.url.searchParams.get('date')?.trim() || undefined;
  const fromParam = ctx.url.searchParams.get('from')?.trim() || undefined;
  const toParam = ctx.url.searchParams.get('to')?.trim() || undefined;
  const rawStatus = ctx.url.searchParams.get('status')?.trim() || undefined;
  const statusParam = rawStatus && rawStatus !== 'all' ? rawStatus : undefined;
  const sortParam = (ctx.url.searchParams.get('sort') ?? 'asc').toLowerCase() === 'desc' ? 'desc' : 'asc';

  const filterOpts = {
    ...(dateParam ? { date: dateParam } : {}),
    ...(fromParam ? { from: fromParam } : {}),
    ...(toParam ? { to: toParam } : {}),
    ...(statusParam ? { status: statusParam } : {}),
  };

  let reservations: Awaited<ReturnType<typeof staffListReservations>>['reservations'] = [];
  let singleData: Awaited<ReturnType<typeof staffListReservations>> | null = null;

  if (locationId === 'all') {
    const locs = listPublicReservationLocations(ctx.config)
      .filter((l) => l.operational)
      .map((l) => l.locationId);
    const targetIds = locs.length > 0 ? locs : ['blush', 'greenhouse'];
    const boards = await Promise.all(
      targetIds.map((loc) =>
        staffListReservations({
          config: ctx.config,
          ledger: ctx.env.RESERVATION_LEDGER,
          locationId: loc,
          ...filterOpts,
        }),
      ),
    );
    reservations = boards.flatMap((b) => b.reservations);
    await Promise.all(
      boards.map((b) =>
        staffRecordExportAudit({
          config: ctx.config,
          ledger: ctx.env.RESERVATION_LEDGER,
          locationId: b.locationId,
          format: auditFormat,
          count: b.reservations.length,
          actor: { email: actor.email, role: actor.role },
          now,
        }),
      ),
    );
  } else {
    singleData = await staffListReservations({
      config: ctx.config,
      ledger: ctx.env.RESERVATION_LEDGER,
      locationId,
      ...filterOpts,
    });
    reservations = singleData.reservations.slice();
    await staffRecordExportAudit({
      config: ctx.config,
      ledger: ctx.env.RESERVATION_LEDGER,
      locationId,
      format: auditFormat,
      count: reservations.length,
      actor: { email: actor.email, role: actor.role },
      now,
    });
  }

  reservations.sort((a, b) =>
    sortParam === 'desc'
      ? b.startsAt.localeCompare(a.startsAt)
      : a.startsAt.localeCompare(b.startsAt),
  );

  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    const header = [
      'reference',
      'locationId',
      'locationName',
      'date',
      'localTime',
      'startsAt',
      'partySize',
      'tableLabel',
      'status',
      'guestName',
      'guestEmail',
      'guestPhone',
      'specialRequests',
      'createdAt',
      'cancelledAt',
    ].join(',');
    const rows = reservations.map((r) =>
      [
        r.reference,
        r.locationId,
        r.locationName,
        r.date,
        r.localTime,
        r.startsAt,
        r.partySize,
        r.tableLabel,
        r.status,
        r.guestName,
        r.guestEmail,
        r.guestPhone,
        r.specialRequests ?? '',
        r.createdAt,
        r.cancelledAt ?? '',
      ]
        .map(csvSafeCell)
        .join(','),
    );
    return new Response([header, ...rows].join('\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="reservations-${locationId}-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  return json(
    {
      exportedAt: new Date().toISOString(),
      locationId: singleData?.locationId ?? 'all',
      reservationCount: reservations.length,
      reservations,
      ...(singleData
        ? {
            blockedDates: singleData.blockedDates,
            tables: singleData.tables,
            weeklyHours: singleData.weeklyHours,
            businessHours: singleData.businessHours,
            lastSeatingMinutesBeforeClose: singleData.lastSeatingMinutesBeforeClose,
          }
        : {}),
    },
    200,
    {
      'Content-Disposition': `attachment; filename="reservations-${locationId}-${stamp}.json"`,
      'Cache-Control': 'no-store',
    },
  );
}

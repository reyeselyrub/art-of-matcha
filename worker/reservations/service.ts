/**
 * Table Reservations Application Service (Phase 6).
 *
 * Orchestrates:
 *   - Location policy resolution & production placeholder guard
 *   - Routing per-location requests directly to `env.RESERVATION_LEDGER` (SQLite Durable Object)
 *   - Input validation, honeypot protection, deterministic reference codes (`RES-<LOC>-<YYMMDD>-<HEX>`)
 *   - Cryptographic customer manage tokens (SHA-256 hashed in SQLite; never stored plaintext)
 *   - Transactional email notifications (confirmation, modification, cancellation)
 */

import { EMAIL_RE, PHONE_RE } from '../../src/domain/validation';
import { sha256Hex } from '../checkout/store';
import type { AppConfig, DurableObjectNamespaceBinding, KVNamespaceBinding } from '../env';
import { ApiError } from '../http/errors';
import type { Logger } from '../lib/log';
import { resolveCafeLocation } from '../locations/config';
import { sendReservationEmail } from './emails';
import {
  DATE_RE,
  isValidCalendarDate,
  loadReservationPolicies,
  ReservationPolicyError,
  resolveReservationPolicy,
  toPublicLocationSummary,
} from './policy';
import type {
  BlockedDateEntry,
  CancelReservationRequest,
  CreateReservationRequest,
  CreateReservationResponse,
  GetReservationResponse,
  ModifyReservationRequest,
  PublicReservationLocationSummary,
  ReservationAuditEntry,
  ReservationAvailabilityResponse,
  ReservationRecord,
  ReservationStatus,
  TableInventoryItem,
  WeeklyReservationHours,
} from './types';

const stripControl = (s: string) => s.replace(/[\u0000-\u001F\u007F]/g, '').trim();

const REFERENCE_RE = /^RES-([A-Z0-9]+)-(\d{6})-([A-F0-9]{6,12})$/;

function locationSlugForRef(locationId: string): string {
  return locationId.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

/** Resolves which location Durable Object owns `reference` (encoded cleanly in the reference prefix). */
export function resolveLocationIdFromReference(
  config: AppConfig,
  reference: string,
): string {
  const match = REFERENCE_RE.exec(reference.trim().toUpperCase());
  if (!match) {
    throw new ApiError(404, 'reservation_not_found', 'Reservation reference not found.');
  }
  const slug = match[1];
  const policies = loadReservationPolicies(config);
  const found = policies.find((p) => locationSlugForRef(p.locationId) === slug);
  if (!found) {
    throw new ApiError(404, 'reservation_not_found', 'Reservation location not found.');
  }
  return found.locationId;
}

function getLedgerStub(
  ledger: DurableObjectNamespaceBinding | undefined,
  locationId: string,
) {
  if (!ledger) {
    throw new ApiError(
      503,
      'reservations_storage_unavailable',
      'Transactional reservation storage (Durable Object SQLite) is not bound.',
    );
  }
  return ledger.get(ledger.idFromName(`loc:${locationId}`));
}

async function callLedger<T>(
  ledger: DurableObjectNamespaceBinding | undefined,
  locationId: string,
  path: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; data: T }> {
  const stub = getLedgerStub(ledger, locationId);
  let res: Response;
  try {
    res = await stub.fetch(`https://reservation-ledger.internal${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new ApiError(
      503,
      'reservations_unavailable',
      'Reservation service is temporarily unavailable. Please try again shortly.',
    );
  }
  const data = (await res.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  if (!res.ok) {
    const code = data?.error?.code ?? 'reservation_error';
    const message = data?.error?.message ?? 'Could not process reservation request.';
    throw new ApiError(res.status, code, message);
  }
  return { status: res.status, data: data as unknown as T };
}

function wrapPolicyCall<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ReservationPolicyError) {
      throw new ApiError(e.status, e.code, e.message);
    }
    throw e;
  }
}

export function listPublicReservationLocations(config: AppConfig): PublicReservationLocationSummary[] {
  const policies = wrapPolicyCall(() => loadReservationPolicies(config));
  return policies.map((p) => toPublicLocationSummary(config, p));
}

export async function getReservationAvailability(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  date: string;
  partySize: number;
  now?: Date;
}): Promise<ReservationAvailabilityResponse> {
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  if (policy.mode === 'external_provider') {
    throw new ApiError(
      400,
      'external_provider_managed',
      `Reservations for ${policy.displayName} are booked directly through ${policy.externalProvider?.providerName ?? 'our reservation partner'}.`,
    );
  }

  const now = opts.now ?? new Date();
  const { data } = await callLedger<ReservationAvailabilityResponse>(
    opts.ledger,
    policy.locationId,
    '/availability',
    {
      policy,
      date: opts.date,
      partySize: opts.partySize,
      nowIso: now.toISOString(),
    },
  );
  return data;
}

export async function createTableReservation(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  request: CreateReservationRequest;
  idempotencyKey: string;
  origin: string;
  now?: Date;
  log?: Logger;
}): Promise<CreateReservationResponse> {
  const { config, ledger, kv, request, idempotencyKey, origin, log } = opts;
  const now = opts.now ?? new Date();

  if (!request || typeof request !== 'object') {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }

  // Bot protection honeypot
  if (typeof request.website === 'string' && request.website.trim().length > 0) {
    log?.warn('reservation_honeypot_triggered', { locationId: request.locationId ?? 'unknown' });
    throw new ApiError(400, 'invalid_submission', 'We could not process that submission.');
  }

  const locationId = typeof request.locationId === 'string' ? request.locationId.trim() : '';
  const policy = wrapPolicyCall(() => resolveReservationPolicy(config, locationId));
  if (policy.mode === 'external_provider') {
    throw new ApiError(
      400,
      'external_provider_managed',
      `Reservations for ${policy.displayName} are managed via ${policy.externalProvider?.providerName ?? 'our booking partner'}.`,
    );
  }

  const date = typeof request.date === 'string' ? request.date.trim() : '';
  if (!isValidCalendarDate(date)) {
    throw new ApiError(422, 'invalid_date', 'Please select a valid date (YYYY-MM-DD).');
  }
  const startsAt = typeof request.startsAt === 'string' ? request.startsAt.trim() : '';
  if (!startsAt || !Number.isFinite(Date.parse(startsAt))) {
    throw new ApiError(422, 'invalid_time', 'Please select a valid reservation time.');
  }
  const partySize = Number(request.partySize);
  if (!Number.isInteger(partySize) || partySize < policy.minPartySize || partySize > policy.maxPartySize) {
    throw new ApiError(
      422,
      'invalid_party_size',
      `Online reservations support parties of ${policy.minPartySize} to ${policy.maxPartySize} guests.`,
    );
  }

  const guestName = typeof request.guestName === 'string' ? stripControl(request.guestName) : '';
  if (guestName.length < 2 || guestName.length > 80) {
    throw new ApiError(422, 'invalid_guest_name', 'Please enter your name (2–80 characters).');
  }
  const guestEmail =
    typeof request.guestEmail === 'string' ? stripControl(request.guestEmail).toLowerCase() : '';
  if (!guestEmail || guestEmail.length > 120 || !EMAIL_RE.test(guestEmail)) {
    throw new ApiError(422, 'invalid_guest_email', 'Please enter a valid email address.');
  }
  const guestPhone = typeof request.guestPhone === 'string' ? stripControl(request.guestPhone) : '';
  if (!guestPhone || guestPhone.length > 32 || !PHONE_RE.test(guestPhone)) {
    throw new ApiError(422, 'invalid_guest_phone', 'Please enter a valid phone number.');
  }
  const specialRequests =
    typeof request.specialRequests === 'string' ? stripControl(request.specialRequests) : '';
  if (specialRequests.length > 240) {
    throw new ApiError(422, 'invalid_special_requests', 'Special requests must be at most 240 characters.');
  }

  // Deterministic fingerprint for idempotency conflict detection
  const payloadFingerprint = await sha256Hex(
    JSON.stringify({
      locationId: policy.locationId,
      date,
      startsAt: new Date(Date.parse(startsAt)).toISOString(),
      partySize,
      guestName,
      guestEmail,
      guestPhone,
      specialRequests,
    }),
  );

  // Generate unique reservation reference & 256-bit customer manage token
  const dateCompact = date.replace(/-/g, '').slice(2); // YYMMDD
  const randBytes = new Uint8Array(32);
  crypto.getRandomValues(randBytes);
  const accessToken = [...randBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const accessTokenHash = await sha256Hex(`aom-res-tok-v1:${accessToken}`);
  const refSuffix = (await sha256Hex(`ref:${idempotencyKey}:${accessToken}`)).slice(0, 8).toUpperCase();
  const reference = `RES-${locationSlugForRef(policy.locationId)}-${dateCompact}-${refSuffix}`;

  const { data } = await callLedger<{
    ok: true;
    replayed: boolean;
    reservation: ReservationRecord;
  }>(ledger, policy.locationId, '/book', {
    policy,
    nowIso: now.toISOString(),
    idempotencyKey,
    payloadFingerprint,
    reference,
    accessTokenHash,
    date,
    startsAt,
    partySize,
    guestName,
    guestEmail,
    guestPhone,
    ...(specialRequests ? { specialRequests } : {}),
  });

  const base = origin.replace(/\/$/, '');
  const manageUrl = data.replayed
    ? undefined
    : `${base}/reservation/${encodeURIComponent(data.reservation.reference)}?token=${encodeURIComponent(accessToken)}`;

  let emailStatus: 'sent' | 'skipped' | 'failed' = 'skipped';
  if (!data.replayed) {
    const locMeta = resolveCafeLocation(config, policy.locationId);
    const sent = await sendReservationEmail({
      config,
      kv,
      fetch: opts.fetch,
      kind: 'reservation_confirmed',
      reservation: data.reservation,
      address: locMeta.address ?? policy.address,
      directionsUrl: locMeta.directionsUrl,
      contactEmail: locMeta.contactEmail || policy.contactEmail,
      manageUrl,
      log,
    });
    emailStatus = sent.status;
  }

  log?.info(data.replayed ? 'reservation_replayed' : 'reservation_confirmed', {
    reference: data.reservation.reference,
    locationId: policy.locationId,
    date: data.reservation.date,
    partySize: data.reservation.partySize,
    tableId: data.reservation.tableId,
    emailStatus,
  });

  return {
    ok: true,
    replayed: data.replayed,
    reservation: data.reservation,
    ...(data.replayed ? {} : { accessToken, manageUrl }),
    emailStatus,
    emailProvider: config.email.mode,
  };
}

export async function getTableReservation(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  reference: string;
  accessToken: string | undefined;
  now?: Date;
}): Promise<GetReservationResponse> {
  const ref = opts.reference.trim().toUpperCase();
  const locationId = resolveLocationIdFromReference(opts.config, ref);
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, locationId));

  if (!opts.accessToken || !opts.accessToken.trim()) {
    throw new ApiError(401, 'unauthorized', 'Reservation access token is required.');
  }
  const accessTokenHash = await sha256Hex(`aom-res-tok-v1:${opts.accessToken.trim()}`);
  const { data } = await callLedger<{ ok: true; reservation: ReservationRecord }>(
    opts.ledger,
    locationId,
    '/get',
    { reference: ref, accessTokenHash, staff: false },
  );

  const now = opts.now ?? new Date();
  const cutoffMs = Date.parse(data.reservation.startsAt) - policy.cancellationCutoffMinutes * 60_000;
  const canModifyOrCancel = data.reservation.status === 'confirmed' && now.getTime() <= cutoffMs;

  return {
    ok: true,
    reservation: data.reservation,
    canModifyOrCancel,
    cancellationCutoffMinutes: policy.cancellationCutoffMinutes,
  };
}

export async function modifyTableReservation(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  reference: string;
  accessToken: string | undefined;
  patch: ModifyReservationRequest;
  origin: string;
  now?: Date;
  log?: Logger;
}): Promise<{ ok: true; reservation: ReservationRecord; emailStatus: 'sent' | 'skipped' | 'failed' }> {
  const ref = opts.reference.trim().toUpperCase();
  const locationId = resolveLocationIdFromReference(opts.config, ref);
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, locationId));

  if (!opts.accessToken || !opts.accessToken.trim()) {
    throw new ApiError(401, 'unauthorized', 'Reservation access token is required.');
  }
  const accessTokenHash = await sha256Hex(`aom-res-tok-v1:${opts.accessToken.trim()}`);
  const patch = opts.patch ?? {};

  if (patch.date !== undefined && !isValidCalendarDate(String(patch.date))) {
    throw new ApiError(422, 'invalid_date', 'Please select a valid date (YYYY-MM-DD).');
  }
  const specialRequests =
    patch.specialRequests !== undefined ? stripControl(String(patch.specialRequests)) : undefined;
  if (specialRequests && specialRequests.length > 240) {
    throw new ApiError(422, 'invalid_special_requests', 'Special requests must be at most 240 characters.');
  }

  const now = opts.now ?? new Date();
  const { data } = await callLedger<{ ok: true; reservation: ReservationRecord }>(
    opts.ledger,
    locationId,
    '/modify',
    {
      policy,
      reference: ref,
      accessTokenHash,
      staff: false,
      nowIso: now.toISOString(),
      ...(patch.date !== undefined ? { date: patch.date } : {}),
      ...(patch.startsAt !== undefined ? { startsAt: patch.startsAt } : {}),
      ...(patch.partySize !== undefined ? { partySize: Number(patch.partySize) } : {}),
      ...(specialRequests !== undefined ? { specialRequests } : {}),
    },
  );

  const manageUrl = `${opts.origin.replace(/\/$/, '')}/reservation/${encodeURIComponent(ref)}?token=${encodeURIComponent(opts.accessToken.trim())}`;
  const sent = await sendReservationEmail({
    config: opts.config,
    kv: opts.kv,
    fetch: opts.fetch,
    kind: 'reservation_updated',
    reservation: data.reservation,
    address: policy.address,
    contactEmail: policy.contactEmail,
    manageUrl,
    eventSuffix: String(Date.parse(data.reservation.updatedAt)),
    log: opts.log,
  });

  opts.log?.info('reservation_modified', {
    reference: ref,
    locationId,
    date: data.reservation.date,
    partySize: data.reservation.partySize,
    tableId: data.reservation.tableId,
  });

  return { ok: true, reservation: data.reservation, emailStatus: sent.status };
}

export async function cancelTableReservation(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  reference: string;
  accessToken?: string;
  staff?: boolean;
  request?: CancelReservationRequest;
  now?: Date;
  log?: Logger;
}): Promise<{
  ok: true;
  alreadyCancelled: boolean;
  reservation: ReservationRecord;
  emailStatus: 'sent' | 'skipped' | 'failed';
}> {
  const ref = opts.reference.trim().toUpperCase();
  const locationId = resolveLocationIdFromReference(opts.config, ref);
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, locationId));

  let accessTokenHash: string | undefined;
  if (!opts.staff) {
    if (!opts.accessToken || !opts.accessToken.trim()) {
      throw new ApiError(401, 'unauthorized', 'Reservation access token is required.');
    }
    accessTokenHash = await sha256Hex(`aom-res-tok-v1:${opts.accessToken.trim()}`);
  }

  const reason =
    typeof opts.request?.reason === 'string'
      ? stripControl(opts.request.reason).slice(0, 200)
      : undefined;

  const now = opts.now ?? new Date();
  const { data } = await callLedger<{
    ok: true;
    alreadyCancelled: boolean;
    reservation: ReservationRecord;
  }>(opts.ledger, locationId, '/cancel', {
    policy,
    reference: ref,
    accessTokenHash,
    staff: Boolean(opts.staff),
    reason,
    nowIso: now.toISOString(),
  });

  let emailStatus: 'sent' | 'skipped' | 'failed' = 'skipped';
  if (!data.alreadyCancelled) {
    const sent = await sendReservationEmail({
      config: opts.config,
      kv: opts.kv,
      fetch: opts.fetch,
      kind: 'reservation_cancelled',
      reservation: data.reservation,
      address: policy.address,
      contactEmail: policy.contactEmail,
      log: opts.log,
    });
    emailStatus = sent.status;
  }

  opts.log?.info('reservation_cancelled', {
    reference: ref,
    locationId,
    byStaff: Boolean(opts.staff),
    alreadyCancelled: data.alreadyCancelled,
  });

  return {
    ok: true,
    alreadyCancelled: data.alreadyCancelled,
    reservation: data.reservation,
    emailStatus,
  };
}

// --- Authenticated Staff / Owner Management Operations ---

export async function staffListReservations(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  date?: string;
  from?: string;
  to?: string;
  status?: string;
}): Promise<{
  ok: true;
  locationId: string;
  reservations: ReservationRecord[];
  blockedDates: BlockedDateEntry[];
  tables: TableInventoryItem[];
  weeklyHours: WeeklyReservationHours;
  businessHours?: WeeklyReservationHours;
  lastSeatingMinutesBeforeClose?: number;
}> {
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  const { data } = await callLedger<{
    ok: true;
    locationId: string;
    reservations: ReservationRecord[];
    blockedDates: BlockedDateEntry[];
    tables: TableInventoryItem[];
    weeklyHours: WeeklyReservationHours;
    businessHours?: WeeklyReservationHours;
    lastSeatingMinutesBeforeClose?: number;
  }>(opts.ledger, policy.locationId, '/staff/list', {
    policy,
    ...(opts.date ? { date: opts.date } : {}),
    ...(opts.from ? { from: opts.from } : {}),
    ...(opts.to ? { to: opts.to } : {}),
    ...(opts.status ? { status: opts.status } : {}),
  });
  return data;
}

export interface StaffAuditActor {
  email: string;
  role: 'owner' | 'manager' | 'shift_lead' | 'host' | 'barista';
}

export async function staffUpdateReservationStatus(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  reference: string;
  status: ReservationStatus;
  reason?: string;
  actor?: StaffAuditActor;
  now?: Date;
  log?: Logger;
}): Promise<{ ok: true; reservation: ReservationRecord; emailStatus: 'sent' | 'skipped' | 'failed' }> {
  const ref = opts.reference.trim().toUpperCase();
  const locationId = resolveLocationIdFromReference(opts.config, ref);
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, locationId));
  const now = opts.now ?? new Date();

  const { data } = await callLedger<{ ok: true; reservation: ReservationRecord }>(
    opts.ledger,
    locationId,
    '/staff/status',
    {
      reference: ref,
      status: opts.status,
      reason: opts.reason,
      ...(opts.actor ? { actorEmail: opts.actor.email, actorRole: opts.actor.role } : {}),
      nowIso: now.toISOString(),
    },
  );

  let emailStatus: 'sent' | 'skipped' | 'failed' = 'skipped';
  if (opts.status === 'cancelled') {
    const sent = await sendReservationEmail({
      config: opts.config,
      kv: opts.kv,
      fetch: opts.fetch,
      kind: 'reservation_cancelled',
      reservation: data.reservation,
      address: policy.address,
      contactEmail: policy.contactEmail,
      log: opts.log,
    });
    emailStatus = sent.status;
  }

  opts.log?.info('reservation_staff_status_updated', {
    reference: ref,
    locationId,
    status: opts.status,
    actorRole: opts.actor?.role,
  });

  return { ok: true, reservation: data.reservation, emailStatus };
}

export async function staffBlockDate(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  date: string;
  reason?: string;
  actor?: StaffAuditActor;
  now?: Date;
}): Promise<{ ok: true; blockedDates: BlockedDateEntry[] }> {
  if (!DATE_RE.test(opts.date) || !isValidCalendarDate(opts.date)) {
    throw new ApiError(422, 'invalid_date', 'Provide a valid YYYY-MM-DD date to block.');
  }
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  const { data } = await callLedger<{ ok: true; blockedDates: BlockedDateEntry[] }>(
    opts.ledger,
    policy.locationId,
    '/staff/block-date',
    {
      date: opts.date,
      reason: opts.reason ? stripControl(opts.reason).slice(0, 160) : undefined,
      ...(opts.actor ? { actorEmail: opts.actor.email, actorRole: opts.actor.role } : {}),
      nowIso: (opts.now ?? new Date()).toISOString(),
    },
  );
  return data;
}

export async function staffUnblockDate(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  date: string;
  actor?: StaffAuditActor;
  now?: Date;
}): Promise<{ ok: true; blockedDates: BlockedDateEntry[] }> {
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  const { data } = await callLedger<{ ok: true; blockedDates: BlockedDateEntry[] }>(
    opts.ledger,
    policy.locationId,
    '/staff/unblock-date',
    {
      date: opts.date,
      ...(opts.actor ? { actorEmail: opts.actor.email, actorRole: opts.actor.role } : {}),
      nowIso: (opts.now ?? new Date()).toISOString(),
    },
  );
  return data;
}

export async function staffUpdateLocationSettings(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  tables?: TableInventoryItem[];
  weeklyHours?: WeeklyReservationHours;
  lastSeatingMinutesBeforeClose?: number;
  actor?: StaffAuditActor;
  now?: Date;
}): Promise<{
  ok: true;
  tables: TableInventoryItem[];
  weeklyHours: WeeklyReservationHours;
  businessHours?: WeeklyReservationHours;
  lastSeatingMinutesBeforeClose?: number;
}> {
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  if (opts.tables) {
    for (const t of opts.tables) {
      if (!t.id || !t.label || !Number.isInteger(t.minSeats) || !Number.isInteger(t.maxSeats) || t.minSeats < 1 || t.maxSeats < t.minSeats) {
        throw new ApiError(422, 'invalid_table_inventory', 'Each table must have id, label, and valid minSeats <= maxSeats.');
      }
    }
  }
  if (opts.lastSeatingMinutesBeforeClose !== undefined) {
    if (
      !Number.isInteger(opts.lastSeatingMinutesBeforeClose) ||
      opts.lastSeatingMinutesBeforeClose < 0 ||
      opts.lastSeatingMinutesBeforeClose > 240
    ) {
      throw new ApiError(
        422,
        'invalid_cutoff',
        'Last-seating cutoff must be an integer between 0 and 240 minutes before reservation close.',
      );
    }
  }
  const { data } = await callLedger<{
    ok: true;
    tables: TableInventoryItem[];
    weeklyHours: WeeklyReservationHours;
    businessHours?: WeeklyReservationHours;
    lastSeatingMinutesBeforeClose?: number;
  }>(opts.ledger, policy.locationId, '/staff/settings', {
    policy,
    ...(opts.tables ? { tables: opts.tables } : {}),
    ...(opts.weeklyHours ? { weeklyHours: opts.weeklyHours } : {}),
    ...(opts.lastSeatingMinutesBeforeClose !== undefined
      ? { lastSeatingMinutesBeforeClose: opts.lastSeatingMinutesBeforeClose }
      : {}),
    ...(opts.actor ? { actorEmail: opts.actor.email, actorRole: opts.actor.role } : {}),
    nowIso: (opts.now ?? new Date()).toISOString(),
  });
  return data;
}

export async function staffGetAuditLog(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  limit?: number;
}): Promise<{ ok: true; locationId: string; entries: ReservationAuditEntry[] }> {
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  const { data } = await callLedger<{ ok: true; entries: ReservationAuditEntry[] }>(
    opts.ledger,
    policy.locationId,
    '/staff/audit',
    { limit: opts.limit ?? 50 },
  );
  return { ok: true, locationId: policy.locationId, entries: data.entries };
}

export async function staffRecordExportAudit(opts: {
  config: AppConfig;
  ledger?: DurableObjectNamespaceBinding;
  locationId: string;
  format: string;
  count: number;
  actor: StaffAuditActor;
  now?: Date;
}): Promise<void> {
  const policy = wrapPolicyCall(() => resolveReservationPolicy(opts.config, opts.locationId));
  await callLedger<{ ok: true }>(opts.ledger, policy.locationId, '/staff/audit-record', {
    actorEmail: opts.actor.email,
    actorRole: opts.actor.role,
    action: 'data_exported',
    targetReference: policy.locationId,
    summary: `Exported ${opts.count} reservations (${opts.format.toUpperCase()})`,
    nowIso: (opts.now ?? new Date()).toISOString(),
  });
}

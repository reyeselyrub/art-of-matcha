/**
 * Cloudflare SQLite Durable Object — Atomic Per-Location Reservation Ledger (Phase 6).
 *
 * Architecture:
 *   - One Durable Object instance per café location (`env.RESERVATION_LEDGER.idFromName(locationId)`).
 *   - Backed by embedded SQLite (`new_sqlite_classes: ["ReservationLedgerDO"]` in wrangler.jsonc).
 *   - Single-threaded per location + synchronous atomic transactions (`ctx.storage.transactionSync`)
 *     guarantee ZERO double bookings even under simultaneous concurrent requests for the last table.
 *   - Never relies on eventually-consistent Cloudflare KV for capacity locking.
 */

import type { DurableObjectStateBinding, Env } from '../env';
import {
  computeCandidateSlots,
  countAvailableTables,
  formatLocalClock,
  ReservationPolicyError,
  selectBestAvailableTable,
} from './policy';
import type {
  BlockedDateEntry,
  ReservationAuditEntry,
  ReservationLocationPolicy,
  ReservationRecord,
  ReservationSlot,
  ReservationStatus,
  TableInventoryItem,
  WeeklyReservationHours,
} from './types';

interface ReservationRow {
  reference: string;
  location_id: string;
  location_name: string;
  timezone: string;
  idempotency_key: string;
  payload_fingerprint: string;
  access_token_hash: string;
  date_str: string;
  starts_at_ms: number;
  ends_at_ms: number;
  blocked_until_ms: number;
  starts_at_iso: string;
  ends_at_iso: string;
  duration_minutes: number;
  turnover_buffer_minutes: number;
  party_size: number;
  table_id: string;
  table_label: string;
  status: ReservationStatus;
  guest_name: string;
  guest_email: string;
  guest_phone: string;
  special_requests: string | null;
  created_at: string;
  updated_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  is_placeholder_config: number;
}

function rowToRecord(row: ReservationRow): ReservationRecord {
  return {
    reference: row.reference,
    locationId: row.location_id,
    locationName: row.location_name,
    timezone: row.timezone,
    date: row.date_str,
    startsAt: row.starts_at_iso,
    endsAt: row.ends_at_iso,
    localTime: formatLocalClock(new Date(row.starts_at_ms), row.timezone),
    durationMinutes: Number(row.duration_minutes),
    turnoverBufferMinutes: Number(row.turnover_buffer_minutes),
    partySize: Number(row.party_size),
    tableId: row.table_id,
    tableLabel: row.table_label,
    status: row.status,
    guestName: row.guest_name,
    guestEmail: row.guest_email,
    guestPhone: row.guest_phone,
    ...(row.special_requests ? { specialRequests: row.special_requests } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.cancelled_at ? { cancelledAt: row.cancelled_at } : {}),
    ...(row.cancel_reason ? { cancelReason: row.cancel_reason } : {}),
    isPlaceholderConfig: Boolean(row.is_placeholder_config),
  };
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

class LedgerHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class ReservationLedgerDO {
  private initialized = false;

  constructor(
    private readonly ctx: DurableObjectStateBinding,
    _env?: Env,
  ) {
    void _env;
    void this.ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
    });
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS reservations (
        reference TEXT PRIMARY KEY,
        location_id TEXT NOT NULL,
        location_name TEXT NOT NULL,
        timezone TEXT NOT NULL,
        idempotency_key TEXT UNIQUE NOT NULL,
        payload_fingerprint TEXT NOT NULL,
        access_token_hash TEXT NOT NULL,
        date_str TEXT NOT NULL,
        starts_at_ms INTEGER NOT NULL,
        ends_at_ms INTEGER NOT NULL,
        blocked_until_ms INTEGER NOT NULL,
        starts_at_iso TEXT NOT NULL,
        ends_at_iso TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        turnover_buffer_minutes INTEGER NOT NULL,
        party_size INTEGER NOT NULL,
        table_id TEXT NOT NULL,
        table_label TEXT NOT NULL,
        status TEXT NOT NULL,
        guest_name TEXT NOT NULL,
        guest_email TEXT NOT NULL,
        guest_phone TEXT NOT NULL,
        special_requests TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        cancelled_at TEXT,
        cancel_reason TEXT,
        is_placeholder_config INTEGER NOT NULL DEFAULT 1
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS idx_res_date_status
      ON reservations (date_str, status)
    `);
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS idx_res_interval
      ON reservations (starts_at_ms, blocked_until_ms)
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS blocked_dates (
        date_str TEXT PRIMARY KEY,
        reason TEXT,
        created_at TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS location_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS reservation_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        occurred_at TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        target_reference TEXT,
        summary TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS idx_res_audit_time
      ON reservation_audit_log (occurred_at DESC)
    `);
    this.initialized = true;
  }

  private insertAuditRow(entry: {
    occurredAt: string;
    actorEmail: string;
    actorRole: string;
    action: ReservationAuditEntry['action'];
    targetReference?: string;
    summary: string;
  }): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO reservation_audit_log (occurred_at, actor_email, actor_role, action, target_reference, summary)
       VALUES (?, ?, ?, ?, ?, ?)`,
      entry.occurredAt,
      entry.actorEmail,
      entry.actorRole,
      entry.action,
      entry.targetReference ?? null,
      entry.summary,
    );
  }

  private loadAuditEntries(limit = 50): ReservationAuditEntry[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT id, occurred_at, actor_email, actor_role, action, target_reference, summary
         FROM reservation_audit_log
         ORDER BY id DESC
         LIMIT ?`,
        safeLimit,
      )
      .toArray() as {
      id: number;
      occurred_at: string;
      actor_email: string;
      actor_role: ReservationAuditEntry['actorRole'];
      action: ReservationAuditEntry['action'];
      target_reference: string | null;
      summary: string;
    }[];
    return rows.map((r) => ({
      id: Number(r.id),
      occurredAt: r.occurred_at,
      actorEmail: r.actor_email,
      actorRole: r.actor_role,
      action: r.action,
      ...(r.target_reference ? { targetReference: r.target_reference } : {}),
      summary: r.summary,
    }));
  }

  private loadBlockedDates(): Map<string, string | undefined> {
    const rows = this.ctx.storage.sql
      .exec('SELECT date_str, reason FROM blocked_dates')
      .toArray() as { date_str: string; reason: string | null }[];
    const map = new Map<string, string | undefined>();
    for (const r of rows) map.set(r.date_str, r.reason ?? undefined);
    return map;
  }

  private loadBlockedDateEntries(): BlockedDateEntry[] {
    const rows = this.ctx.storage.sql
      .exec('SELECT date_str, reason, created_at FROM blocked_dates ORDER BY date_str ASC')
      .toArray() as { date_str: string; reason: string | null; created_at: string }[];
    return rows.map((r) => ({
      date: r.date_str,
      ...(r.reason ? { reason: r.reason } : {}),
      createdAt: r.created_at,
    }));
  }

  private loadEffectiveTables(policy: ReservationLocationPolicy): TableInventoryItem[] {
    const rows = this.ctx.storage.sql
      .exec('SELECT value FROM location_settings WHERE key = ?', 'tables_json')
      .toArray() as { value: string }[];
    if (rows.length > 0) {
      try {
        const parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed)) return parsed as TableInventoryItem[];
      } catch {
        /* fallback to policy */
      }
    }
    return policy.tables;
  }

  private loadEffectiveHours(policy: ReservationLocationPolicy): WeeklyReservationHours {
    const rows = this.ctx.storage.sql
      .exec('SELECT value FROM location_settings WHERE key = ?', 'hours_json')
      .toArray() as { value: string }[];
    if (rows.length > 0) {
      try {
        const parsed = JSON.parse(rows[0].value);
        if (parsed && typeof parsed === 'object') return parsed as WeeklyReservationHours;
      } catch {
        /* fallback to policy */
      }
    }
    return policy.weeklyHours;
  }

  private loadEffectiveLastSeatingCutoff(policy: ReservationLocationPolicy): number {
    const rows = this.ctx.storage.sql
      .exec('SELECT value FROM location_settings WHERE key = ?', 'last_seating_cutoff_min')
      .toArray() as { value: string }[];
    if (rows.length > 0) {
      const parsed = Number(rows[0].value);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 240) {
        return parsed;
      }
    }
    return policy.lastSeatingMinutesBeforeClose;
  }

  private getOverlappingTableIds(
    reqStartMs: number,
    reqBlockedUntilMs: number,
    excludeReference?: string,
  ): Set<string> {
    const sql = excludeReference
      ? `SELECT table_id FROM reservations
         WHERE status IN ('confirmed', 'seated')
           AND starts_at_ms < ?
           AND blocked_until_ms > ?
           AND reference != ?`
      : `SELECT table_id FROM reservations
         WHERE status IN ('confirmed', 'seated')
           AND starts_at_ms < ?
           AND blocked_until_ms > ?`;
    const rows = (
      excludeReference
        ? this.ctx.storage.sql.exec(sql, reqBlockedUntilMs, reqStartMs, excludeReference)
        : this.ctx.storage.sql.exec(sql, reqBlockedUntilMs, reqStartMs)
    ).toArray() as { table_id: string }[];
    return new Set(rows.map((r) => r.table_id));
  }

  private loadReservationRow(reference: string): ReservationRow | null {
    const rows = this.ctx.storage.sql
      .exec('SELECT * FROM reservations WHERE reference = ?', reference)
      .toArray() as unknown as ReservationRow[];
    return rows[0] ?? null;
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    try {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

      if (url.pathname === '/availability' && request.method === 'POST') {
        const policy = body.policy as ReservationLocationPolicy;
        const dateStr = String(body.date ?? '');
        const partySize = Number(body.partySize ?? 2);
        const now = new Date(String(body.nowIso ?? new Date().toISOString()));

        const result = this.ctx.storage.transactionSync(() => {
          const tables = this.loadEffectiveTables(policy);
          const hours = this.loadEffectiveHours(policy);
          const effectivePolicy: ReservationLocationPolicy = {
            ...policy,
            lastSeatingMinutesBeforeClose: this.loadEffectiveLastSeatingCutoff(policy),
          };
          const blockedDates = this.loadBlockedDates();
          const computed = computeCandidateSlots({
            policy: effectivePolicy,
            effectiveHours: hours,
            blockedDates,
            dateStr,
            partySize,
            now,
          });

          if (computed.closed) {
            return {
              ok: true as const,
              locationId: policy.locationId,
              displayName: policy.displayName,
              date: dateStr,
              timezone: policy.timezone,
              partySize,
              isPlaceholderConfig: policy.isPlaceholderConfig,
              closed: true,
              closedReason: computed.closedReason,
              slots: [] as ReservationSlot[],
            };
          }

          const slots: ReservationSlot[] = computed.candidates.map((c) => {
            const occupied = this.getOverlappingTableIds(c.startsAtMs, c.blockedUntilMs);
            const remaining = countAvailableTables(tables, partySize, occupied);
            return {
              startsAt: new Date(c.startsAtMs).toISOString(),
              endsAt: new Date(c.endsAtMs).toISOString(),
              localTime: c.localTime,
              durationMinutes: computed.durationMinutes,
              available: remaining > 0,
              remainingTables: remaining,
              ...(remaining === 0 ? { unavailableReason: 'All suitable tables are booked at this time.' } : {}),
            };
          });

          return {
            ok: true as const,
            locationId: policy.locationId,
            displayName: policy.displayName,
            date: dateStr,
            timezone: policy.timezone,
            partySize,
            isPlaceholderConfig: policy.isPlaceholderConfig,
            closed: false,
            ...(computed.schedule ? { schedule: computed.schedule } : {}),
            slots,
          };
        });
        return Response.json(result, { status: 200 });
      }

      if (url.pathname === '/book' && request.method === 'POST') {
        const policy = body.policy as ReservationLocationPolicy;
        const now = new Date(String(body.nowIso ?? new Date().toISOString()));
        const nowIso = now.toISOString();

        const outcome = this.ctx.storage.transactionSync(() => {
          // 1. Strict idempotency check inside the atomic transaction
          const existingByIdem = this.ctx.storage.sql
            .exec('SELECT * FROM reservations WHERE idempotency_key = ?', String(body.idempotencyKey))
            .toArray() as unknown as ReservationRow[];
          if (existingByIdem.length > 0) {
            const prev = existingByIdem[0];
            if (prev.payload_fingerprint !== String(body.payloadFingerprint)) {
              throw new LedgerHttpError(
                409,
                'idempotency_conflict',
                'This Idempotency-Key was already used with different reservation details.',
              );
            }
            return { ok: true as const, replayed: true, reservation: rowToRecord(prev) };
          }

          // 2. Validate requested date & time slot against live effective settings
          const tables = this.loadEffectiveTables(policy);
          const hours = this.loadEffectiveHours(policy);
          const effectivePolicy: ReservationLocationPolicy = {
            ...policy,
            lastSeatingMinutesBeforeClose: this.loadEffectiveLastSeatingCutoff(policy),
          };
          const blockedDates = this.loadBlockedDates();
          const dateStr = String(body.date);
          const partySize = Number(body.partySize);
          const requestedStartMs = Date.parse(String(body.startsAt));
          if (!Number.isFinite(requestedStartMs)) {
            throw new LedgerHttpError(422, 'invalid_time', 'Selected reservation time is invalid.');
          }

          const computed = computeCandidateSlots({
            policy: effectivePolicy,
            effectiveHours: hours,
            blockedDates,
            dateStr,
            partySize,
            now,
          });
          if (computed.closed) {
            throw new LedgerHttpError(
              422,
              'location_closed',
              computed.closedReason ?? 'Reservations are unavailable on the selected date.',
            );
          }

          const matchedSlot = computed.candidates.find((c) => c.startsAtMs === requestedStartMs);
          if (!matchedSlot) {
            throw new LedgerHttpError(
              422,
              'invalid_slot',
              'The requested time is not an available reservation seating window.',
            );
          }

          // 3. Atomic table capacity check & best-fit assignment
          const occupied = this.getOverlappingTableIds(
            matchedSlot.startsAtMs,
            matchedSlot.blockedUntilMs,
          );
          const table = selectBestAvailableTable(tables, partySize, occupied);
          if (!table) {
            throw new LedgerHttpError(
              409,
              'slot_unavailable',
              'Sorry, that time slot was just filled. Please choose another available time.',
            );
          }

          // 4. Atomic INSERT — commits before any concurrent request can run
          const reference = String(body.reference);
          const startsAtIso = new Date(matchedSlot.startsAtMs).toISOString();
          const endsAtIso = new Date(matchedSlot.endsAtMs).toISOString();
          this.ctx.storage.sql.exec(
            `INSERT INTO reservations (
              reference, location_id, location_name, timezone,
              idempotency_key, payload_fingerprint, access_token_hash,
              date_str, starts_at_ms, ends_at_ms, blocked_until_ms,
              starts_at_iso, ends_at_iso, duration_minutes, turnover_buffer_minutes,
              party_size, table_id, table_label, status,
              guest_name, guest_email, guest_phone, special_requests,
              created_at, updated_at, cancelled_at, cancel_reason, is_placeholder_config
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
            reference,
            policy.locationId,
            policy.displayName,
            policy.timezone,
            String(body.idempotencyKey),
            String(body.payloadFingerprint),
            String(body.accessTokenHash),
            dateStr,
            matchedSlot.startsAtMs,
            matchedSlot.endsAtMs,
            matchedSlot.blockedUntilMs,
            startsAtIso,
            endsAtIso,
            computed.durationMinutes,
            policy.turnoverBufferMinutes,
            partySize,
            table.id,
            table.label,
            'confirmed',
            String(body.guestName),
            String(body.guestEmail),
            String(body.guestPhone),
            body.specialRequests ? String(body.specialRequests) : null,
            nowIso,
            nowIso,
            policy.isPlaceholderConfig ? 1 : 0,
          );

          const inserted = this.loadReservationRow(reference)!;
          return { ok: true as const, replayed: false, reservation: rowToRecord(inserted) };
        });

        return Response.json(outcome, { status: outcome.replayed ? 200 : 201 });
      }

      if (url.pathname === '/get' && request.method === 'POST') {
        const row = this.loadReservationRow(String(body.reference ?? ''));
        if (!row) {
          throw new LedgerHttpError(404, 'reservation_not_found', 'Reservation not found.');
        }
        if (!body.staff) {
          const suppliedHash = String(body.accessTokenHash ?? '');
          if (!suppliedHash || !timingSafeHexEqual(row.access_token_hash, suppliedHash)) {
            throw new LedgerHttpError(403, 'forbidden', 'Invalid reservation access token.');
          }
        }
        return Response.json({ ok: true, reservation: rowToRecord(row) }, { status: 200 });
      }

      if (url.pathname === '/modify' && request.method === 'POST') {
        const policy = body.policy as ReservationLocationPolicy;
        const now = new Date(String(body.nowIso ?? new Date().toISOString()));
        const nowIso = now.toISOString();

        const updated = this.ctx.storage.transactionSync(() => {
          const row = this.loadReservationRow(String(body.reference ?? ''));
          if (!row) {
            throw new LedgerHttpError(404, 'reservation_not_found', 'Reservation not found.');
          }
          if (!body.staff) {
            const suppliedHash = String(body.accessTokenHash ?? '');
            if (!suppliedHash || !timingSafeHexEqual(row.access_token_hash, suppliedHash)) {
              throw new LedgerHttpError(403, 'forbidden', 'Invalid reservation access token.');
            }
          }
          if (row.status !== 'confirmed') {
            throw new LedgerHttpError(
              409,
              'reservation_not_modifiable',
              `Cannot modify a reservation with status "${row.status}".`,
            );
          }

          // Enforce modification cutoff for guests
          const cutoffMs = row.starts_at_ms - policy.cancellationCutoffMinutes * 60_000;
          if (!body.staff && now.getTime() > cutoffMs) {
            throw new LedgerHttpError(
              422,
              'modification_cutoff_passed',
              `Online modifications close ${Math.round(policy.cancellationCutoffMinutes / 60)} hours before your reservation. Please contact ${policy.contactEmail}.`,
            );
          }

          const nextDate = body.date !== undefined ? String(body.date) : row.date_str;
          const nextPartySize =
            body.partySize !== undefined ? Number(body.partySize) : Number(row.party_size);
          const nextStartIsoInput =
            body.startsAt !== undefined ? String(body.startsAt) : row.starts_at_iso;
          const nextStartMs = Date.parse(nextStartIsoInput);
          if (!Number.isFinite(nextStartMs)) {
            throw new LedgerHttpError(422, 'invalid_time', 'Selected reservation time is invalid.');
          }

          const nextRequests =
            body.specialRequests !== undefined
              ? body.specialRequests
                ? String(body.specialRequests)
                : null
              : row.special_requests;

          const tables = this.loadEffectiveTables(policy);
          const hours = this.loadEffectiveHours(policy);
          const effectivePolicy: ReservationLocationPolicy = {
            ...policy,
            lastSeatingMinutesBeforeClose: this.loadEffectiveLastSeatingCutoff(policy),
          };
          const blockedDates = this.loadBlockedDates();

          const computed = computeCandidateSlots({
            policy: effectivePolicy,
            effectiveHours: hours,
            blockedDates,
            dateStr: nextDate,
            partySize: nextPartySize,
            now,
          });
          if (computed.closed) {
            throw new LedgerHttpError(
              422,
              'location_closed',
              computed.closedReason ?? 'Reservations are unavailable on the selected date.',
            );
          }
          const matchedSlot = computed.candidates.find((c) => c.startsAtMs === nextStartMs);
          if (!matchedSlot) {
            throw new LedgerHttpError(
              422,
              'invalid_slot',
              'The requested new time is not an available seating window.',
            );
          }

          // Re-check atomic table availability excluding this reservation itself
          const occupied = this.getOverlappingTableIds(
            matchedSlot.startsAtMs,
            matchedSlot.blockedUntilMs,
            row.reference,
          );
          const table = selectBestAvailableTable(tables, nextPartySize, occupied);
          if (!table) {
            throw new LedgerHttpError(
              409,
              'slot_unavailable',
              'No table is available for the updated time and party size. Your original reservation remains confirmed.',
            );
          }

          const startsAtIso = new Date(matchedSlot.startsAtMs).toISOString();
          const endsAtIso = new Date(matchedSlot.endsAtMs).toISOString();
          this.ctx.storage.sql.exec(
            `UPDATE reservations
             SET date_str = ?, starts_at_ms = ?, ends_at_ms = ?, blocked_until_ms = ?,
                 starts_at_iso = ?, ends_at_iso = ?, duration_minutes = ?,
                 party_size = ?, table_id = ?, table_label = ?,
                 special_requests = ?, updated_at = ?
             WHERE reference = ?`,
            nextDate,
            matchedSlot.startsAtMs,
            matchedSlot.endsAtMs,
            matchedSlot.blockedUntilMs,
            startsAtIso,
            endsAtIso,
            computed.durationMinutes,
            nextPartySize,
            table.id,
            table.label,
            nextRequests,
            nowIso,
            row.reference,
          );

          return rowToRecord(this.loadReservationRow(row.reference)!);
        });

        return Response.json({ ok: true, reservation: updated }, { status: 200 });
      }

      if (url.pathname === '/cancel' && request.method === 'POST') {
        const policy = body.policy as ReservationLocationPolicy;
        const now = new Date(String(body.nowIso ?? new Date().toISOString()));
        const nowIso = now.toISOString();

        const outcome = this.ctx.storage.transactionSync(() => {
          const row = this.loadReservationRow(String(body.reference ?? ''));
          if (!row) {
            throw new LedgerHttpError(404, 'reservation_not_found', 'Reservation not found.');
          }
          if (!body.staff) {
            const suppliedHash = String(body.accessTokenHash ?? '');
            if (!suppliedHash || !timingSafeHexEqual(row.access_token_hash, suppliedHash)) {
              throw new LedgerHttpError(403, 'forbidden', 'Invalid reservation access token.');
            }
          }
          if (row.status === 'cancelled') {
            return { ok: true as const, alreadyCancelled: true, reservation: rowToRecord(row) };
          }
          if (!body.staff && row.status !== 'confirmed') {
            throw new LedgerHttpError(
              409,
              'reservation_not_cancellable',
              `Cannot cancel a reservation with status "${row.status}".`,
            );
          }

          const cutoffMs = row.starts_at_ms - policy.cancellationCutoffMinutes * 60_000;
          if (!body.staff && now.getTime() > cutoffMs) {
            throw new LedgerHttpError(
              422,
              'cancellation_cutoff_passed',
              `Online cancellation closes ${Math.round(policy.cancellationCutoffMinutes / 60)} hours before your reservation. Please contact ${policy.contactEmail}.`,
            );
          }

          this.ctx.storage.sql.exec(
            `UPDATE reservations
             SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ?
             WHERE reference = ?`,
            nowIso,
            body.reason ? String(body.reason) : null,
            nowIso,
            row.reference,
          );
          return {
            ok: true as const,
            alreadyCancelled: false,
            reservation: rowToRecord(this.loadReservationRow(row.reference)!),
          };
        });

        return Response.json(outcome, { status: 200 });
      }

      if (url.pathname === '/staff/list' && request.method === 'POST') {
        const policy = body.policy as ReservationLocationPolicy;
        const dateFilter = body.date ? String(body.date) : null;
        const fromFilter = body.from ? String(body.from) : null;
        const toFilter = body.to ? String(body.to) : null;
        const statusFilter = body.status ? String(body.status) : null;

        const data = this.ctx.storage.transactionSync(() => {
          const clauses: string[] = [];
          const params: unknown[] = [];
          if (dateFilter) {
            clauses.push('date_str = ?');
            params.push(dateFilter);
          } else {
            if (fromFilter) {
              clauses.push('date_str >= ?');
              params.push(fromFilter);
            }
            if (toFilter) {
              clauses.push('date_str <= ?');
              params.push(toFilter);
            }
          }
          if (statusFilter) {
            clauses.push('status = ?');
            params.push(statusFilter);
          }

          const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
          const rows = this.ctx.storage.sql
            .exec(`SELECT * FROM reservations ${where} ORDER BY starts_at_ms ASC`, ...params)
            .toArray() as unknown as ReservationRow[];

          return {
            ok: true as const,
            locationId: policy.locationId,
            reservations: rows.map(rowToRecord),
            blockedDates: this.loadBlockedDateEntries(),
            tables: this.loadEffectiveTables(policy),
            weeklyHours: this.loadEffectiveHours(policy),
            businessHours: policy.businessHours ?? {},
            lastSeatingMinutesBeforeClose: this.loadEffectiveLastSeatingCutoff(policy),
          };
        });

        return Response.json(data, { status: 200 });
      }

      if (url.pathname === '/staff/status' && request.method === 'POST') {
        const nowIso = String(body.nowIso ?? new Date().toISOString());
        const nextStatus = String(body.status ?? '') as ReservationStatus;
        const valid: ReservationStatus[] = ['confirmed', 'seated', 'completed', 'cancelled', 'no_show'];
        if (!valid.includes(nextStatus)) {
          throw new LedgerHttpError(422, 'invalid_status', 'Invalid reservation status.');
        }

        const updated = this.ctx.storage.transactionSync(() => {
          const row = this.loadReservationRow(String(body.reference ?? ''));
          if (!row) {
            throw new LedgerHttpError(404, 'reservation_not_found', 'Reservation not found.');
          }
          const prevStatus = row.status;
          this.ctx.storage.sql.exec(
            `UPDATE reservations
             SET status = ?,
                 cancelled_at = CASE WHEN ? = 'cancelled' THEN COALESCE(cancelled_at, ?) ELSE cancelled_at END,
                 cancel_reason = CASE WHEN ? = 'cancelled' THEN COALESCE(?, cancel_reason) ELSE cancel_reason END,
                 updated_at = ?
             WHERE reference = ?`,
            nextStatus,
            nextStatus,
            nowIso,
            nextStatus,
            body.reason ? String(body.reason) : null,
            nowIso,
            row.reference,
          );
          if (body.actorEmail && body.actorRole) {
            this.insertAuditRow({
              occurredAt: nowIso,
              actorEmail: String(body.actorEmail),
              actorRole: String(body.actorRole),
              action: 'status_changed',
              targetReference: row.reference,
              summary: `Status ${prevStatus} → ${nextStatus}${body.reason ? ` (${String(body.reason).slice(0, 80)})` : ''}`,
            });
          }
          return rowToRecord(this.loadReservationRow(row.reference)!);
        });
        return Response.json({ ok: true, reservation: updated }, { status: 200 });
      }

      if (url.pathname === '/staff/block-date' && request.method === 'POST') {
        const dateStr = String(body.date ?? '');
        const reason = body.reason ? String(body.reason) : null;
        const nowIso = String(body.nowIso ?? new Date().toISOString());
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            `INSERT INTO blocked_dates (date_str, reason, created_at)
             VALUES (?, ?, ?)
             ON CONFLICT(date_str) DO UPDATE SET reason = excluded.reason`,
            dateStr,
            reason,
            nowIso,
          );
          if (body.actorEmail && body.actorRole) {
            this.insertAuditRow({
              occurredAt: nowIso,
              actorEmail: String(body.actorEmail),
              actorRole: String(body.actorRole),
              action: 'date_blocked',
              targetReference: dateStr,
              summary: `Blocked date ${dateStr}${reason ? `: ${reason.slice(0, 80)}` : ''}`,
            });
          }
        });
        return Response.json(
          { ok: true, blockedDates: this.loadBlockedDateEntries() },
          { status: 200 },
        );
      }

      if (url.pathname === '/staff/unblock-date' && request.method === 'POST') {
        const dateStr = String(body.date ?? '');
        const nowIso = String(body.nowIso ?? new Date().toISOString());
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec('DELETE FROM blocked_dates WHERE date_str = ?', dateStr);
          if (body.actorEmail && body.actorRole) {
            this.insertAuditRow({
              occurredAt: nowIso,
              actorEmail: String(body.actorEmail),
              actorRole: String(body.actorRole),
              action: 'date_unblocked',
              targetReference: dateStr,
              summary: `Unblocked date ${dateStr}`,
            });
          }
        });
        return Response.json(
          { ok: true, blockedDates: this.loadBlockedDateEntries() },
          { status: 200 },
        );
      }

      if (url.pathname === '/staff/settings' && request.method === 'POST') {
        const policy = body.policy as ReservationLocationPolicy;
        const nowIso = String(body.nowIso ?? new Date().toISOString());
        const result = this.ctx.storage.transactionSync(() => {
          const changed: string[] = [];
          if (Array.isArray(body.tables)) {
            this.ctx.storage.sql.exec(
              `INSERT INTO location_settings (key, value, updated_at)
               VALUES ('tables_json', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
              JSON.stringify(body.tables),
              nowIso,
            );
            changed.push(`tables(${body.tables.length})`);
          }
          if (body.weeklyHours && typeof body.weeklyHours === 'object') {
            this.ctx.storage.sql.exec(
              `INSERT INTO location_settings (key, value, updated_at)
               VALUES ('hours_json', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
              JSON.stringify(body.weeklyHours),
              nowIso,
            );
            changed.push('weeklyHours');
          }
          if (typeof body.lastSeatingMinutesBeforeClose === 'number') {
            const cutoff = Math.max(0, Math.min(240, Math.floor(body.lastSeatingMinutesBeforeClose)));
            this.ctx.storage.sql.exec(
              `INSERT INTO location_settings (key, value, updated_at)
               VALUES ('last_seating_cutoff_min', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
              String(cutoff),
              nowIso,
            );
            changed.push(`lastSeatingCutoff(${cutoff}m)`);
          }
          if (body.actorEmail && body.actorRole && changed.length > 0) {
            this.insertAuditRow({
              occurredAt: nowIso,
              actorEmail: String(body.actorEmail),
              actorRole: String(body.actorRole),
              action: 'settings_updated',
              targetReference: policy.locationId,
              summary: `Updated settings: ${changed.join(', ')}`,
            });
          }
          return {
            ok: true as const,
            tables: this.loadEffectiveTables(policy),
            weeklyHours: this.loadEffectiveHours(policy),
            businessHours: policy.businessHours ?? {},
            lastSeatingMinutesBeforeClose: this.loadEffectiveLastSeatingCutoff(policy),
          };
        });
        return Response.json(result, { status: 200 });
      }

      if (url.pathname === '/staff/audit' && request.method === 'POST') {
        const limit = Number(body.limit ?? 50);
        const entries = this.loadAuditEntries(limit);
        return Response.json({ ok: true, entries }, { status: 200 });
      }

      if (url.pathname === '/staff/audit-record' && request.method === 'POST') {
        const nowIso = String(body.nowIso ?? new Date().toISOString());
        this.ctx.storage.transactionSync(() => {
          this.insertAuditRow({
            occurredAt: nowIso,
            actorEmail: String(body.actorEmail ?? 'unknown'),
            actorRole: String(body.actorRole ?? 'owner'),
            action: (body.action ?? 'data_exported') as ReservationAuditEntry['action'],
            targetReference: body.targetReference ? String(body.targetReference) : undefined,
            summary: String(body.summary ?? 'Staff action recorded'),
          });
        });
        return Response.json({ ok: true }, { status: 200 });
      }

      return Response.json(
        { error: { code: 'not_found', message: 'Unknown ledger operation.' } },
        { status: 404 },
      );
    } catch (e) {
      if (e instanceof LedgerHttpError || e instanceof ReservationPolicyError) {
        return Response.json(
          { error: { code: e.code, message: e.message } },
          { status: e.status },
        );
      }
      return Response.json(
        { error: { code: 'ledger_error', message: (e as Error)?.message ?? 'Reservation ledger error.' } },
        { status: 500 },
      );
    }
  }
}

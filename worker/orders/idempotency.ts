/**
 * Server-side Idempotency & Duplicate Order Prevention (Phase 2B — Requirement 5).
 *
 * Protects order creation against:
 *   - Double-clicks / rapid duplicate submissions (in-flight promise coalescing)
 *   - Network drops before the browser receives the HTTP response (completed order cache + replay)
 *   - Cross-isolate retries (deterministic 45-char Square `idempotency_key` and deterministic
 *     `orderNo` / `reference_id` derived from the client's Idempotency-Key)
 *   - Accidental reuse of an Idempotency-Key for a different basket or pickup time (409 Conflict
 *     via canonical SHA-256 request fingerprinting)
 *   - Transient Square errors (failed upstream calls release the lock so the client can retry
 *     with the exact same Idempotency-Key)
 */

import { ApiError } from '../http/errors';
import type { CreatedOrder, CreateOrderRequest } from './types';

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface IdempotencyRecord {
  fingerprint: string;
  createdAt: number;
  inflight?: Promise<CreatedOrder>;
  order?: CreatedOrder;
}

const ledger = new Map<string, IdempotencyRecord>();

export function clearIdempotencyLedger(): void {
  ledger.clear();
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Extracts and validates the `Idempotency-Key` from the HTTP header and/or request body.
 * If both are supplied, they must match.
 */
export function resolveIdempotencyKey(headerValue: string | null | undefined, bodyValue?: string): string {
  const h = headerValue?.trim() || undefined;
  const b = typeof bodyValue === 'string' ? bodyValue.trim() || undefined : undefined;

  if (h && b && h !== b) {
    throw new ApiError(
      400,
      'idempotency_key_mismatch',
      'Idempotency-Key header and body idempotencyKey must match when both are provided.',
    );
  }

  const key = h ?? b;
  if (!key) {
    throw new ApiError(
      400,
      'idempotency_key_required',
      'An Idempotency-Key header (8–128 alphanumeric/dash/underscore characters) is required to create an order.',
    );
  }

  if (!IDEMPOTENCY_KEY_RE.test(key)) {
    throw new ApiError(
      400,
      'invalid_idempotency_key',
      'Idempotency-Key must be 8–128 characters using letters, numbers, ".", "_", ":", or "-".',
    );
  }

  return key;
}

/**
 * Computes a deterministic SHA-256 fingerprint of the canonical order request payload.
 * Used to detect when a client reuses an Idempotency-Key with a modified basket or pickup request.
 */
export async function fingerprintOrderRequest(req: CreateOrderRequest, defaultLocationId: string): Promise<string> {
  const canonical = {
    locationId: req.pickup?.locationId?.trim() || defaultLocationId,
    pickupMode: req.pickup?.mode,
    pickupAt: req.pickup?.mode === 'scheduled' ? req.pickup?.pickupAt?.trim() ?? '' : 'asap',
    expectedSubtotal: req.expectedSubtotal ?? null,
    customer: {
      name: (req.customer?.name ?? '').trim(),
      email: (req.customer?.email ?? '').trim().toLowerCase(),
      phone: (req.customer?.phone ?? '').trim(),
      notes: (req.customer?.notes ?? '').trim(),
    },
    lines: (req.lines ?? []).map((l) => {
      const extras =
        l?.config?.extras && typeof l.config.extras === 'object'
          ? Object.keys(l.config.extras)
              .filter((k) => l.config!.extras![k] === true)
              .sort()
          : [];
      return {
        pid: l?.pid ?? '',
        qty: l?.qty ?? 0,
        variation: l?.variation ?? 'regular',
        milk: l?.config?.milk ?? null,
        sweet: l?.config?.sweet ?? null,
        extras,
      };
    }),
  };
  return sha256Hex(JSON.stringify(canonical));
}

/**
 * Derives a deterministic Square `idempotency_key` (max 45 chars per Square Orders API)
 * and a deterministic human-readable `orderNo` (`AOM-YYMMDD-XXXXXXXX`, max 40 chars for Square
 * `reference_id`) from the client's idempotency key.
 */
export async function deriveOrderIdentifiers(
  clientKey: string,
  locationId: string,
  now: Date = new Date(),
): Promise<{ squareIdempotencyKey: string; orderNo: string }> {
  const digest = await sha256Hex(`aom-order-v1:${locationId}:${clientKey}`);
  const yymmdd = now.toISOString().slice(2, 10).replace(/-/g, '');
  return {
    // 8 + 36 = 44 characters (Square's limit is 45)
    squareIdempotencyKey: `aom-ord-${digest.slice(0, 36)}`,
    // e.g. "AOM-261121-8F3A9C2D" (19 characters; Square reference_id limit is 40)
    orderNo: `AOM-${yymmdd}-${digest.slice(0, 8).toUpperCase()}`,
  };
}

/**
 * Executes `work()` under an idempotency lock for `clientKey` + `fingerprint`.
 *
 * - If a completed order exists for `clientKey` with the same `fingerprint`, returns it with
 *   `idempotentReplay: true`.
 * - If an in-flight request exists for `clientKey` with the same `fingerprint`, awaits the same
 *   promise and returns the result with `idempotentReplay: true`.
 * - If `clientKey` was already used with a DIFFERENT `fingerprint`, throws 409 `idempotency_key_reused`.
 * - If `work()` throws (e.g. validation error or transient Square failure), removes the in-flight
 *   record so the client can safely retry.
 */
export async function executeIdempotentOrder(opts: {
  scopeKey: string;
  fingerprint: string;
  nowMs?: number;
  work: () => Promise<CreatedOrder>;
}): Promise<{ order: CreatedOrder; replayed: boolean }> {
  const nowMs = opts.nowMs ?? Date.now();

  // Prune expired records
  for (const [k, rec] of ledger) {
    if (nowMs - rec.createdAt > IDEMPOTENCY_TTL_MS && !rec.inflight) ledger.delete(k);
  }

  const existing = ledger.get(opts.scopeKey);
  if (existing) {
    if (existing.fingerprint !== opts.fingerprint) {
      throw new ApiError(
        409,
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different order request. Generate a new key when the basket or pickup details change.',
      );
    }
    if (existing.order) {
      return { order: { ...existing.order, idempotentReplay: true }, replayed: true };
    }
    if (existing.inflight) {
      const order = await existing.inflight;
      return { order: { ...order, idempotentReplay: true }, replayed: true };
    }
  }

  const promise = opts.work();
  const record: IdempotencyRecord = {
    fingerprint: opts.fingerprint,
    createdAt: nowMs,
    inflight: promise,
  };
  ledger.set(opts.scopeKey, record);

  try {
    const order = await promise;
    record.order = order;
    delete record.inflight;
    return { order, replayed: false };
  } catch (e) {
    ledger.delete(opts.scopeKey);
    throw e;
  }
}

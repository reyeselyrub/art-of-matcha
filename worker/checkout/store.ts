/**
 * Durable Checkout, Idempotency & Webhook Store (Phase 3 — Step 4 & Step 8).
 *
 * Uses Cloudflare KV (`env.CHECKOUT_STORE`) as durable storage across Worker isolates and restarts,
 * paired with a write-through in-memory map for sub-millisecond reads and in-flight lock
 * coalescing within the same isolate.
 *
 * In addition, critical order metadata (`aom_order_no`, `aom_token_hash`, `aom_app_state`,
 * `aom_pickup_mode`, `aom_site_location`, `aom_payment_link_id`) is stored directly on the
 * canonical Square Order in Square's database, so any order can be recovered and verified from
 * Square even if KV is cold or eventually consistent.
 */

import type { KVNamespaceBinding } from '../env';
import { timingSafeEqual } from '../http/devGuard';
import { ApiError } from '../http/errors';
import type { CheckoutSessionRecord, CheckoutSessionResponse } from './types';

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const WEBHOOK_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

const KEY_SESSION = (orderNo: string) => `aom:checkout:session:${orderNo}`;
const KEY_SQ_ORDER = (squareOrderId: string) => `aom:checkout:sqorder:${squareOrderId}`;
const KEY_IDEM = (scopeKey: string) => `aom:checkout:idem:${scopeKey}`;
const KEY_WEBHOOK = (eventId: string) => `aom:checkout:webhook:${eventId}`;

export interface StoredIdempotencyEntry {
  fingerprint: string;
  orderNo: string;
  createdAt: number;
}

export interface StoredWebhookEntry {
  eventId: string;
  eventType: string;
  processedAt: string;
  orderNo?: string;
  squareOrderId?: string;
}

// Write-through isolate memory cache + in-flight mutexes
const memSessions = new Map<string, CheckoutSessionRecord>();
const memOrderIdToNo = new Map<string, string>();
const memIdem = new Map<string, StoredIdempotencyEntry>();
const memInflight = new Map<string, { fingerprint: string; promise: Promise<CheckoutSessionResponse> }>();
const memWebhooks = new Map<string, StoredWebhookEntry>();

export function clearCheckoutStore(): void {
  memSessions.clear();
  memOrderIdToNo.clear();
  memIdem.clear();
  memInflight.clear();
  memWebhooks.clear();
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Derives an unguessable 256-bit (64 hex chars) customer order access token and its SHA-256
 * verification hash (`tokenHash`).
 *
 * Keyed with the server's Square access token / secret so an attacker who knows the client's
 * Idempotency-Key still cannot predict `accessToken`, while legitimate idempotent retries with
 * the same Idempotency-Key derive the exact same token.
 */
export async function deriveOrderAccessToken(
  idempotencyKey: string,
  locationId: string,
  serverSecret: string,
): Promise<{ accessToken: string; tokenHash: string }> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`aom-order-token-v1:${serverSecret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${locationId}:${idempotencyKey}`));
  const accessToken = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const tokenHash = await sha256Hex(accessToken);
  return { accessToken, tokenHash };
}

/**
 * Verifies a customer-supplied order access token against the stored `tokenHash` in constant time.
 */
export async function verifyOrderAccessToken(
  suppliedToken: string | null | undefined,
  expectedTokenHash: string | undefined,
): Promise<boolean> {
  if (!suppliedToken || !expectedTokenHash) return false;
  const clean = suppliedToken.trim();
  if (clean.length < 32 || clean.length > 128) return false;
  const actualHash = await sha256Hex(clean);
  return timingSafeEqual(actualHash, expectedTokenHash);
}

/* ------------------------------------------------------------------ */
/* Durable Session Read / Write                                       */
/* ------------------------------------------------------------------ */

export async function saveCheckoutSessionRecord(
  kv: KVNamespaceBinding | undefined,
  record: CheckoutSessionRecord,
): Promise<void> {
  memSessions.set(record.orderNo, record);
  memOrderIdToNo.set(record.squareOrderId, record.orderNo);
  if (kv) {
    await Promise.all([
      kv.put(KEY_SESSION(record.orderNo), JSON.stringify(record), { expirationTtl: SESSION_TTL_SECONDS }),
      kv.put(KEY_SQ_ORDER(record.squareOrderId), record.orderNo, { expirationTtl: SESSION_TTL_SECONDS }),
    ]);
  }
}

export async function loadCheckoutSessionByOrderNo(
  kv: KVNamespaceBinding | undefined,
  orderNo: string,
): Promise<CheckoutSessionRecord | null> {
  const hit = memSessions.get(orderNo);
  if (hit) return hit;
  if (!kv) return null;
  const raw = await kv.get(KEY_SESSION(orderNo));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CheckoutSessionRecord;
    memSessions.set(parsed.orderNo, parsed);
    memOrderIdToNo.set(parsed.squareOrderId, parsed.orderNo);
    return parsed;
  } catch {
    return null;
  }
}

export async function loadCheckoutSessionBySquareOrderId(
  kv: KVNamespaceBinding | undefined,
  squareOrderId: string,
): Promise<CheckoutSessionRecord | null> {
  const mappedNo = memOrderIdToNo.get(squareOrderId);
  if (mappedNo) {
    const s = await loadCheckoutSessionByOrderNo(kv, mappedNo);
    if (s) return s;
  }
  if (!kv) return null;
  const orderNo = await kv.get(KEY_SQ_ORDER(squareOrderId));
  if (!orderNo) return null;
  memOrderIdToNo.set(squareOrderId, orderNo);
  return loadCheckoutSessionByOrderNo(kv, orderNo);
}

/* ------------------------------------------------------------------ */
/* Durable Idempotency Execution for Checkout Creation                */
/* ------------------------------------------------------------------ */

export async function executeIdempotentCheckout(opts: {
  kv: KVNamespaceBinding | undefined;
  scopeKey: string;
  fingerprint: string;
  accessToken: string;
  work: () => Promise<CheckoutSessionRecord>;
}): Promise<{ response: CheckoutSessionResponse; replayed: boolean }> {
  const { kv, scopeKey, fingerprint, accessToken } = opts;

  const toResponse = (rec: CheckoutSessionRecord, token: string, replayed: boolean): CheckoutSessionResponse => ({
    orderNo: rec.orderNo,
    squareOrderId: rec.squareOrderId,
    paymentLinkId: rec.paymentLinkId,
    checkoutUrl: rec.checkoutUrl,
    accessToken: token,
    confirmationPath: `/order/${encodeURIComponent(rec.orderNo)}?token=${encodeURIComponent(token)}`,
    status: rec.status,
    lifecycle: rec.lifecycle,
    paymentVerified: rec.paymentVerified,
    kitchenEligible: rec.kitchenEligible,
    environment: rec.environment,
    locationId: rec.locationId,
    currency: rec.currency,
    subtotal: rec.subtotal,
    tax: rec.tax,
    discount: rec.discount,
    total: rec.total,
    netAmountDue: rec.netAmountDue,
    couponsSupported: rec.couponsSupported,
    lines: rec.lines,
    pickup: rec.pickup,
    createdAt: rec.createdAt,
    ...(replayed ? { idempotentReplay: true } : {}),
  });

  // 1. Check in-flight request in current isolate (double-click coalescing)
  const inflight = memInflight.get(scopeKey);
  if (inflight) {
    if (inflight.fingerprint !== fingerprint) {
      throw new ApiError(
        409,
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different checkout request.',
      );
    }
    const res = await inflight.promise;
    return { response: { ...res, idempotentReplay: true }, replayed: true };
  }

  // 2. Check durable / cached idempotency record
  let existingIdem = memIdem.get(scopeKey) ?? null;
  if (!existingIdem && kv) {
    const raw = await kv.get(KEY_IDEM(scopeKey));
    if (raw) {
      try {
        existingIdem = JSON.parse(raw) as StoredIdempotencyEntry;
        memIdem.set(scopeKey, existingIdem);
      } catch {
        existingIdem = null;
      }
    }
  }

  if (existingIdem) {
    if (existingIdem.fingerprint !== fingerprint) {
      throw new ApiError(
        409,
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different checkout request. Generate a new key when the basket or pickup details change.',
      );
    }
    const existingSession = await loadCheckoutSessionByOrderNo(kv, existingIdem.orderNo);
    if (existingSession && existingSession.status !== 'canceled') {
      return {
        response: toResponse(existingSession, accessToken, true),
        replayed: true,
      };
    }
  }

  // 3. Execute work under in-flight lock
  const promise = (async (): Promise<CheckoutSessionResponse> => {
    const record = await opts.work();
    await saveCheckoutSessionRecord(kv, record);
    const idemEntry: StoredIdempotencyEntry = {
      fingerprint,
      orderNo: record.orderNo,
      createdAt: Date.now(),
    };
    memIdem.set(scopeKey, idemEntry);
    if (kv) {
      await kv.put(KEY_IDEM(scopeKey), JSON.stringify(idemEntry), { expirationTtl: SESSION_TTL_SECONDS });
    }
    return toResponse(record, accessToken, false);
  })();

  memInflight.set(scopeKey, { fingerprint, promise });
  try {
    const response = await promise;
    return { response, replayed: false };
  } finally {
    memInflight.delete(scopeKey);
  }
}

/* ------------------------------------------------------------------ */
/* Durable Webhook Event Deduplication                                */
/* ------------------------------------------------------------------ */

export async function isWebhookEventProcessed(
  kv: KVNamespaceBinding | undefined,
  eventId: string,
): Promise<boolean> {
  if (memWebhooks.has(eventId)) return true;
  if (!kv) return false;
  const raw = await kv.get(KEY_WEBHOOK(eventId));
  if (!raw) return false;
  try {
    memWebhooks.set(eventId, JSON.parse(raw) as StoredWebhookEntry);
  } catch {
    /* ignore */
  }
  return true;
}

export async function markWebhookEventProcessed(
  kv: KVNamespaceBinding | undefined,
  entry: StoredWebhookEntry,
): Promise<void> {
  memWebhooks.set(entry.eventId, entry);
  if (kv) {
    await kv.put(KEY_WEBHOOK(entry.eventId), JSON.stringify(entry), {
      expirationTtl: WEBHOOK_TTL_SECONDS,
    });
  }
}

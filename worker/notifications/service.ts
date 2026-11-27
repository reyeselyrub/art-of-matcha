/**
 * Transactional Email & Pickup Notification Delivery Service (Phase 4 — Step 2, Step 3, Step 5).
 *
 * Provider selection rationale:
 *   Uses **Resend** (`POST https://api.resend.com/emails`) as the primary transactional email
 *   provider for Cloudflare Workers because:
 *     1. Workers-native HTTPS REST API over `fetch` (no SMTP/TCP sockets required).
 *     2. Native provider-side `Idempotency-Key` header support (24-hour deduplication window at
 *        Resend's edge, preventing duplicate emails even across Worker retries).
 *     3. Structured error codes, webhook events (`email.delivered`, `email.bounced`), and simple
 *        DKIM/SPF domain verification.
 *
 * Why we do NOT rely on Cloudflare KV eventual consistency alone for exactly-once delivery:
 *   1. In-isolate mutex (`inflightMap`) coalesces concurrent triggers within the same Worker isolate.
 *   2. Strongly consistent optimistic-concurrency lock via the canonical Square Order's `version`
 *      and `metadata` (`aom_notif_confirmed` / `aom_notif_ready`): Square's database rejects
 *      concurrent `UpdateOrder(version)` calls from racing edge PoPs with `409 VERSION_MISMATCH`.
 *   3. Provider-level `Idempotency-Key: aom-email-<orderNo>-<kind>` header sent to Resend.
 *
 * Sandbox customer protection:
 *   In `SQUARE_ENVIRONMENT=sandbox`, `EMAIL_MODE` defaults to `"sandbox_sink"`, which renders and
 *   durably stores the complete email in the Sandbox outbox without sending messages to actual
 *   customer email addresses. When `EMAIL_MODE="resend"` is used in Sandbox, any non-`@resend.dev`
 *   recipient is routed to Resend's official Sandbox sink (`delivered@resend.dev`).
 */

import type { CheckoutSessionRecord } from '../checkout/types';
import { sha256Hex } from '../checkout/store';
import type { AppConfig, KVNamespaceBinding } from '../env';
import type { Logger } from '../lib/log';
import { SquareApiError, type SquareClient, type SquareOrder } from '../square/client';
import { recordSandboxEmailPreview } from './sandboxEmailLog';
import { renderOrderEmail } from './templates';
import type {
  NotificationRecord,
  OrderNotificationKind,
  OrderNotificationSummary,
  SandboxOutboxMessage,
} from './types';

export const RESEND_API_URL = 'https://api.resend.com/emails';
export const CLAIM_LEASE_MS = 30_000; // 30 s lease; expired leases are safely taken over after a crash
const NOTIF_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days

const KEY_NOTIF = (orderNo: string, kind: OrderNotificationKind) =>
  `aom:notif:record:${orderNo}:${kind}`;
const KEY_OUTBOX = (orderNo: string, kind: OrderNotificationKind) =>
  `aom:notif:outbox:${orderNo}:${kind}`;
const KEY_PENDING_QUEUE = 'aom:notif:pending_queue';

export interface PendingNotificationJob {
  orderNo: string;
  squareOrderId: string;
  kind: OrderNotificationKind;
  enqueuedAt: string;
  lastErrorCode?: string;
}

const META_KEY: Record<OrderNotificationKind, string> = {
  order_confirmed: 'aom_notif_confirmed',
  order_ready: 'aom_notif_ready',
};

const memRecords = new Map<string, NotificationRecord>();
const memOutbox = new Map<string, SandboxOutboxMessage>();
const memPendingQueue = new Map<string, PendingNotificationJob>();
const inflightMap = new Map<string, Promise<NotificationRecord | null>>();

export function clearNotificationStore(): void {
  memRecords.clear();
  memOutbox.clear();
  memPendingQueue.clear();
  inflightMap.clear();
}

export async function listPendingNotifications(
  kv: KVNamespaceBinding | undefined,
): Promise<PendingNotificationJob[]> {
  if (kv) {
    const raw = await kv.get(KEY_PENDING_QUEUE);
    if (raw) {
      try {
        const list = JSON.parse(raw) as PendingNotificationJob[];
        for (const item of list) memPendingQueue.set(`${item.orderNo}:${item.kind}`, item);
      } catch {
        /* ignore */
      }
    }
  }
  return [...memPendingQueue.values()];
}

export async function enqueuePendingNotification(
  kv: KVNamespaceBinding | undefined,
  job: PendingNotificationJob,
): Promise<void> {
  await listPendingNotifications(kv);
  memPendingQueue.set(`${job.orderNo}:${job.kind}`, job);
  if (kv) {
    await kv.put(KEY_PENDING_QUEUE, JSON.stringify([...memPendingQueue.values()]), {
      expirationTtl: NOTIF_TTL_SECONDS,
    });
  }
}

export async function dequeuePendingNotification(
  kv: KVNamespaceBinding | undefined,
  orderNo: string,
  kind: OrderNotificationKind,
): Promise<void> {
  await listPendingNotifications(kv);
  const k = `${orderNo}:${kind}`;
  if (!memPendingQueue.has(k)) return;
  memPendingQueue.delete(k);
  if (kv) {
    await kv.put(KEY_PENDING_QUEUE, JSON.stringify([...memPendingQueue.values()]), {
      expirationTtl: NOTIF_TTL_SECONDS,
    });
  }
}

/** Parses a `claiming:<epochMs>` metadata value and returns whether the lease is still active. */
export function isClaimLeaseActive(metaValue: string | undefined, nowMs: number = Date.now()): boolean {
  if (!metaValue) return false;
  if (!metaValue.startsWith('claiming:')) return false;
  const ts = Number(metaValue.slice('claiming:'.length));
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return nowMs - ts < CLAIM_LEASE_MS;
}

/** Masks an email address for safe logging and diagnostics ("mia.chen@example.com" → "m***@example.com"). */
export function maskEmail(email: string | undefined): string {
  if (!email) return 'unknown';
  const trimmed = email.trim();
  const at = trimmed.indexOf('@');
  if (at <= 0) return '***';
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

export async function loadNotificationRecord(
  kv: KVNamespaceBinding | undefined,
  orderNo: string,
  kind: OrderNotificationKind,
): Promise<NotificationRecord | null> {
  const k = KEY_NOTIF(orderNo, kind);
  const hit = memRecords.get(k);
  if (hit) return hit;
  if (!kv) return null;
  const raw = await kv.get(k);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as NotificationRecord;
    memRecords.set(k, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function saveNotificationRecord(
  kv: KVNamespaceBinding | undefined,
  record: NotificationRecord,
): Promise<void> {
  const k = KEY_NOTIF(record.orderNo, record.kind);
  memRecords.set(k, record);
  if (kv) {
    await kv.put(k, JSON.stringify(record), { expirationTtl: NOTIF_TTL_SECONDS });
  }
}

export async function loadSandboxOutboxMessage(
  kv: KVNamespaceBinding | undefined,
  orderNo: string,
  kind: OrderNotificationKind,
): Promise<SandboxOutboxMessage | null> {
  const k = KEY_OUTBOX(orderNo, kind);
  const hit = memOutbox.get(k);
  if (hit) return hit;
  if (!kv) return null;
  const raw = await kv.get(k);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SandboxOutboxMessage;
    memOutbox.set(k, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function loadOrderNotificationSummary(
  kv: KVNamespaceBinding | undefined,
  orderNo: string,
  sqOrder?: SquareOrder | null,
): Promise<OrderNotificationSummary> {
  const [confRec, readyRec] = await Promise.all([
    loadNotificationRecord(kv, orderNo, 'order_confirmed'),
    loadNotificationRecord(kv, orderNo, 'order_ready'),
  ]);

  const metaConfirmed = sqOrder?.metadata?.aom_notif_confirmed;
  const metaReady = sqOrder?.metadata?.aom_notif_ready;

  const resolveStatus = (rec: NotificationRecord | null, metaVal: string | undefined) => {
    if (rec) {
      return {
        status: rec.status,
        provider: rec.provider,
        ...(rec.sentAt ? { sentAt: rec.sentAt } : {}),
        ...(rec.providerMessageId ? { providerMessageId: rec.providerMessageId } : {}),
      };
    }
    if (metaVal && metaVal.startsWith('sent:')) {
      return {
        status: 'sent' as const,
        providerMessageId: metaVal.slice(5),
      };
    }
    return { status: 'none' as const };
  };

  return {
    confirmationEmail: resolveStatus(confRec, metaConfirmed),
    readyEmail: resolveStatus(readyRec, metaReady),
  };
}

export interface DispatchOrderNotificationOptions {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  square?: SquareClient;
  sqOrder?: SquareOrder;
  session: CheckoutSessionRecord;
  kind: OrderNotificationKind;
  recipientEmail?: string;
  recipientFullName?: string;
  locationDisplayName: string;
  locationArea: string;
  directionsUrl?: string | null;
  trackingUrl?: string;
  maxAttempts?: number;
  retryDelayMs?: number;
  nowMs?: number;
  log?: Logger;
}

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Renders and sends (or durably captures in Sandbox) an idempotent customer notification email.
 *
 * Enforces:
 *   - Never sends `order_confirmed` or `order_ready` unless `session.paymentVerified === true`.
 *   - Never sends `order_ready` unless `session.status === 'ready_for_pickup'` (or fulfillment is `PREPARED`).
 *   - Strongly consistent deduplication via Square Order versioned metadata + durable KV + provider Idempotency-Key.
 */
export async function dispatchOrderNotification(
  opts: DispatchOrderNotificationOptions,
): Promise<NotificationRecord | null> {
  const { config, kv, session, kind, log } = opts;

  // Hard gate 1: Never send any paid-order notification for an unpaid order
  if (!session.paymentVerified) {
    return null;
  }

  // Hard gate 2: Never send ready-for-pickup notification unless order is marked ready (PREPARED)
  if (
    kind === 'order_ready' &&
    session.status !== 'ready_for_pickup' &&
    session.lifecycle.squareFulfillmentState !== 'PREPARED'
  ) {
    return null;
  }

  const lockKey = `${session.orderNo}:${kind}`;
  const existingInflight = inflightMap.get(lockKey);
  if (existingInflight) return existingInflight;

  const work = (async (): Promise<NotificationRecord | null> => {
    const metaKey = META_KEY[kind];
    let currentSqOrder = opts.sqOrder;

    // 1. Check durable KV record first
    const existingRecord = await loadNotificationRecord(kv, session.orderNo, kind);
    if (existingRecord && (existingRecord.status === 'sent' || existingRecord.status === 'delivered')) {
      return existingRecord;
    }

    // 2. Check Square Order metadata (strongly consistent across all edge PoPs)
    if (currentSqOrder?.metadata?.[metaKey]?.startsWith('sent:')) {
      const msgId = currentSqOrder.metadata[metaKey].slice(5);
      const nowIso = new Date().toISOString();
      const synced: NotificationRecord = existingRecord ?? {
        id: `notif:${session.orderNo}:${kind}`,
        orderNo: session.orderNo,
        squareOrderId: session.squareOrderId,
        kind,
        status: 'sent',
        provider: config.email.mode,
        providerMessageId: msgId,
        idempotencyKey: `aom-email-${session.orderNo}-${kind}`,
        recipientMasked: maskEmail(opts.recipientEmail),
        subject: `Art of Matcha (${session.orderNo})`,
        attempts: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        sentAt: nowIso,
      };
      synced.status = 'sent';
      synced.providerMessageId = msgId;
      await saveNotificationRecord(kv, synced);
      return synced;
    }

    const rawRecipient =
      opts.recipientEmail?.trim() ||
      currentSqOrder?.fulfillments?.[0]?.pickup_details?.recipient?.email_address?.trim();

    if (!rawRecipient) {
      log?.warn('notification_skipped_no_email', {
        orderNo: session.orderNo,
        squareOrderId: session.squareOrderId,
        kind,
      });
      return null;
    }

    const fullName =
      opts.recipientFullName?.trim() ||
      currentSqOrder?.fulfillments?.[0]?.pickup_details?.recipient?.display_name?.trim() ||
      session.pickup.recipientName ||
      'Guest';

    const rendered = renderOrderEmail(kind, {
      session,
      customerFullName: fullName,
      locationDisplayName: opts.locationDisplayName,
      locationArea: opts.locationArea,
      directionsUrl: opts.directionsUrl,
      trackingUrl: opts.trackingUrl,
      contactEmail: config.email.replyTo,
    });

    const idempotencyKey = `aom-email-${session.orderNo}-${kind}`;
    const nowIso = new Date().toISOString();
    const record: NotificationRecord = {
      id: `notif:${session.orderNo}:${kind}`,
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      kind,
      status: 'pending',
      provider: config.email.mode,
      idempotencyKey,
      recipientMasked: maskEmail(rawRecipient),
      subject: rendered.subject,
      attempts: existingRecord?.attempts ?? 0,
      createdAt: existingRecord?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    // 3. Strongly consistent leased claim (`claiming:<epochMs>`) on the canonical Square Order.
    //    - If another isolate holds an active lease (< 30s), return `pending` (NEVER falsely mark
    //      `sent`!) so retries succeed if the active isolate crashes before sending.
    //    - If an existing lease is expired (>= 30s) or bare legacy `claiming`, safely take over
    //      the lease and send with the deterministic Resend `Idempotency-Key`.
    const nowMs = opts.nowMs ?? Date.now();
    if (opts.square && currentSqOrder) {
      const existingMeta = currentSqOrder.metadata?.[metaKey];
      if (isClaimLeaseActive(existingMeta, nowMs)) {
        log?.info('notification_claim_active_elsewhere', {
          orderNo: session.orderNo,
          kind,
        });
        await enqueuePendingNotification(kv, {
          orderNo: session.orderNo,
          squareOrderId: session.squareOrderId,
          kind,
          enqueuedAt: new Date(nowMs).toISOString(),
        });
        return record; // status: 'pending'
      }

      try {
        const claimValue = `claiming:${nowMs}`;
        const claimDigest = await sha256Hex(
          `aom-notif-claim:${currentSqOrder.id}:${kind}:${currentSqOrder.version ?? 1}:${nowMs}`,
        );
        currentSqOrder = await opts.square.updateOrder(
          currentSqOrder.id,
          `aom-ncl-${claimDigest.slice(0, 36)}`,
          {
            location_id: currentSqOrder.location_id,
            version: currentSqOrder.version ?? 1,
            metadata: {
              ...(currentSqOrder.metadata ?? {}),
              [metaKey]: claimValue,
            },
          },
        );
      } catch (e) {
        if (e instanceof SquareApiError && (e.status === 409 || e.code === 'VERSION_MISMATCH')) {
          const latest = await opts.square.retrieveOrder(currentSqOrder.id);
          currentSqOrder = latest;
          const latestMeta = latest.metadata?.[metaKey];
          if (latestMeta?.startsWith('sent:')) {
            log?.info('notification_deduplicated_by_square_lock', {
              orderNo: session.orderNo,
              kind,
            });
            record.status = 'sent';
            record.providerMessageId = latestMeta.slice(5);
            record.sentAt = new Date(nowMs).toISOString();
            await saveNotificationRecord(kv, record);
            await dequeuePendingNotification(kv, session.orderNo, kind);
            return record;
          }
          if (isClaimLeaseActive(latestMeta, nowMs)) {
            log?.info('notification_claim_race_pending', {
              orderNo: session.orderNo,
              kind,
            });
            await enqueuePendingNotification(kv, {
              orderNo: session.orderNo,
              squareOrderId: session.squareOrderId,
              kind,
              enqueuedAt: new Date(nowMs).toISOString(),
            });
            return record; // status: 'pending' — never falsely marked 'sent'
          }
        }
        // Other errors: continue and rely on KV + Resend Idempotency-Key
      }
    }

    // Record durable pending outbox entry BEFORE external provider call so any mid-flight Worker
    // crash is recoverable by the pending-outbox sweeper or next webhook retry.
    await enqueuePendingNotification(kv, {
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      kind,
      enqueuedAt: new Date(nowMs).toISOString(),
    });

    // 4. Execute delivery according to configured mode
    if (config.email.mode === 'disabled') {
      record.status = 'skipped';
      record.updatedAt = new Date().toISOString();
      await saveNotificationRecord(kv, record);
      await dequeuePendingNotification(kv, session.orderNo, kind);
      return record;
    }

    if (config.email.mode === 'sandbox_sink') {
      const msgDigest = await sha256Hex(`sbx-msg:${idempotencyKey}`);
      const msgId = `sbx_${msgDigest.slice(0, 16)}`;
      const sentIso = new Date().toISOString();
      record.attempts += 1;
      record.status = 'sent';
      record.providerMessageId = msgId;
      record.sentAt = sentIso;
      record.updatedAt = sentIso;

      const outboxMsg: SandboxOutboxMessage = {
        record,
        from: config.email.from,
        replyTo: config.email.replyTo,
        toMasked: record.recipientMasked,
        rendered,
      };
      memOutbox.set(KEY_OUTBOX(session.orderNo, kind), outboxMsg);
      if (kv) {
        await kv.put(KEY_OUTBOX(session.orderNo, kind), JSON.stringify(outboxMsg), {
          expirationTtl: NOTIF_TTL_SECONDS,
        });
      }
      await recordSandboxEmailPreview(kv, {
        id: `${session.orderNo}:${kind}`,
        category: kind,
        reference: session.orderNo,
        toMasked: record.recipientMasked,
        from: config.email.from,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        provider: 'sandbox_sink',
        sentAt: sentIso,
      });
      await saveNotificationRecord(kv, record);
    } else {
      // EMAIL_MODE === 'resend': send via Resend REST API with provider Idempotency-Key
      // Sandbox safety guard: never send to real external customer addresses during Sandbox testing
      const outboundTo =
        config.square.environment === 'sandbox' && !rawRecipient.toLowerCase().endsWith('@resend.dev')
          ? 'delivered@resend.dev'
          : rawRecipient;

      const maxAttempts = Math.max(1, opts.maxAttempts ?? 2);
      const retryDelayMs = opts.retryDelayMs ?? 150;
      let lastStatus = 0;
      let lastCode = 'unknown_error';
      let lastMsg = 'Failed to send email via Resend.';
      let succeeded = false;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        record.attempts += 1;
        record.updatedAt = new Date().toISOString();
        try {
          const res = await opts.fetch(RESEND_API_URL, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${config.email.resendApiKey}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'Idempotency-Key': idempotencyKey,
            },
            body: JSON.stringify({
              from: config.email.from,
              to: [outboundTo],
              reply_to: config.email.replyTo,
              subject: rendered.subject,
              html: rendered.html,
              text: rendered.text,
              tags: [
                { name: 'category', value: kind },
                { name: 'environment', value: config.square.environment },
              ],
            }),
          });

          const body = (await res.json().catch(() => null)) as {
            id?: string;
            name?: string;
            message?: string;
          } | null;

          if (res.ok && body?.id) {
            const sentIso = new Date().toISOString();
            record.status = 'sent';
            record.providerMessageId = body.id;
            record.sentAt = sentIso;
            record.updatedAt = sentIso;
            delete record.lastErrorCode;
            delete record.lastErrorMessage;
            succeeded = true;
            break;
          }

          lastStatus = res.status;
          lastCode = body?.name ?? `http_${res.status}`;
          lastMsg = body?.message ?? `Resend responded with HTTP ${res.status}`;

          // Do not retry non-retryable 4xx validation/auth errors (except 429 rate limit)
          if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            break;
          }
        } catch (err) {
          lastStatus = 0;
          lastCode = 'network_error';
          lastMsg = (err as Error)?.message || 'Network failure contacting Resend API';
        }

        if (attempt < maxAttempts) {
          await sleep(retryDelayMs * attempt);
        }
      }

      if (!succeeded) {
        record.status = 'failed';
        record.lastErrorCode = lastCode;
        record.lastErrorMessage = lastMsg;
        record.updatedAt = new Date().toISOString();
        await saveNotificationRecord(kv, record);
        await enqueuePendingNotification(kv, {
          orderNo: session.orderNo,
          squareOrderId: session.squareOrderId,
          kind,
          enqueuedAt: record.updatedAt,
          lastErrorCode: lastCode,
        });
        // Release the Square Order claim lease immediately so the next retry doesn't wait 30s
        if (opts.square && currentSqOrder) {
          try {
            const relDigest = await sha256Hex(
              `aom-notif-fail:${currentSqOrder.id}:${kind}:${currentSqOrder.version ?? 1}`,
            );
            await opts.square.updateOrder(currentSqOrder.id, `aom-nfl-${relDigest.slice(0, 36)}`, {
              location_id: currentSqOrder.location_id,
              version: currentSqOrder.version ?? 1,
              metadata: {
                ...(currentSqOrder.metadata ?? {}),
                [metaKey]: `failed:${Date.now()}`,
              },
            });
          } catch {
            /* lease will also auto-expire after CLAIM_LEASE_MS */
          }
        }
        log?.warn('notification_send_failed', {
          orderNo: session.orderNo,
          squareOrderId: session.squareOrderId,
          kind,
          provider: 'resend',
          attempts: record.attempts,
          errorCode: lastCode,
          httpStatus: lastStatus,
        });
        return record;
      }

      await saveNotificationRecord(kv, record);
    }

    // 5. Stamp 'sent:<msgId>' onto the canonical Square Order metadata and clear pending outbox
    await dequeuePendingNotification(kv, session.orderNo, kind);
    if (opts.square && currentSqOrder && record.status === 'sent') {
      try {
        const stampDigest = await sha256Hex(
          `aom-notif-sent:${currentSqOrder.id}:${kind}:${currentSqOrder.version ?? 1}`,
        );
        await opts.square.updateOrder(currentSqOrder.id, `aom-nst-${stampDigest.slice(0, 36)}`, {
          location_id: currentSqOrder.location_id,
          version: currentSqOrder.version ?? 1,
          metadata: {
            ...(currentSqOrder.metadata ?? {}),
            [metaKey]: `sent:${record.providerMessageId ?? 'ok'}`,
          },
        });
      } catch {
        /* KV record is already saved; metadata stamp is best-effort post-send */
      }
    }

    log?.info('notification_sent', {
      orderNo: session.orderNo,
      squareOrderId: session.squareOrderId,
      kind,
      provider: record.provider,
      providerMessageId: record.providerMessageId,
      attempts: record.attempts,
      recipientMasked: record.recipientMasked,
    });

    return record;
  })();

  inflightMap.set(lockKey, work);
  try {
    return await work;
  } finally {
    inflightMap.delete(lockKey);
  }
}

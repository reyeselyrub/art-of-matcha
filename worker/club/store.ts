/**
 * Durable Subscriber, Consent Audit & Suppression Store (Phase 5).
 *
 * Backed by Cloudflare KV (`env.CHECKOUT_STORE`) with write-through isolate memory caching.
 * Subscribers are keyed by SHA-256 of normalized lowercase email (`emailHash`) and unsubscribe
 * tokens are indexed by SHA-256 (`unsubscribeTokenHash`) so raw emails never appear in URLs or
 * public API responses.
 */

import { sha256Hex } from '../checkout/store';
import type { KVNamespaceBinding } from '../env';
import { recordSandboxEmailPreview } from '../notifications/sandboxEmailLog';
import { timingSafeEqual } from '../http/devGuard';
import type {
  ClubSubscriberRecord,
  ClubSummaryStats,
  ClubWelcomeOutboxMessage,
} from './types';

const KEY_SUB = (emailHash: string) => `aom:club:sub:${emailHash}`;
const KEY_UNSUB_MAP = (tokenHash: string) => `aom:club:unsub:${tokenHash}`;
const KEY_INDEX = 'aom:club:index';
const KEY_OUTBOX = (emailHash: string) => `aom:club:outbox:${emailHash}`;

const memSubs = new Map<string, ClubSubscriberRecord>();
const memUnsubToEmailHash = new Map<string, string>();
const memIndex = new Set<string>();
const memOutbox = new Map<string, ClubWelcomeOutboxMessage>();

export function clearClubStore(): void {
  memSubs.clear();
  memUnsubToEmailHash.clear();
  memIndex.clear();
  memOutbox.clear();
}

export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();

export async function hashEmail(email: string): Promise<string> {
  return sha256Hex(`aom-club-email-v1:${normalizeEmail(email)}`);
}

/**
 * Derives an unguessable 256-bit unsubscribe token and its SHA-256 verification hash.
 */
export async function deriveUnsubscribeToken(
  emailHash: string,
  serverSecret: string,
): Promise<{ unsubscribeToken: string; unsubscribeTokenHash: string }> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`aom-club-unsub-v1:${serverSecret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(emailHash));
  const unsubscribeToken = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const unsubscribeTokenHash = await sha256Hex(unsubscribeToken);
  return { unsubscribeToken, unsubscribeTokenHash };
}

export async function verifyUnsubscribeToken(
  suppliedToken: string | null | undefined,
  expectedHash: string | undefined,
): Promise<boolean> {
  if (!suppliedToken || !expectedHash) return false;
  const clean = suppliedToken.trim();
  if (clean.length < 32 || clean.length > 128) return false;
  const actualHash = await sha256Hex(clean);
  return timingSafeEqual(actualHash, expectedHash);
}

export async function loadSubscriber(
  kv: KVNamespaceBinding | undefined,
  emailHash: string,
): Promise<ClubSubscriberRecord | null> {
  const hit = memSubs.get(emailHash);
  if (hit) return hit;
  if (!kv) return null;
  const raw = await kv.get(KEY_SUB(emailHash));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ClubSubscriberRecord;
    memSubs.set(emailHash, parsed);
    memUnsubToEmailHash.set(parsed.unsubscribeTokenHash, emailHash);
    memIndex.add(emailHash);
    return parsed;
  } catch {
    return null;
  }
}

export async function loadSubscriberByUnsubscribeToken(
  kv: KVNamespaceBinding | undefined,
  token: string,
): Promise<ClubSubscriberRecord | null> {
  const tokenHash = await sha256Hex(token.trim());
  let emailHash = memUnsubToEmailHash.get(tokenHash) ?? null;
  if (!emailHash && kv) {
    emailHash = await kv.get(KEY_UNSUB_MAP(tokenHash));
    if (emailHash) memUnsubToEmailHash.set(tokenHash, emailHash);
  }
  if (!emailHash) return null;
  const record = await loadSubscriber(kv, emailHash);
  if (!record) return null;
  if (!timingSafeEqual(tokenHash, record.unsubscribeTokenHash)) return null;
  return record;
}

export async function saveSubscriber(
  kv: KVNamespaceBinding | undefined,
  record: ClubSubscriberRecord,
): Promise<void> {
  memSubs.set(record.emailHash, record);
  memUnsubToEmailHash.set(record.unsubscribeTokenHash, record.emailHash);
  memIndex.add(record.emailHash);

  if (kv) {
    // Load existing durable index before adding so we don't drop entries from other isolates
    const existingIndexRaw = await kv.get(KEY_INDEX);
    if (existingIndexRaw) {
      try {
        for (const h of JSON.parse(existingIndexRaw) as string[]) memIndex.add(h);
      } catch {
        /* ignore */
      }
    }
    await Promise.all([
      kv.put(KEY_SUB(record.emailHash), JSON.stringify(record)),
      kv.put(KEY_UNSUB_MAP(record.unsubscribeTokenHash), record.emailHash),
      kv.put(KEY_INDEX, JSON.stringify([...memIndex])),
    ]);
  }
}

export async function saveClubWelcomeOutbox(
  kv: KVNamespaceBinding | undefined,
  msg: ClubWelcomeOutboxMessage,
): Promise<void> {
  memOutbox.set(msg.emailHash, msg);
  if (kv) {
    await kv.put(KEY_OUTBOX(msg.emailHash), JSON.stringify(msg), {
      expirationTtl: 14 * 24 * 60 * 60,
    });
  }
  await recordSandboxEmailPreview(kv, {
    id: `club:${msg.emailHash}`,
    category: 'club_welcome',
    reference: 'Matcha Club',
    toMasked: msg.emailMasked,
    from: msg.from,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    provider: msg.provider,
    sentAt: msg.sentAt,
  });
}

export async function loadClubWelcomeOutbox(
  kv: KVNamespaceBinding | undefined,
  emailHash: string,
): Promise<ClubWelcomeOutboxMessage | null> {
  const hit = memOutbox.get(emailHash);
  if (hit) return hit;
  if (!kv) return null;
  const raw = await kv.get(KEY_OUTBOX(emailHash));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ClubWelcomeOutboxMessage;
    memOutbox.set(emailHash, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function getClubSummaryStats(
  kv: KVNamespaceBinding | undefined,
): Promise<ClubSummaryStats> {
  if (kv) {
    const raw = await kv.get(KEY_INDEX);
    if (raw) {
      try {
        for (const h of JSON.parse(raw) as string[]) memIndex.add(h);
      } catch {
        /* ignore */
      }
    }
  }

  let activeSubscribers = 0;
  let unsubscribedCount = 0;
  let squareSyncedCount = 0;

  for (const h of memIndex) {
    const rec = await loadSubscriber(kv, h);
    if (!rec) continue;
    if (rec.status === 'subscribed') activeSubscribers++;
    else unsubscribedCount++;
    if (rec.squareCustomerId) squareSyncedCount++;
  }

  return {
    totalRecords: activeSubscribers + unsubscribedCount,
    activeSubscribers,
    unsubscribedCount,
    squareSyncedCount,
  };
}

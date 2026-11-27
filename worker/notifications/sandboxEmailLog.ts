/**
 * Unified Sandbox Email Preview Log (Development / Sandbox Sink ONLY).
 *
 * Captures rendered HTML + plain-text previews for all transactional and club emails
 * (Order Confirmed, Order Ready for Pickup, Reservation Confirmed/Updated/Cancelled,
 * Matcha Club Welcome) so the café owner can visually inspect every customer notification
 * inside the protected `/staff` Email Previews tab without emailing real customers.
 */

import type { KVNamespaceBinding } from '../env';

export type SandboxEmailCategory =
  | 'order_confirmed'
  | 'order_ready'
  | 'reservation_confirmed'
  | 'reservation_updated'
  | 'reservation_cancelled'
  | 'reservation_reminder'
  | 'club_welcome';

export interface SandboxEmailPreview {
  id: string;
  category: SandboxEmailCategory;
  reference: string;
  toMasked: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  provider: string;
  sentAt: string;
}

const KV_KEY = 'aom:sandbox:email_previews_v1';
const MAX_ENTRIES = 30;
const TTL_SECONDS = 14 * 24 * 60 * 60;

let memPreviews: SandboxEmailPreview[] = [];

export function clearSandboxEmailLog(): void {
  memPreviews = [];
}

export async function recordSandboxEmailPreview(
  kv: KVNamespaceBinding | undefined,
  entry: SandboxEmailPreview,
): Promise<void> {
  const existing = await listSandboxEmailPreviews(kv);
  const next = [entry, ...existing.filter((x) => x.id !== entry.id)].slice(0, MAX_ENTRIES);
  memPreviews = next;
  if (kv) {
    try {
      await kv.put(KV_KEY, JSON.stringify(next), { expirationTtl: TTL_SECONDS });
    } catch {
      /* non-fatal preview log failure */
    }
  }
}

export async function listSandboxEmailPreviews(
  kv: KVNamespaceBinding | undefined,
): Promise<SandboxEmailPreview[]> {
  if (kv) {
    try {
      const raw = await kv.get(KV_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SandboxEmailPreview[];
        if (Array.isArray(parsed)) {
          memPreviews = parsed;
          return parsed;
        }
      }
    } catch {
      /* fall through to mem */
    }
  }
  return [...memPreviews];
}

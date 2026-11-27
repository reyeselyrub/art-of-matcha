import type {
  CreateReservationResponse,
  ReservationRecord,
} from '../../worker/reservations/types';
import { createStore, useStore } from '../lib/createStore';

/**
 * Frontend Public Portfolio Demo Mode store & isolated browser-session reservation sandbox.
 *
 * Activated automatically when either:
 *   1. Built with `VITE_PUBLIC_DEMO_MODE=true` (`npm run build:demo`), OR
 *   2. Runtime `GET /api/health` reports `publicDemoMode: true` (Cloudflare `env.demo` Worker).
 *
 * Guarantees zero side effects on shared backend state: demo reservations live strictly
 * in the visitor's own `sessionStorage` and vanish when the browser session closes.
 */

export interface DemoModeState {
  active: boolean;
  checked: boolean;
}

const BUILD_DEMO =
  typeof import.meta !== 'undefined' &&
  String((import.meta as { env?: Record<string, string> }).env?.VITE_PUBLIC_DEMO_MODE ?? '').toLowerCase() === 'true';

export const demoModeStore = createStore<DemoModeState>({
  active: BUILD_DEMO,
  checked: false,
});

let inflight: Promise<void> | null = null;

export function setPublicDemoMode(active: boolean): void {
  demoModeStore.set({ active, checked: true });
}

export function resetDemoModeForTest(): void {
  inflight = null;
  demoModeStore.set({ active: BUILD_DEMO, checked: false });
}

export async function detectDemoMode(fetchFn: typeof fetch = fetch): Promise<void> {
  if (demoModeStore.get().checked) return;
  if (inflight) return inflight;
  const task = (async () => {
    try {
      const res = await fetchFn('/api/health', { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { publicDemoMode?: boolean } | null;
        // Backend /api/health is authoritative: a live Worker reporting publicDemoMode: false
        // always overrides any stale frontend build flag.
        demoModeStore.set({ active: body?.publicDemoMode === true, checked: true });
        return;
      }
    } catch {
      // Failed /api/health request must NEVER activate demo mode; keep build flag (false in production).
    }
    demoModeStore.set((s) => ({ active: s.active, checked: true }));
  })();
  inflight = task;
  void task.finally(() => {
    if (inflight === task) inflight = null;
  });
  return task;
}

export function usePublicDemoMode(): boolean {
  return useStore(demoModeStore, (s) => s.active);
}

export function useDemoModeStatus(): DemoModeState {
  return useStore(demoModeStore, (s) => s);
}

/* ------------------------------------------------------------------ */
/* Browser-session-only reservation storage for PUBLIC_DEMO_MODE      */
/* ------------------------------------------------------------------ */

const DEMO_RES_KEY = 'aom_demo_reservations_v1';

interface StoredDemoReservation {
  reservation: ReservationRecord;
  manageToken: string;
}

function readAllDemoReservations(): Record<string, StoredDemoReservation> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(DEMO_RES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredDemoReservation>) : {};
  } catch {
    return {};
  }
}

function writeAllDemoReservations(map: Record<string, StoredDemoReservation>): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(DEMO_RES_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function createSessionDemoReservation(input: {
  locationId: string;
  locationName: string;
  date: string;
  startsAt: string;
  endsAt: string;
  localTime?: string;
  durationMinutes: number;
  timezone: string;
  partySize: number;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  specialRequests?: string;
}): CreateReservationResponse {
  const code = Math.random().toString(36).slice(2, 8).toUpperCase();
  const datePart = input.date.replace(/-/g, '').slice(2);
  const locPart = input.locationId.toUpperCase().slice(0, 5);
  const reference = `RES-DEMO-${locPart}-${datePart}-${code}`;
  const manageToken = `demo-session-${code.toLowerCase()}`;
  const nowIso = new Date().toISOString();
  const tableLabel =
    input.partySize <= 2
      ? 'Window Table 2 (Demo)'
      : input.partySize <= 4
        ? 'Blush Booth 5 (Demo)'
        : 'Matcha Salon Table 8 (Demo)';
  const localTime =
    input.localTime ||
    new Intl.DateTimeFormat('en-US', {
      timeZone: input.timezone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(input.startsAt));

  const reservation: ReservationRecord = {
    reference,
    locationId: input.locationId,
    locationName: input.locationName,
    status: 'confirmed',
    date: input.date,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    localTime,
    durationMinutes: input.durationMinutes,
    turnoverBufferMinutes: 15,
    timezone: input.timezone,
    partySize: input.partySize,
    tableId: 'demo-table',
    tableLabel,
    guestName: input.guestName.trim(),
    guestEmail: input.guestEmail.trim(),
    guestPhone: input.guestPhone.trim(),
    ...(input.specialRequests?.trim() ? { specialRequests: input.specialRequests.trim() } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    isPlaceholderConfig: true,
  };

  const all = readAllDemoReservations();
  all[reference] = { reservation, manageToken };
  writeAllDemoReservations(all);

  return {
    ok: true,
    reservation,
    accessToken: manageToken,
    manageUrl: `/reservation/${reference}?token=${encodeURIComponent(manageToken)}`,
    replayed: false,
    emailStatus: 'skipped',
  };
}

export function loadSessionDemoReservation(reference: string): ReservationRecord | null {
  const entry = readAllDemoReservations()[reference];
  return entry?.reservation ?? null;
}

export function listSessionDemoReservations(): ReservationRecord[] {
  return Object.values(readAllDemoReservations())
    .map((entry) => entry?.reservation)
    .filter((r): r is ReservationRecord => Boolean(r && typeof r.reference === 'string'))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export function updateSessionDemoReservation(
  reference: string,
  patch: Partial<Pick<ReservationRecord, 'date' | 'startsAt' | 'endsAt' | 'partySize' | 'specialRequests' | 'status' | 'durationMinutes'>>,
): ReservationRecord | null {
  const all = readAllDemoReservations();
  const entry = all[reference];
  if (!entry) return null;
  const updated: ReservationRecord = {
    ...entry.reservation,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  all[reference] = { ...entry, reservation: updated };
  writeAllDemoReservations(all);
  return updated;
}

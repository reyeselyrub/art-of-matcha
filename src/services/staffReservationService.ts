/**
 * Frontend API client for the Protected Staff Reservation Dashboard (/staff).
 *
 * Security:
 *   - NEVER stores or transmits STAFF_API_TOKEN or any backend secret in frontend JavaScript.
 *   - Relies strictly on same-origin Cloudflare Access JWT cookies/headers (`CF_Authorization` /
 *     `Cf-Access-Jwt-Assertion`) in production, or HttpOnly dev preview cookies in local dev.
 */

import type {
  BlockedDateEntry,
  ReservationAuditEntry,
  ReservationRecord,
  ReservationStatus,
  TableInventoryItem,
  WeeklyReservationHours,
} from '../../worker/reservations/types';
import type {
  AuthenticatedStaffActor,
  StaffRole,
} from '../../worker/staff/auth';

export type {
  AuthenticatedStaffActor,
  BlockedDateEntry,
  ReservationAuditEntry,
  ReservationRecord,
  ReservationStatus,
  StaffRole,
  TableInventoryItem,
  WeeklyReservationHours,
};

export class StaffApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly devPreviewAvailable = false,
  ) {
    super(message);
    this.name = 'StaffApiError';
  }
}

async function staffRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new StaffApiError(0, 'network_error', 'Unable to reach the server. Please check your connection.');
  }

  interface StaffErrorEnvelope {
    error?: {
      code?: string;
      message?: string;
      devPreviewAvailable?: boolean;
      details?: { devPreviewAvailable?: boolean };
    };
  }

  let data: StaffErrorEnvelope | null = null;
  try {
    data = (await res.json()) as StaffErrorEnvelope;
  } catch {
    /* non-JSON response */
  }

  if (!res.ok) {
    const err = data?.error;
    throw new StaffApiError(
      res.status,
      err?.code ?? 'staff_error',
      err?.message ?? 'Request failed.',
      Boolean(err?.devPreviewAvailable ?? err?.details?.devPreviewAvailable),
    );
  }

  return data as unknown as T;
}

export interface StaffMeResponse {
  ok: true;
  actor: AuthenticatedStaffActor;
  environment: 'development' | 'production';
  accessConfigured: boolean;
  devPreviewAvailable: boolean;
}

export function fetchStaffMe(): Promise<StaffMeResponse> {
  return staffRequest('/api/staff/me');
}

/** Local development preview helper ONLY (server returns 404 in production). */
export function devPreviewSignIn(role: StaffRole, email?: string): Promise<{ ok: true }> {
  return staffRequest('/api/staff/dev-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, ...(email ? { email } : {}) }),
  });
}

export function devPreviewSignOut(): Promise<{ ok: true }> {
  return staffRequest('/api/staff/dev-logout', { method: 'POST' });
}

export interface StaffReservationListResponse {
  ok: true;
  locationId: string;
  reservations: ReservationRecord[];
  blockedDates: BlockedDateEntry[];
  tables: TableInventoryItem[];
  weeklyHours: WeeklyReservationHours;
  businessHours?: WeeklyReservationHours;
  lastSeatingMinutesBeforeClose?: number;
}

export function fetchStaffReservations(opts: {
  locationId: string;
  date?: string;
  from?: string;
  to?: string;
  status?: string;
}): Promise<StaffReservationListResponse> {
  const qs = new URLSearchParams({ locationId: opts.locationId });
  if (opts.date) qs.set('date', opts.date);
  if (opts.from) qs.set('from', opts.from);
  if (opts.to) qs.set('to', opts.to);
  if (opts.status && opts.status !== 'all') qs.set('status', opts.status);
  return staffRequest(`/api/staff/reservations?${qs.toString()}`);
}

export function updateStaffReservationStatus(
  reference: string,
  status: ReservationStatus,
  reason?: string,
): Promise<{ ok: true; reservation: ReservationRecord; emailStatus: string }> {
  return staffRequest(`/api/staff/reservations/${encodeURIComponent(reference)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
  });
}

export function addStaffBlockedDate(
  locationId: string,
  date: string,
  reason?: string,
): Promise<{ ok: true; blockedDates: BlockedDateEntry[] }> {
  return staffRequest(`/api/staff/reservations/${encodeURIComponent(locationId)}/blocked-dates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date, ...(reason ? { reason } : {}) }),
  });
}

export function removeStaffBlockedDate(
  locationId: string,
  date: string,
): Promise<{ ok: true; blockedDates: BlockedDateEntry[] }> {
  return staffRequest(
    `/api/staff/reservations/${encodeURIComponent(locationId)}/blocked-dates/${encodeURIComponent(date)}`,
    { method: 'DELETE' },
  );
}

export function updateStaffLocationSettings(
  locationId: string,
  payload: {
    tables?: TableInventoryItem[];
    weeklyHours?: WeeklyReservationHours;
    lastSeatingMinutesBeforeClose?: number;
  },
): Promise<{
  ok: true;
  tables: TableInventoryItem[];
  weeklyHours: WeeklyReservationHours;
  businessHours?: WeeklyReservationHours;
  lastSeatingMinutesBeforeClose?: number;
}> {
  return staffRequest(`/api/staff/reservations/${encodeURIComponent(locationId)}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function buildStaffReservationsExportUrl(opts: {
  locationId: string;
  format: 'csv' | 'json';
  date?: string;
  from?: string;
  to?: string;
  status?: string;
  sort?: 'asc' | 'desc';
  auditFormat?: string;
}): string {
  const qs = new URLSearchParams({
    locationId: opts.locationId,
    format: opts.format,
  });
  if (opts.date) qs.set('date', opts.date);
  if (opts.from) qs.set('from', opts.from);
  if (opts.to) qs.set('to', opts.to);
  if (opts.status && opts.status !== 'all') qs.set('status', opts.status);
  if (opts.sort) qs.set('sort', opts.sort);
  if (opts.auditFormat) qs.set('auditFormat', opts.auditFormat);
  return `/api/staff/reservations/export?${qs.toString()}`;
}

export function fetchStaffReservationsExportData(opts: {
  locationId: string;
  date?: string;
  from?: string;
  to?: string;
  status?: string;
  sort?: 'asc' | 'desc';
  auditFormat?: string;
}): Promise<{
  exportedAt: string;
  locationId: string;
  reservationCount: number;
  reservations: ReservationRecord[];
}> {
  return staffRequest(
    buildStaffReservationsExportUrl({
      ...opts,
      format: 'json',
      auditFormat: opts.auditFormat ?? 'xlsx',
    }),
  );
}

export function fetchStaffAuditLog(
  locationId: string,
  limit = 50,
): Promise<{ ok: true; locationId: string; entries: ReservationAuditEntry[] }> {
  const qs = new URLSearchParams({ locationId, limit: String(limit) });
  return staffRequest(`/api/staff/reservations/audit?${qs.toString()}`);
}

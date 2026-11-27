/**
 * Frontend client for Phase 6 Table Reservations API.
 *
 * Never fabricates availability locally — all slots and confirmations come directly from
 * the transactional Cloudflare Durable Object SQLite backend.
 */

import type {
  CreateReservationRequest,
  CreateReservationResponse,
  GetReservationResponse,
  ModifyReservationRequest,
  PublicReservationLocationSummary,
  ReservationAvailabilityResponse,
  ReservationRecord,
} from '../../worker/reservations/types';

export type {
  CreateReservationRequest,
  CreateReservationResponse,
  GetReservationResponse,
  ModifyReservationRequest,
  PublicReservationLocationSummary,
  ReservationAvailabilityResponse,
  ReservationRecord,
};

export class ReservationApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ReservationApiError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ReservationApiError(
      0,
      'network_error',
      'Unable to reach the reservation server right now. Please try again in a moment.',
    );
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ReservationApiError(
      res.status,
      err?.code ?? (res.status === 429 ? 'rate_limited' : 'reservation_error'),
      err?.message ??
        (res.status === 429
          ? 'Too many reservation requests. Please wait a few minutes and try again.'
          : 'Could not complete your reservation request right now.'),
    );
  }

  return data as T;
}

const RES_LOCATIONS_TTL_MS = 60_000;
let cachedResLocations: {
  data: { ok: true; mode: string; locations: PublicReservationLocationSummary[] };
  expiresAt: number;
} | null = null;
let inflightResLocations: Promise<{
  ok: true;
  mode: string;
  locations: PublicReservationLocationSummary[];
}> | null = null;

export async function fetchReservationLocations(): Promise<{
  ok: true;
  mode: string;
  locations: PublicReservationLocationSummary[];
}> {
  const now = Date.now();
  if (cachedResLocations && now < cachedResLocations.expiresAt) {
    return cachedResLocations.data;
  }
  if (inflightResLocations) return inflightResLocations;

  inflightResLocations = requestJson<{
    ok: true;
    mode: string;
    locations: PublicReservationLocationSummary[];
  }>('/api/reservations/locations')
    .then((data) => {
      cachedResLocations = { data, expiresAt: Date.now() + RES_LOCATIONS_TTL_MS };
      return data;
    })
    .finally(() => {
      inflightResLocations = null;
    });

  return inflightResLocations;
}

export async function fetchReservationAvailability(
  locationId: string,
  date: string,
  partySize: number,
): Promise<ReservationAvailabilityResponse> {
  const qs = new URLSearchParams({
    locationId,
    date,
    partySize: String(partySize),
  });
  return requestJson(`/api/reservations/availability?${qs.toString()}`);
}

export async function createReservationApi(
  payload: CreateReservationRequest,
  idempotencyKey: string,
): Promise<CreateReservationResponse> {
  return requestJson('/api/reservations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
}

export async function fetchReservation(
  reference: string,
  token: string,
): Promise<GetReservationResponse> {
  return requestJson(`/api/reservations/${encodeURIComponent(reference)}`, {
    headers: { 'X-Reservation-Token': token },
  });
}

export async function modifyReservationApi(
  reference: string,
  token: string,
  patch: ModifyReservationRequest,
): Promise<{ ok: true; reservation: ReservationRecord; emailStatus: string }> {
  return requestJson(`/api/reservations/${encodeURIComponent(reference)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-Reservation-Token': token,
    },
    body: JSON.stringify(patch),
  });
}

export async function cancelReservationApi(
  reference: string,
  token: string,
  reason?: string,
): Promise<{ ok: true; alreadyCancelled: boolean; reservation: ReservationRecord }> {
  return requestJson(`/api/reservations/${encodeURIComponent(reference)}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Reservation-Token': token,
    },
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

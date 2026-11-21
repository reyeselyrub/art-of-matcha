/**
 * Table reservations — PLANNED. Interface only; no endpoint exists.
 *
 * Options to decide later: Square Appointments/Bookings API, a third-party booking tool, or a
 * simple request-and-confirm flow (which would be the first feature to justify storage, e.g.
 * Cloudflare D1). Locations come from src/data/content.ts (The Blush House, The Greenhouse).
 *
 * Planned endpoints:
 *   GET  /api/reservations/availability?location=&date=
 *   POST /api/reservations
 */

export interface ReservationRequest {
  locationId: string;
  /** ISO date-time of the requested slot. */
  startsAt: string;
  partySize: number;
  name: string;
  email: string;
  phone?: string;
  notes?: string;
}

export interface ReservationService {
  availability(locationId: string, date: string): Promise<{ startsAt: string; available: boolean }[]>;
  request(reservation: ReservationRequest, idempotencyKey: string): Promise<{ reference: string; status: 'requested' | 'confirmed' }>;
}

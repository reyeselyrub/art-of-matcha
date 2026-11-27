/**
 * Table Reservations Domain Types (Phase 6).
 *
 * Shared between the Cloudflare Worker backend (SQLite Durable Object ledger) and the React UI.
 */

export type ReservationStatus =
  | 'confirmed'
  | 'seated'
  | 'completed'
  | 'cancelled'
  | 'no_show';

export type ReservationNotificationKind =
  | 'reservation_confirmed'
  | 'reservation_updated'
  | 'reservation_cancelled'
  | 'reservation_reminder';

export interface TableInventoryItem {
  id: string;
  label: string;
  minSeats: number;
  maxSeats: number;
  active: boolean;
}

export interface DayHoursWindow {
  /** 24-hour local time, e.g. "09:00". */
  open: string;
  /** 24-hour local time, e.g. "19:00". */
  close: string;
}

/** 0 = Sunday .. 6 = Saturday; null = closed that day of week. */
export type WeeklyReservationHours = Record<number, DayHoursWindow | null>;

export interface ExternalProviderConfig {
  providerName: string;
  bookingUrl: string;
}

export interface ReservationLocationPolicy {
  locationId: string;
  displayName: string;
  /** True only if this café is actually operational and taking reservations. */
  operational: boolean;
  /**
   * True for Sandbox development defaults.
   * HARD-BLOCKED in production (`APP_ENV=production`) until replaced by owner-approved settings.
   */
  isPlaceholderConfig: boolean;
  mode: 'custom_do' | 'external_provider';
  externalProvider?: ExternalProviderConfig;
  address: string;
  contactEmail: string;
  contactPhone: string;
  /** IANA timezone identifier, e.g. "America/Chicago". */
  timezone: string;
  slotIntervalMinutes: number;
  /** Seating duration for standard parties (1–4). */
  standardDurationMinutes: number;
  /** Seating duration for larger parties (5+). */
  largePartyDurationMinutes: number;
  /** Reset / cleaning buffer appended after seating ends before next party. */
  turnoverBufferMinutes: number;
  /** Minimum minutes ahead of now required to book online. */
  minAdvanceMinutes: number;
  /** Maximum days ahead customers can book online. */
  maxAdvanceDays: number;
  /** Minutes before seating start when guest self-service cancel/modify closes. */
  cancellationCutoffMinutes: number;
  /** Grace period (minutes) a table is held after scheduled arrival before release. */
  lateArrivalGraceMinutes: number;
  /** Last seating must begin at least this many minutes before closing time. */
  lastSeatingMinutesBeforeClose: number;
  minPartySize: number;
  maxPartySize: number;
  weeklyHours: WeeklyReservationHours;
  /** Optional business opening hours (distinct from reservation booking window). */
  businessHours?: WeeklyReservationHours;
  /** Closed calendar dates in YYYY-MM-DD (café local timezone). */
  closedDates: string[];
  /** Optional owner-configurable reasons for closedDates (e.g. { "2026-11-26": "Closed for Thanksgiving." }). */
  closedDateReasons?: Record<string, string>;
  tables: TableInventoryItem[];
}

export interface PublicReservationLocationSummary {
  locationId: string;
  displayName: string;
  operational: boolean;
  isPlaceholderConfig: boolean;
  mode: 'custom_do' | 'external_provider';
  externalProvider?: ExternalProviderConfig;
  address: string;
  timezone: string;
  minPartySize: number;
  maxPartySize: number;
  maxAdvanceDays: number;
  cancellationCutoffMinutes: number;
  lateArrivalGraceMinutes: number;
  unavailableReason?: string;
}

export interface ReservationSlot {
  /** ISO-8601 UTC timestamp of seating start. */
  startsAt: string;
  /** ISO-8601 UTC timestamp of seating end. */
  endsAt: string;
  /** Formatted local wall-clock time, e.g. "2:30 PM". */
  localTime: string;
  durationMinutes: number;
  available: boolean;
  remainingTables: number;
  /** Specific customer-friendly reason when available is false (e.g. all suitable tables booked). */
  unavailableReason?: string;
}

export interface ReservationDayScheduleInfo {
  /** Café walk-in / business opening hours for the selected day, e.g. "8:00 AM–7:00 PM". */
  cafeHoursLabel?: string;
  /** Reservation booking window for the selected day, e.g. "9:00 AM–6:00 PM". */
  reservationHoursLabel?: string;
  /** Time reservations end on this day, e.g. "6:00 PM". */
  reservationCloseTime?: string;
  /** Time café closes on this day, e.g. "7:00 PM". */
  cafeCloseTime?: string;
  /** Last allowed reservation start time for this party size, e.g. "4:30 PM". */
  lastSeatingTime?: string;
  durationMinutes: number;
  turnoverBufferMinutes: number;
  /** Plain-language explanation of booking hours, last seating, and duration for guests. */
  policyNote?: string;
}

export interface ReservationAvailabilityResponse {
  ok: true;
  locationId: string;
  displayName: string;
  date: string;
  timezone: string;
  partySize: number;
  isPlaceholderConfig: boolean;
  closed: boolean;
  closedReason?: string;
  schedule?: ReservationDayScheduleInfo;
  slots: ReservationSlot[];
}

export interface CreateReservationRequest {
  locationId: string;
  /** YYYY-MM-DD in café local timezone. */
  date: string;
  /** ISO-8601 UTC timestamp matching an available slot's `startsAt`. */
  startsAt: string;
  partySize: number;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  specialRequests?: string;
  idempotencyKey?: string;
  /** Hidden honeypot field — must remain empty. */
  website?: string;
}

export interface ModifyReservationRequest {
  date?: string;
  startsAt?: string;
  partySize?: number;
  specialRequests?: string;
}

export interface CancelReservationRequest {
  reason?: string;
}

export interface ReservationRecord {
  reference: string;
  locationId: string;
  locationName: string;
  timezone: string;
  date: string;
  startsAt: string;
  endsAt: string;
  localTime: string;
  durationMinutes: number;
  turnoverBufferMinutes: number;
  partySize: number;
  tableId: string;
  tableLabel: string;
  status: ReservationStatus;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  specialRequests?: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string;
  cancelReason?: string;
  isPlaceholderConfig: boolean;
}

export interface CreateReservationResponse {
  ok: true;
  replayed: boolean;
  reservation: ReservationRecord;
  /** Returned only on initial creation so the guest can bookmark/manage their reservation. */
  accessToken?: string;
  manageUrl?: string;
  emailStatus: 'sent' | 'skipped' | 'failed';
  emailProvider?: 'sandbox_sink' | 'resend' | 'disabled';
}

export interface GetReservationResponse {
  ok: true;
  reservation: ReservationRecord;
  canModifyOrCancel: boolean;
  cancellationCutoffMinutes: number;
}

export interface BlockedDateEntry {
  date: string;
  reason?: string;
  createdAt: string;
}

export interface ReservationAuditEntry {
  id: number;
  occurredAt: string;
  actorEmail: string;
  actorRole: 'owner' | 'manager' | 'shift_lead' | 'host' | 'barista';
  action:
    | 'status_changed'
    | 'date_blocked'
    | 'date_unblocked'
    | 'settings_updated'
    | 'data_exported';
  targetReference?: string;
  summary: string;
}

export interface ReservationOutboxMessage {
  reference: string;
  kind: ReservationNotificationKind;
  toMasked: string;
  from: string;
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  provider: 'sandbox_sink' | 'resend';
  providerMessageId: string;
  idempotencyKey: string;
  sentAt: string;
}

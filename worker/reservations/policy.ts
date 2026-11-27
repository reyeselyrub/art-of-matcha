/**
 * Table Reservation Policies, Timezone Scheduling & Owner Configuration Lock (Phase 6).
 *
 * CRITICAL PRODUCTION SAFETY:
 *   The website currently references two placeholder concept locations ("The Blush House" and
 *   "The Greenhouse"). We NEVER invent live café addresses, table counts, or hours for production.
 *   Default Sandbox policies carry `isPlaceholderConfig: true` and are HARD-BLOCKED in production
 *   (`APP_ENV=production`) unless replaced via `RESERVATION_POLICIES_JSON` with business-owner
 *   approved location data (`isPlaceholderConfig: false`) or an approved external booking provider.
 */

import type { AppConfig } from '../env';
import type {
  DayHoursWindow,
  PublicReservationLocationSummary,
  ReservationDayScheduleInfo,
  ReservationLocationPolicy,
  TableInventoryItem,
  WeeklyReservationHours,
} from './types';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ReservationPolicyError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ReservationPolicyError';
  }
}

/**
 * Development-only Sandbox placeholder policies so the full transactional booking engine,
 * multi-location isolation, turnover buffers, and concurrency locking can be tested safely.
 * NEVER activated in production.
 */
export function buildDefaultSandboxReservationPolicies(
  contactEmail = 'hello@artofmatcha.example',
): ReservationLocationPolicy[] {
  // The Blush House — Café business hours (Mon–Fri 7:00–18:00, Sat–Sun 8:00–19:00)
  const blushBusinessHours: WeeklyReservationHours = {
    0: { open: '08:00', close: '19:00' }, // Sun
    1: { open: '07:00', close: '18:00' }, // Mon
    2: { open: '07:00', close: '18:00' }, // Tue
    3: { open: '07:00', close: '18:00' }, // Wed
    4: { open: '07:00', close: '18:00' }, // Thu
    5: { open: '07:00', close: '18:00' }, // Fri
    6: { open: '08:00', close: '19:00' }, // Sat
  };

  // The Blush House — Reservation booking hours (Mon–Fri 9:00–17:00, Sat–Sun 9:00–18:00)
  const blushHours: WeeklyReservationHours = {
    0: { open: '09:00', close: '18:00' }, // Sun
    1: { open: '09:00', close: '17:00' }, // Mon
    2: { open: '09:00', close: '17:00' }, // Tue
    3: { open: '09:00', close: '17:00' }, // Wed
    4: { open: '09:00', close: '17:00' }, // Thu
    5: { open: '09:00', close: '17:00' }, // Fri
    6: { open: '09:00', close: '18:00' }, // Sat
  };

  // The Greenhouse — Café business hours (Mon–Fri 7:30–17:30, Sat–Sun 8:00–18:00)
  const greenhouseBusinessHours: WeeklyReservationHours = {
    0: { open: '08:00', close: '18:00' }, // Sun
    1: { open: '07:30', close: '17:30' }, // Mon
    2: { open: '07:30', close: '17:30' }, // Tue
    3: { open: '07:30', close: '17:30' }, // Wed
    4: { open: '07:30', close: '17:30' }, // Thu
    5: { open: '07:30', close: '17:30' }, // Fri
    6: { open: '08:00', close: '18:00' }, // Sat
  };

  // The Greenhouse — Reservation booking hours (Mon–Fri 9:00–16:30, Sat–Sun 9:00–17:00)
  const greenhouseHours: WeeklyReservationHours = {
    0: { open: '09:00', close: '17:00' }, // Sun
    1: { open: '09:00', close: '16:30' }, // Mon
    2: { open: '09:00', close: '16:30' }, // Tue
    3: { open: '09:00', close: '16:30' }, // Wed
    4: { open: '09:00', close: '16:30' }, // Thu
    5: { open: '09:00', close: '16:30' }, // Fri
    6: { open: '09:00', close: '17:00' }, // Sat
  };

  const defaultHolidayReasons: Record<string, string> = {
    '2026-11-26': 'Closed for Thanksgiving.',
    '2026-12-25': 'Closed for Christmas.',
  };

  return [
    {
      locationId: 'blush',
      displayName: 'The Blush House',
      operational: true,
      isPlaceholderConfig: true,
      mode: 'custom_do',
      address: 'Demo Location — Fictional Blossom District, Dallas, TX (No real street address)',
      contactEmail,
      contactPhone: '(Demo location)',
      timezone: 'America/Chicago',
      slotIntervalMinutes: 30,
      standardDurationMinutes: 60, // Parties of 1–2
      largePartyDurationMinutes: 90, // Parties of 3–6
      turnoverBufferMinutes: 15,
      minAdvanceMinutes: 30,
      maxAdvanceDays: 30,
      cancellationCutoffMinutes: 120,
      lateArrivalGraceMinutes: 15,
      lastSeatingMinutesBeforeClose: 60,
      minPartySize: 1,
      maxPartySize: 6,
      weeklyHours: blushHours,
      businessHours: blushBusinessHours,
      closedDates: ['2026-11-26', '2026-12-25'], // Thanksgiving Day & Christmas Day
      closedDateReasons: { ...defaultHolidayReasons },
      // 8 tables · 26 seats (4×2-top, 3×4-top, 1×6-top)
      tables: [
        { id: 'blush-t1', label: 'Window Table 1', minSeats: 1, maxSeats: 2, active: true },
        { id: 'blush-t2', label: 'Window Table 2', minSeats: 1, maxSeats: 2, active: true },
        { id: 'blush-t3', label: 'Blush Corner 3', minSeats: 1, maxSeats: 2, active: true },
        { id: 'blush-t4', label: 'Blush Corner 4', minSeats: 1, maxSeats: 2, active: true },
        { id: 'blush-t5', label: 'Blush Booth 5', minSeats: 2, maxSeats: 4, active: true },
        { id: 'blush-t6', label: 'Blush Booth 6', minSeats: 2, maxSeats: 4, active: true },
        { id: 'blush-t7', label: 'Floral Table 7', minSeats: 2, maxSeats: 4, active: true },
        { id: 'blush-t8', label: 'Matcha Salon Table 8', minSeats: 4, maxSeats: 6, active: true },
      ],
    },
    {
      locationId: 'greenhouse',
      displayName: 'The Greenhouse',
      operational: true,
      isPlaceholderConfig: true,
      mode: 'custom_do',
      address: 'Demo Location — Fictional Garden District, Dallas, TX (No real street address)',
      contactEmail,
      contactPhone: '(Demo location)',
      timezone: 'America/Chicago',
      slotIntervalMinutes: 30,
      standardDurationMinutes: 60, // Parties of 1–2
      largePartyDurationMinutes: 90, // Parties of 3–6
      turnoverBufferMinutes: 15,
      minAdvanceMinutes: 30,
      maxAdvanceDays: 30,
      cancellationCutoffMinutes: 120,
      lateArrivalGraceMinutes: 15,
      lastSeatingMinutesBeforeClose: 60,
      minPartySize: 1,
      maxPartySize: 6,
      weeklyHours: greenhouseHours,
      businessHours: greenhouseBusinessHours,
      closedDates: ['2026-11-26', '2026-12-25'], // Thanksgiving Day & Christmas Day
      closedDateReasons: { ...defaultHolidayReasons },
      // 7 tables · 24 seats (3×2-top, 3×4-top, 1×6-top)
      tables: [
        { id: 'gh-t1', label: 'Fern Nook 1', minSeats: 1, maxSeats: 2, active: true },
        { id: 'gh-t2', label: 'Fern Nook 2', minSeats: 1, maxSeats: 2, active: true },
        { id: 'gh-t3', label: 'Glass Alcove 3', minSeats: 1, maxSeats: 2, active: true },
        { id: 'gh-t4', label: 'Sunroom Table 4', minSeats: 2, maxSeats: 4, active: true },
        { id: 'gh-t5', label: 'Sunroom Table 5', minSeats: 2, maxSeats: 4, active: true },
        { id: 'gh-t6', label: 'Botanical Table 6', minSeats: 2, maxSeats: 4, active: true },
        { id: 'gh-t7', label: 'Conservatory Table 7', minSeats: 4, maxSeats: 6, active: true },
      ],
    },
  ];
}

/**
 * Loads effective reservation policies from `RESERVATION_POLICIES_JSON` (if provided)
 * or falls back to Sandbox placeholder defaults.
 */
export function loadReservationPolicies(config: AppConfig): ReservationLocationPolicy[] {
  const rawJson = config.reservations.policiesJson;
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((entry: Partial<ReservationLocationPolicy>) => ({
          locationId: String(entry.locationId ?? 'blush'),
          displayName: String(entry.displayName ?? entry.locationId ?? 'Art of Matcha'),
          operational: Boolean(entry.operational),
          isPlaceholderConfig: entry.isPlaceholderConfig !== false,
          mode:
            entry.mode === 'external_provider' || config.reservations.mode === 'external_provider'
              ? 'external_provider'
              : 'custom_do',
          ...(entry.externalProvider ? { externalProvider: entry.externalProvider } : {}),
          address: String(entry.address ?? 'Address pending owner confirmation'),
          contactEmail: String(entry.contactEmail ?? config.email.replyTo),
          contactPhone: String(entry.contactPhone ?? ''),
          timezone: String(entry.timezone ?? 'America/Chicago'),
          slotIntervalMinutes: Number(entry.slotIntervalMinutes ?? 30),
          standardDurationMinutes: Number(entry.standardDurationMinutes ?? 60),
          largePartyDurationMinutes: Number(entry.largePartyDurationMinutes ?? 90),
          turnoverBufferMinutes: Number(entry.turnoverBufferMinutes ?? 15),
          minAdvanceMinutes: Number(entry.minAdvanceMinutes ?? 30),
          maxAdvanceDays: Number(entry.maxAdvanceDays ?? 30),
          cancellationCutoffMinutes: Number(entry.cancellationCutoffMinutes ?? 120),
          lateArrivalGraceMinutes: Number(entry.lateArrivalGraceMinutes ?? 15),
          lastSeatingMinutesBeforeClose: Number(entry.lastSeatingMinutesBeforeClose ?? 60),
          minPartySize: Number(entry.minPartySize ?? 1),
          maxPartySize: Number(entry.maxPartySize ?? 6),
          weeklyHours: entry.weeklyHours ?? {},
          ...(entry.businessHours ? { businessHours: entry.businessHours } : {}),
          closedDates: Array.isArray(entry.closedDates) ? entry.closedDates.map(String) : [],
          ...(entry.closedDateReasons && typeof entry.closedDateReasons === 'object'
            ? {
                closedDateReasons: Object.fromEntries(
                  Object.entries(entry.closedDateReasons).map(([k, v]) => [String(k), String(v)]),
                ),
              }
            : {}),
          tables: Array.isArray(entry.tables) ? entry.tables : [],
        }));
      }
    } catch {
      throw new ReservationPolicyError(
        503,
        'reservations_config_invalid',
        'Reservation policies configuration is invalid.',
      );
    }
  }
  return buildDefaultSandboxReservationPolicies(config.email.replyTo);
}

/**
 * Resolves a single location policy and enforces the strict production placeholder lock.
 */
export function resolveReservationPolicy(
  config: AppConfig,
  locationId: string,
): ReservationLocationPolicy {
  if (config.reservations.mode === 'disabled') {
    throw new ReservationPolicyError(
      503,
      'reservations_disabled',
      'Online table reservations are currently disabled.',
    );
  }

  const policies = loadReservationPolicies(config);
  const policy = policies.find((p) => p.locationId === locationId);
  if (!policy) {
    throw new ReservationPolicyError(404, 'location_not_found', `Unknown café location "${locationId}".`);
  }

  if (!policy.operational) {
    throw new ReservationPolicyError(
      503,
      'location_not_operational',
      `${policy.displayName} is not currently accepting online table reservations.`,
    );
  }

  if (config.appEnv === 'production' && policy.isPlaceholderConfig) {
    throw new ReservationPolicyError(
      503,
      'reservations_not_configured',
      'Online table reservations require business-owner approved location hours and table inventory before production activation.',
    );
  }

  return policy;
}

export function toPublicLocationSummary(
  config: AppConfig,
  policy: ReservationLocationPolicy,
): PublicReservationLocationSummary {
  const blockedInProd = config.appEnv === 'production' && policy.isPlaceholderConfig;
  const disabled = config.reservations.mode === 'disabled';
  const operational = policy.operational && !blockedInProd && !disabled;
  let unavailableReason: string | undefined;
  if (disabled) unavailableReason = 'Online table reservations are currently disabled.';
  else if (blockedInProd) {
    unavailableReason = 'Pending café owner approval of live hours and table capacity.';
  } else if (!policy.operational) {
    unavailableReason = `${policy.displayName} is not currently accepting online reservations.`;
  }

  return {
    locationId: policy.locationId,
    displayName: policy.displayName,
    operational,
    isPlaceholderConfig: policy.isPlaceholderConfig,
    mode: policy.mode,
    ...(policy.externalProvider ? { externalProvider: policy.externalProvider } : {}),
    address: policy.address,
    timezone: policy.timezone,
    minPartySize: policy.minPartySize,
    maxPartySize: policy.maxPartySize,
    maxAdvanceDays: policy.maxAdvanceDays,
    cancellationCutoffMinutes: policy.cancellationCutoffMinutes,
    lateArrivalGraceMinutes: policy.lateArrivalGraceMinutes,
    ...(unavailableReason ? { unavailableReason } : {}),
  };
}

/** Extracts local calendar parts for a UTC Date inside an IANA timezone. */
export function getLocalParts(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const hour = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
  const minute = Number(parts.minute);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    dayOfWeek: weekdayMap[parts.weekday] ?? 0,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

/**
 * Converts a local calendar date (`YYYY-MM-DD`) + local minutes-of-day into an exact UTC Date
 * inside `timeZone`, handling DST transitions accurately via two-pass offset convergence.
 */
export function localDateTimeToUtc(
  dateStr: string,
  minutesOfDay: number,
  timeZone: string,
): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const targetHour = Math.floor(minutesOfDay / 60);
  const targetMin = minutesOfDay % 60;
  let guessMs = Date.UTC(y, m - 1, d, targetHour, targetMin, 0, 0);

  for (let pass = 0; pass < 3; pass++) {
    const local = getLocalParts(new Date(guessMs), timeZone);
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
    const desiredAsUtc = Date.UTC(y, m - 1, d, targetHour, targetMin);
    const diffMs = desiredAsUtc - localAsUtc;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }
  return new Date(guessMs);
}

/** Parses "HH:MM" into minutes since midnight. */
export function parseHm(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

/** Formats a UTC Date as a readable local clock time, e.g. "2:30 PM". */
export function formatLocalClock(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

/** Validates that a YYYY-MM-DD string is a real calendar date (rejects e.g. 2026-02-31). */
export function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

/** Returns seating duration (minutes): 1–2 guests = 60 min; 3–6 guests = 90 min (Spec v1.0). */
export function durationForParty(policy: ReservationLocationPolicy, partySize: number): number {
  return partySize >= 3 ? policy.largePartyDurationMinutes : policy.standardDurationMinutes;
}

/** Formats a 24h "HH:MM" wall-clock string into a clean 12-hour label, e.g. "17:00" → "5:00 PM". */
export function formatHmClock(hm: string): string {
  const mins = parseHm(hm);
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

/**
 * Generates candidate local seating start times (UTC ms) for `dateStr` given effective hours,
 * blocked dates, advance notice window, and party duration.
 */
export function computeCandidateSlots(opts: {
  policy: ReservationLocationPolicy;
  effectiveHours: WeeklyReservationHours;
  blockedDates: Map<string, string | undefined>;
  dateStr: string;
  partySize: number;
  now: Date;
}): {
  closed: boolean;
  closedReason?: string;
  durationMinutes: number;
  schedule?: ReservationDayScheduleInfo;
  candidates: { startsAtMs: number; endsAtMs: number; blockedUntilMs: number; localTime: string }[];
} {
  const { policy, effectiveHours, blockedDates, dateStr, partySize, now } = opts;
  const durationMinutes = durationForParty(policy, partySize);

  if (!isValidCalendarDate(dateStr)) {
    throw new ReservationPolicyError(422, 'invalid_date', 'Please choose a valid calendar date (YYYY-MM-DD).');
  }
  if (!Number.isInteger(partySize) || partySize < policy.minPartySize || partySize > policy.maxPartySize) {
    throw new ReservationPolicyError(
      422,
      'invalid_party_size',
      `Online reservations support parties of ${policy.minPartySize} to ${policy.maxPartySize} guests. For larger groups, please contact ${policy.contactEmail}.`,
    );
  }

  // Date range check (cannot book in the past or beyond maxAdvanceDays)
  const todayLocal = getLocalParts(now, policy.timezone).dateStr;
  if (dateStr < todayLocal) {
    return { closed: true, closedReason: 'Selected date is in the past.', durationMinutes, candidates: [] };
  }
  const maxDate = new Date(now.getTime() + policy.maxAdvanceDays * 86_400_000);
  const maxDateLocal = getLocalParts(maxDate, policy.timezone).dateStr;
  if (dateStr > maxDateLocal) {
    return {
      closed: true,
      closedReason: `Online reservations open up to ${policy.maxAdvanceDays} days in advance.`,
      durationMinutes,
      candidates: [],
    };
  }

  // Static holiday closures + dynamic owner-blocked dates (config-driven reasons, never hardcoded in UI)
  if (policy.closedDates.includes(dateStr)) {
    const holidayReason = policy.closedDateReasons?.[dateStr]?.trim();
    return {
      closed: true,
      closedReason: holidayReason || 'The café is closed on this date.',
      durationMinutes,
      candidates: [],
    };
  }
  if (blockedDates.has(dateStr)) {
    const customReason = blockedDates.get(dateStr);
    return {
      closed: true,
      closedReason: customReason || 'Reservations are unavailable on this date.',
      durationMinutes,
      candidates: [],
    };
  }

  // Day-of-week operating hours
  const noonUtc = localDateTimeToUtc(dateStr, 12 * 60, policy.timezone);
  const dow = getLocalParts(noonUtc, policy.timezone).dayOfWeek;
  const window: DayHoursWindow | null | undefined = effectiveHours[dow];
  if (!window) {
    return { closed: true, closedReason: 'The café is closed on this day of the week.', durationMinutes, candidates: [] };
  }

  const openMin = parseHm(window.open);
  const closeMin = parseHm(window.close);
  const lastSeatingMin = closeMin - Math.max(policy.lastSeatingMinutesBeforeClose, durationMinutes);
  const earliestAllowedMs = now.getTime() + policy.minAdvanceMinutes * 60_000;

  const resOpenLabel = formatHmClock(window.open);
  const resCloseLabel = formatHmClock(window.close);
  const lastSeatingDate = localDateTimeToUtc(dateStr, Math.max(openMin, lastSeatingMin), policy.timezone);
  const lastSeatingLabel = formatLocalClock(lastSeatingDate, policy.timezone);
  const bizWin = policy.businessHours?.[dow];
  const cafeOpenLabel = bizWin ? formatHmClock(bizWin.open) : undefined;
  const cafeCloseLabel = bizWin ? formatHmClock(bizWin.close) : undefined;
  const cafeRemainsOpenLater = Boolean(bizWin && parseHm(bizWin.close) > closeMin);

  const policyNoteParts: string[] = [];
  if (cafeRemainsOpenLater && cafeCloseLabel) {
    policyNoteParts.push(
      `Reservations run ${resOpenLabel}–${resCloseLabel}, although the café remains open for walk-ins until ${cafeCloseLabel}.`,
    );
  } else {
    policyNoteParts.push(`Reservations run ${resOpenLabel}–${resCloseLabel}.`);
  }
  policyNoteParts.push(
    `Last start for ${partySize} ${partySize === 1 ? 'guest' : 'guests'} (${durationMinutes}-min seating + ${policy.turnoverBufferMinutes}-min table reset) is ${lastSeatingLabel} so every table gets the full reservation window.`,
  );

  const schedule: ReservationDayScheduleInfo = {
    ...(cafeOpenLabel && cafeCloseLabel ? { cafeHoursLabel: `${cafeOpenLabel}–${cafeCloseLabel}`, cafeCloseTime: cafeCloseLabel } : {}),
    reservationHoursLabel: `${resOpenLabel}–${resCloseLabel}`,
    reservationCloseTime: resCloseLabel,
    lastSeatingTime: lastSeatingLabel,
    durationMinutes,
    turnoverBufferMinutes: policy.turnoverBufferMinutes,
    policyNote: policyNoteParts.join(' '),
  };

  const candidates: { startsAtMs: number; endsAtMs: number; blockedUntilMs: number; localTime: string }[] = [];
  for (let m = openMin; m <= lastSeatingMin; m += policy.slotIntervalMinutes) {
    const startDate = localDateTimeToUtc(dateStr, m, policy.timezone);
    const startsAtMs = startDate.getTime();
    if (startsAtMs < earliestAllowedMs) continue;
    const endsAtMs = startsAtMs + durationMinutes * 60_000;
    const blockedUntilMs = endsAtMs + policy.turnoverBufferMinutes * 60_000;
    candidates.push({
      startsAtMs,
      endsAtMs,
      blockedUntilMs,
      localTime: formatLocalClock(startDate, policy.timezone),
    });
  }

  return { closed: false, durationMinutes, schedule, candidates };
}

/**
 * Selects the best-fit available physical table for `partySize` (smallest `maxSeats` that fits,
 * preserving larger tables for larger parties).
 */
export function selectBestAvailableTable(
  tables: TableInventoryItem[],
  partySize: number,
  occupiedTableIds: Set<string>,
): TableInventoryItem | null {
  const fitting = tables
    .filter(
      (t) =>
        t.active &&
        partySize >= t.minSeats &&
        partySize <= t.maxSeats &&
        !occupiedTableIds.has(t.id),
    )
    .sort((a, b) => a.maxSeats - b.maxSeats || a.minSeats - b.minSeats || a.id.localeCompare(b.id));
  return fitting[0] ?? null;
}

/** Counts how many active tables can accommodate `partySize` without conflicting with `occupiedTableIds`. */
export function countAvailableTables(
  tables: TableInventoryItem[],
  partySize: number,
  occupiedTableIds: Set<string>,
): number {
  return tables.filter(
    (t) =>
      t.active &&
      partySize >= t.minSeats &&
      partySize <= t.maxSeats &&
      !occupiedTableIds.has(t.id),
  ).length;
}

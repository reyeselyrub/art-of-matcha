/**
 * Pickup Management & Validation (Phase 2B — Requirement 3).
 *
 * Implements backend validation and slot calculation for Square `PICKUP` fulfillments:
 *   - ASAP pickup
 *   - Scheduled pickup
 *   - Configurable preparation times (base + large-order scaling, formatted as ISO 8601 duration)
 *   - Business operating hours in the location's IANA timezone
 *   - Location-specific pickup settings
 *   - Closed days (weekly closed days + specific holiday/closed dates)
 *   - Minimum advance notice
 *   - Order cutoff times before closing
 *
 * Production safety rule:
 *   Do not invent available pickup time slots or café opening hours for real customers.
 *   Unknown business settings are kept strictly as development-only placeholders
 *   (`businessApproved: false`, `source: 'development_placeholder'`) that CANNOT be activated
 *   when `APP_ENV === 'production'`.
 */

import type { AppEnvironment } from '../env';
import type {
  DailyOperatingHours,
  DayOfWeek,
  PickupAvailability,
  PickupInput,
  PickupLocationPolicy,
  PickupSlot,
  PickupValidationCode,
  ValidatedPickup,
} from './types';

export class PickupValidationError extends Error {
  constructor(
    readonly code: PickupValidationCode,
    message: string,
    readonly status: 400 | 422 | 503 = 422,
  ) {
    super(message);
    this.name = 'PickupValidationError';
  }
}

/* ------------------------------------------------------------------ */
/* Development-only placeholder policies (blocked in production)      */
/* ------------------------------------------------------------------ */

const BLUSH_PLACEHOLDER_HOURS: Record<DayOfWeek, DailyOperatingHours> = {
  0: { closed: false, open: '08:00', close: '19:00' }, // Sunday
  1: { closed: false, open: '07:00', close: '18:00' }, // Monday
  2: { closed: false, open: '07:00', close: '18:00' }, // Tuesday
  3: { closed: false, open: '07:00', close: '18:00' }, // Wednesday
  4: { closed: false, open: '07:00', close: '18:00' }, // Thursday
  5: { closed: false, open: '07:00', close: '18:00' }, // Friday
  6: { closed: false, open: '08:00', close: '19:00' }, // Saturday
};

const GREENHOUSE_PLACEHOLDER_HOURS: Record<DayOfWeek, DailyOperatingHours> = {
  0: { closed: false, open: '08:00', close: '18:00' }, // Sunday
  1: { closed: false, open: '07:30', close: '17:30' }, // Monday
  2: { closed: false, open: '07:30', close: '17:30' }, // Tuesday
  3: { closed: false, open: '07:30', close: '17:30' }, // Wednesday
  4: { closed: false, open: '07:30', close: '17:30' }, // Thursday
  5: { closed: false, open: '07:30', close: '17:30' }, // Friday
  6: { closed: false, open: '08:00', close: '18:00' }, // Saturday
};

/**
 * Builds the development-only Portfolio Simulation v1.0 pickup policies for the configured
 * Square Sandbox location. Both simulated cafés route through the single Sandbox merchant
 * location (`squareLocationId`) while preserving distinct hours and siteLocationId metadata.
 * These carry `businessApproved: false` and are hard-blocked whenever `appEnv === 'production'`.
 */
export function buildDefaultPickupPolicies(squareLocationId: string, timezone = 'America/Chicago'): PickupLocationPolicy[] {
  return [
    {
      locationId: squareLocationId,
      siteLocationId: 'blush',
      name: 'The Blush House (Simulated Demo)',
      timezone,
      businessApproved: false,
      source: 'development_placeholder',
      orderingEnabled: true,
      asapEnabled: true,
      scheduledEnabled: true,
      prepTimeMinutes: 15,
      largeOrderThresholdItems: 4,
      largeOrderFlatExtraMinutes: 5,
      extraPrepMinutesPerItem: 0,
      maxPrepTimeMinutes: 35,
      minAdvanceMinutes: 20,
      maxAdvanceDays: 7,
      slotIntervalMinutes: 15,
      cutoffMinutesBeforeClose: 30,
      operatingHours: BLUSH_PLACEHOLDER_HOURS,
      closedDates: ['2026-11-26', '2026-12-25'],
    },
    {
      locationId: squareLocationId,
      siteLocationId: 'greenhouse',
      name: 'The Greenhouse (Simulated Demo)',
      timezone,
      businessApproved: false,
      source: 'development_placeholder',
      orderingEnabled: true,
      asapEnabled: true,
      scheduledEnabled: true,
      prepTimeMinutes: 15,
      largeOrderThresholdItems: 4,
      largeOrderFlatExtraMinutes: 5,
      extraPrepMinutesPerItem: 0,
      maxPrepTimeMinutes: 35,
      minAdvanceMinutes: 20,
      maxAdvanceDays: 7,
      slotIntervalMinutes: 15,
      cutoffMinutesBeforeClose: 30,
      operatingHours: GREENHOUSE_PLACEHOLDER_HOURS,
      closedDates: ['2026-11-26', '2026-12-25'],
    },
  ];
}

/**
 * Resolves a pickup policy by Square `locationId` or website `siteLocationId` and enforces the
 * production safety guard: development placeholders can NEVER be used in production.
 */
export function resolvePickupPolicy(opts: {
  appEnv: AppEnvironment;
  defaultSquareLocationId: string;
  requestedLocationId?: string;
  policies?: PickupLocationPolicy[];
}): PickupLocationPolicy {
  const list = opts.policies ?? buildDefaultPickupPolicies(opts.defaultSquareLocationId);
  const req = opts.requestedLocationId?.trim();

  const policy = req
    ? list.find((p) => p.locationId === req || p.siteLocationId === req)
    : list.find((p) => p.locationId === opts.defaultSquareLocationId) ?? list[0];

  if (!policy) {
    throw new PickupValidationError(
      'location_not_found',
      `Pickup location "${req ?? opts.defaultSquareLocationId}" is not configured for online ordering.`,
      422,
    );
  }

  // Hard production lock: placeholder pickup settings cannot be activated in production.
  if (opts.appEnv === 'production' && (!policy.businessApproved || policy.source === 'development_placeholder')) {
    throw new PickupValidationError(
      'pickup_not_approved',
      'Online pickup ordering is not active in production: pickup hours, preparation times, and cutoff rules are still development placeholders awaiting business-owner approval.',
      503,
    );
  }

  if (!policy.orderingEnabled) {
    throw new PickupValidationError(
      'location_disabled',
      `${policy.name} is not accepting online pickup orders right now.`,
      422,
    );
  }

  return policy;
}

/* ------------------------------------------------------------------ */
/* Timezone & Duration Helpers                                        */
/* ------------------------------------------------------------------ */

const WEEKDAY_MAP: Record<string, DayOfWeek> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface LocalTimeParts {
  year: number;
  month: number;
  day: number;
  dayOfWeek: DayOfWeek;
  hour: number;
  minute: number;
  minutesOfDay: number;
  /** "YYYY-MM-DD" */
  localDate: string;
  /** "HH:MM" (24h) */
  localTime: string;
}

/** Converts a UTC Date into calendar/clock fields in the given IANA timezone. */
export function getLocalParts(date: Date, timeZone: string): LocalTimeParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const weekdayStr = get('weekday');
  const dayOfWeek = WEEKDAY_MAP[weekdayStr] ?? (date.getUTCDay() as DayOfWeek);
  const localDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const localTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return {
    year,
    month,
    day,
    dayOfWeek,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    localDate,
    localTime,
  };
}

/** Converts a local "YYYY-MM-DD" and minutes-since-midnight in `timeZone` into a UTC Date. */
export function localToUtcDate(localDate: string, minutesOfDay: number, timeZone: string): Date {
  const [y, m, d] = localDate.split('-').map(Number);
  const hour = Math.floor(minutesOfDay / 60);
  const minute = minutesOfDay % 60;
  let utcMs = Date.UTC(y, m - 1, d, hour, minute, 0, 0);

  // Two-pass offset convergence (handles DST offsets cleanly)
  for (let pass = 0; pass < 2; pass++) {
    const actual = getLocalParts(new Date(utcMs), timeZone);
    const targetUtc = Date.UTC(y, m - 1, d, hour, minute, 0, 0);
    const actualUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0, 0);
    const diffMs = targetUtc - actualUtc;
    if (diffMs === 0) break;
    utcMs += diffMs;
  }
  return new Date(utcMs);
}

/** Parses "HH:MM" into minutes since midnight (0..1440). */
export function parseTimeToMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) throw new Error(`Invalid time string "${hhmm}" (expected HH:MM)`);
  const hours = Number(m[1]);
  const mins = Number(m[2]);
  if (hours < 0 || hours > 24 || mins < 0 || mins >= 60 || (hours === 24 && mins > 0)) {
    throw new Error(`Out-of-range time string "${hhmm}"`);
  }
  return hours * 60 + mins;
}

/** Formats minutes since midnight into "h:mm AM/PM". */
export function formatClock12(minutesOfDay: number): string {
  const h24 = Math.floor(minutesOfDay / 60) % 24;
  const m = minutesOfDay % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ampm = h24 < 12 ? 'AM' : 'PM';
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

/** Adds `days` calendar days to a "YYYY-MM-DD" date string. */
export function addCalendarDays(localDate: string, days: number): string {
  const [y, m, d] = localDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

/** Difference in whole calendar days between two "YYYY-MM-DD" dates (`b - a`). */
export function diffCalendarDays(dateA: string, dateB: string): number {
  const [y1, m1, d1] = dateA.split('-').map(Number);
  const [y2, m2, d2] = dateB.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86_400_000);
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function formatFriendlySlotLabel(
  slotDate: string,
  slotDayOfWeek: DayOfWeek,
  minutesOfDay: number,
  nowDate: string,
): string {
  const dayDiff = diffCalendarDays(nowDate, slotDate);
  const dayPrefix =
    dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : WEEKDAY_NAMES[slotDayOfWeek] ?? slotDate;
  return `${dayPrefix} at ${formatClock12(minutesOfDay)}`;
}

/**
 * Computes effective preparation time in minutes based on the location policy and total item quantity.
 */
export function calculatePrepTimeMinutes(policy: PickupLocationPolicy, totalItemCount = 1): number {
  const count = Math.max(1, Math.floor(totalItemCount));
  const extraItems = Math.max(0, count - policy.largeOrderThresholdItems);
  const flatExtra = extraItems > 0 ? (policy.largeOrderFlatExtraMinutes ?? 0) : 0;
  const raw = policy.prepTimeMinutes + flatExtra + extraItems * policy.extraPrepMinutesPerItem;
  return Math.min(policy.maxPrepTimeMinutes, Math.max(1, raw));
}

/** Formats minutes into an ISO 8601 / RFC 3339 duration accepted by Square (`prep_time_duration`). */
export function formatIsoDuration(minutes: number): string {
  const m = Math.max(1, Math.floor(minutes));
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  if (hrs > 0 && rem > 0) return `PT${hrs}H${rem}M`;
  if (hrs > 0) return `PT${hrs}H`;
  return `PT${rem}M`;
}

/* ------------------------------------------------------------------ */
/* Pickup Validation                                                  */
/* ------------------------------------------------------------------ */

function checkDayOpen(
  policy: PickupLocationPolicy,
  localDate: string,
  dayOfWeek: DayOfWeek,
): { openMins: number; closeMins: number; cutoffMins: number } {
  if (policy.closedDates.includes(localDate)) {
    throw new PickupValidationError(
      'closed_date',
      `${policy.name} is closed on ${localDate}.`,
      422,
    );
  }
  const dayHours = policy.operatingHours[dayOfWeek];
  if (!dayHours || dayHours.closed) {
    throw new PickupValidationError(
      'location_closed',
      `${policy.name} is closed on ${WEEKDAY_NAMES[dayOfWeek]}s.`,
      422,
    );
  }
  const openMins = parseTimeToMinutes(dayHours.open);
  const closeMins = parseTimeToMinutes(dayHours.close);
  const cutoffMins = closeMins - policy.cutoffMinutesBeforeClose;
  return { openMins, closeMins, cutoffMins };
}

/**
 * Validates a pickup request (ASAP or Scheduled) against the location's policy and current time.
 */
export function validatePickupRequest(opts: {
  policy: PickupLocationPolicy;
  pickup: PickupInput;
  totalItemCount?: number;
  now?: Date;
}): ValidatedPickup {
  const { policy, pickup } = opts;
  const now = opts.now ?? new Date();
  const prepTimeMinutes = calculatePrepTimeMinutes(policy, opts.totalItemCount ?? 1);
  const prepTimeDuration = formatIsoDuration(prepTimeMinutes);
  const nowLocal = getLocalParts(now, policy.timezone);

  if (!pickup || typeof pickup !== 'object' || (pickup.mode !== 'asap' && pickup.mode !== 'scheduled')) {
    throw new PickupValidationError(
      'invalid_pickup_time',
      'Pickup mode must be "asap" or "scheduled".',
      400,
    );
  }

  // ---------- 1. ASAP PICKUP ----------
  if (pickup.mode === 'asap') {
    if (!policy.asapEnabled) {
      throw new PickupValidationError(
        'asap_unavailable',
        `ASAP pickup is not available at ${policy.name}. Please choose a scheduled pickup time.`,
        422,
      );
    }

    const { openMins, closeMins, cutoffMins } = checkDayOpen(policy, nowLocal.localDate, nowLocal.dayOfWeek);

    if (nowLocal.minutesOfDay < openMins || nowLocal.minutesOfDay >= closeMins) {
      throw new PickupValidationError(
        'outside_hours',
        `${policy.name} is currently closed (hours today: ${formatClock12(openMins)}–${formatClock12(closeMins)}).`,
        422,
      );
    }

    if (nowLocal.minutesOfDay > cutoffMins) {
      throw new PickupValidationError(
        'cutoff_passed',
        `Order cutoff for today (${formatClock12(cutoffMins)}, ${policy.cutoffMinutesBeforeClose} min before closing) has passed at ${policy.name}.`,
        422,
      );
    }

    const readyAtMs = now.getTime() + prepTimeMinutes * 60_000;
    const readyDate = new Date(readyAtMs);
    const readyLocal = getLocalParts(readyDate, policy.timezone);

    if (readyLocal.localDate !== nowLocal.localDate || readyLocal.minutesOfDay > closeMins) {
      throw new PickupValidationError(
        'cutoff_passed',
        `Not enough time before closing (${formatClock12(closeMins)}) to prepare this order (${prepTimeMinutes} min prep time).`,
        422,
      );
    }

    return {
      locationId: policy.locationId,
      siteLocationId: policy.siteLocationId,
      locationName: policy.name,
      timezone: policy.timezone,
      mode: 'asap',
      squareScheduleType: 'ASAP',
      pickupAt: readyDate.toISOString(),
      prepTimeDuration,
      prepTimeMinutes,
      localDate: readyLocal.localDate,
      localTime: readyLocal.localTime,
      displayTime: `As soon as possible (~${prepTimeMinutes} min, around ${formatClock12(readyLocal.minutesOfDay)})`,
    };
  }

  // ---------- 2. SCHEDULED PICKUP ----------
  if (!policy.scheduledEnabled) {
    throw new PickupValidationError(
      'scheduled_unavailable',
      `Scheduled pickup is not available at ${policy.name}.`,
      422,
    );
  }

  const rawAt = typeof pickup.pickupAt === 'string' ? pickup.pickupAt.trim() : '';
  if (!rawAt) {
    throw new PickupValidationError(
      'invalid_pickup_time',
      'Scheduled pickup requires an ISO 8601 pickupAt timestamp.',
      400,
    );
  }

  // Require an explicit timezone offset or Z so timestamps are never ambiguous
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(rawAt)) {
    throw new PickupValidationError(
      'invalid_pickup_time',
      'pickupAt must be an ISO 8601 / RFC 3339 timestamp with a timezone (e.g. "2026-11-21T15:30:00Z").',
      400,
    );
  }

  const targetMs = Date.parse(rawAt);
  if (!Number.isFinite(targetMs)) {
    throw new PickupValidationError(
      'invalid_pickup_time',
      'pickupAt is not a valid timestamp.',
      400,
    );
  }

  const targetDate = new Date(targetMs);
  const targetLocal = getLocalParts(targetDate, policy.timezone);
  const { openMins, closeMins, cutoffMins } = checkDayOpen(policy, targetLocal.localDate, targetLocal.dayOfWeek);

  // Check advance days window
  const dayDiff = diffCalendarDays(nowLocal.localDate, targetLocal.localDate);
  if (dayDiff < 0) {
    throw new PickupValidationError(
      'insufficient_notice',
      'Pickup time cannot be in the past.',
      422,
    );
  }
  if (dayDiff > policy.maxAdvanceDays) {
    throw new PickupValidationError(
      'too_far_in_advance',
      `Orders at ${policy.name} can be scheduled at most ${policy.maxAdvanceDays} day(s) in advance.`,
      422,
    );
  }

  // If scheduling for today after today's order cutoff has already passed
  if (dayDiff === 0 && nowLocal.minutesOfDay > cutoffMins) {
    throw new PickupValidationError(
      'cutoff_passed',
      `Today's order cutoff (${formatClock12(cutoffMins)}) has already passed at ${policy.name}.`,
      422,
    );
  }

  // Check operating hours & earliest pickup after opening (open + prepTimeMinutes)
  const earliestDailyPickupMins = openMins + prepTimeMinutes;
  if (targetLocal.minutesOfDay < openMins || targetLocal.minutesOfDay > closeMins) {
    throw new PickupValidationError(
      'outside_hours',
      `Requested pickup time (${formatClock12(targetLocal.minutesOfDay)}) is outside ${policy.name} operating hours (${formatClock12(openMins)}–${formatClock12(closeMins)}).`,
      422,
    );
  }

  if (targetLocal.minutesOfDay < earliestDailyPickupMins) {
    throw new PickupValidationError(
      'outside_hours',
      `Earliest pickup after opening is ${formatClock12(earliestDailyPickupMins)} (${prepTimeMinutes} min preparation time after ${formatClock12(openMins)} opening).`,
      422,
    );
  }

  // Same-day cutoff check on requested slot if cutoff applies to last order placement
  // Minimum advance notice check (allow 30s clock skew tolerance)
  const requiredNoticeMinutes = Math.max(policy.minAdvanceMinutes, prepTimeMinutes);
  const diffMinutes = (targetMs - now.getTime()) / 60_000;
  if (diffMinutes + 0.5 < requiredNoticeMinutes) {
    throw new PickupValidationError(
      'insufficient_notice',
      `Scheduled pickup requires at least ${requiredNoticeMinutes} minutes advance notice.`,
      422,
    );
  }

  return {
    locationId: policy.locationId,
    siteLocationId: policy.siteLocationId,
    locationName: policy.name,
    timezone: policy.timezone,
    mode: 'scheduled',
    squareScheduleType: 'SCHEDULED',
    pickupAt: targetDate.toISOString(),
    prepTimeDuration,
    prepTimeMinutes,
    localDate: targetLocal.localDate,
    localTime: targetLocal.localTime,
    displayTime: formatFriendlySlotLabel(
      targetLocal.localDate,
      targetLocal.dayOfWeek,
      targetLocal.minutesOfDay,
      nowLocal.localDate,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Available Pickup Slots Computation                                 */
/* ------------------------------------------------------------------ */

/**
 * Computes current pickup availability (ASAP + valid scheduled slots) strictly from the
 * explicit `PickupLocationPolicy`. Never invents hours outside the policy.
 */
export function getPickupAvailability(opts: {
  policy: PickupLocationPolicy;
  totalItemCount?: number;
  now?: Date;
  maxSlots?: number;
}): PickupAvailability {
  const { policy } = opts;
  const now = opts.now ?? new Date();
  const maxSlots = opts.maxSlots ?? 24;
  const prepTimeMinutes = calculatePrepTimeMinutes(policy, opts.totalItemCount ?? 1);
  const nowLocal = getLocalParts(now, policy.timezone);

  // Check ASAP availability
  let asap: PickupAvailability['asap'];
  let currentlyOpen = false;
  let cutoffPassedForToday = false;

  const todayClosedDate = policy.closedDates.includes(nowLocal.localDate);
  const todayHours = policy.operatingHours[nowLocal.dayOfWeek];
  if (!todayClosedDate && todayHours && !todayHours.closed) {
    const openMins = parseTimeToMinutes(todayHours.open);
    const closeMins = parseTimeToMinutes(todayHours.close);
    const cutoffMins = closeMins - policy.cutoffMinutesBeforeClose;
    currentlyOpen = nowLocal.minutesOfDay >= openMins && nowLocal.minutesOfDay < closeMins;
    cutoffPassedForToday = nowLocal.minutesOfDay > cutoffMins;
  }

  try {
    const v = validatePickupRequest({
      policy,
      pickup: { mode: 'asap', locationId: policy.locationId },
      totalItemCount: opts.totalItemCount,
      now,
    });
    asap = {
      available: true,
      slot: {
        mode: 'asap',
        pickupAt: v.pickupAt,
        label: v.displayTime,
        localTime: v.localTime,
        localDate: v.localDate,
        prepTimeMinutes: v.prepTimeMinutes,
      },
    };
  } catch (e) {
    const pe = e instanceof PickupValidationError ? e : null;
    asap = {
      available: false,
      reason: pe?.code ?? 'asap_unavailable',
      message: pe?.message ?? 'ASAP pickup is not available right now.',
    };
  }

  // Generate scheduled slots from configured operating hours across allowed advance days
  const scheduledSlots: PickupSlot[] = [];
  if (policy.orderingEnabled && policy.scheduledEnabled) {
    const requiredNoticeMinutes = Math.max(policy.minAdvanceMinutes, prepTimeMinutes);
    const interval = Math.max(5, policy.slotIntervalMinutes);

    for (let dayOffset = 0; dayOffset <= policy.maxAdvanceDays && scheduledSlots.length < maxSlots; dayOffset++) {
      const dateStr = addCalendarDays(nowLocal.localDate, dayOffset);
      if (policy.closedDates.includes(dateStr)) continue;

      const dayStartUtc = localToUtcDate(dateStr, 12 * 60, policy.timezone);
      const dayOfWeek = getLocalParts(dayStartUtc, policy.timezone).dayOfWeek;
      const dayHours = policy.operatingHours[dayOfWeek];
      if (!dayHours || dayHours.closed) continue;

      const openMins = parseTimeToMinutes(dayHours.open);
      const closeMins = parseTimeToMinutes(dayHours.close);
      const cutoffMins = closeMins - policy.cutoffMinutesBeforeClose;

      // If today's order cutoff has passed, no more same-day scheduled slots can be placed
      if (dayOffset === 0 && nowLocal.minutesOfDay > cutoffMins) continue;

      const firstSlotMins = Math.ceil((openMins + prepTimeMinutes) / interval) * interval;
      for (let m = firstSlotMins; m <= closeMins && scheduledSlots.length < maxSlots; m += interval) {
        if (dayOffset === 0 && m < nowLocal.minutesOfDay + requiredNoticeMinutes) continue;
        const slotUtc = localToUtcDate(dateStr, m, policy.timezone);
        if ((slotUtc.getTime() - now.getTime()) / 60_000 + 0.01 < requiredNoticeMinutes) continue;

        const slotLocal = getLocalParts(slotUtc, policy.timezone);
        scheduledSlots.push({
          mode: 'scheduled',
          pickupAt: slotUtc.toISOString(),
          label: formatFriendlySlotLabel(slotLocal.localDate, slotLocal.dayOfWeek, m, nowLocal.localDate),
          localTime: slotLocal.localTime,
          localDate: slotLocal.localDate,
          prepTimeMinutes,
        });
      }
    }
  }

  return {
    locationId: policy.locationId,
    siteLocationId: policy.siteLocationId,
    locationName: policy.name,
    timezone: policy.timezone,
    businessApproved: policy.businessApproved,
    isDevelopmentPlaceholder: !policy.businessApproved || policy.source === 'development_placeholder',
    orderingEnabled: policy.orderingEnabled,
    currentlyOpen,
    cutoffPassedForToday,
    prepTimeMinutes,
    minAdvanceMinutes: policy.minAdvanceMinutes,
    cutoffMinutesBeforeClose: policy.cutoffMinutesBeforeClose,
    asap,
    scheduledSlots,
  };
}

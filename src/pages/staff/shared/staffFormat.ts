/**
 * Shared pure formatting, privacy-masking, and visual token utilities for Art of Matcha
 * staff dashboards (used by both Private Dev `StaffPage` and isolated Public `StaffShowcase`).
 *
 * Strictly presentation/formatting only — contains ZERO API calls, auth tokens, or backend state.
 */

import type { ReservationStatus } from '../../../../worker/reservations/types';
import type { StaffOrderAppStatus } from '../../../../worker/staff/operationsService';

export const CAFE_TIMEZONE = 'America/Chicago';

export const DAY_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const CUTOFF_OPTIONS = [0, 30, 45, 60, 90, 120, 150, 180] as const;

export const ROLE_LABELS: Record<string, string> = {
  owner: 'Owner',
  manager: 'Café Manager',
  shift_lead: 'Shift Lead',
  host: 'Host',
  barista: 'Barista',
};

export const ORDER_STATUS_META: Record<
  StaffOrderAppStatus,
  { bg: string; color: string; label: string }
> = {
  awaiting_payment: { bg: '#FCE3CC', color: '#7A3E0A', label: 'Awaiting Payment' },
  payment_failed: { bg: 'rgba(163,67,79,0.14)', color: '#8E2936', label: 'Payment Declined' },
  paid: { bg: '#DDE5C9', color: '#27402B', label: 'New Paid Order' },
  preparing: { bg: '#F5DDDE', color: '#6E2630', label: 'Preparing' },
  ready_for_pickup: { bg: '#3A5A40', color: '#FFF9F1', label: 'Ready for Pickup' },
  completed: { bg: 'rgba(48,43,40,0.1)', color: '#302B28', label: 'Completed' },
  canceled: { bg: 'rgba(163,67,79,0.14)', color: '#8E2936', label: 'Canceled' },
};

export const RES_STATUS_STYLE: Record<
  ReservationStatus,
  { bg: string; color: string; label: string }
> = {
  confirmed: { bg: '#DDE5C9', color: '#27402B', label: 'Confirmed' },
  seated: { bg: '#F5DDDE', color: '#6E2630', label: 'Seated' },
  completed: { bg: 'rgba(48,43,40,0.1)', color: '#302B28', label: 'Completed' },
  no_show: { bg: '#FCE3CC', color: '#7A3E0A', label: 'No-Show' },
  cancelled: { bg: 'rgba(163,67,79,0.14)', color: '#8E2936', label: 'Cancelled' },
};

export const STAFF_PILL_BTN = {
  minHeight: '36px',
  padding: '6px 14px',
  borderRadius: '999px',
  border: '1px solid rgba(48,43,40,0.2)',
  background: '#fff',
  color: 'var(--aom-ink)',
  cursor: 'pointer',
  fontSize: '13px',
  fontWeight: 500,
} as const;

export const STAFF_PRIMARY_BTN = {
  minHeight: '38px',
  padding: '7px 16px',
  borderRadius: '999px',
  border: 0,
  background: 'var(--aom-matcha)',
  color: 'var(--aom-cream)',
  cursor: 'pointer',
  fontSize: '13px',
  fontWeight: 500,
} as const;

export const STAFF_DANGER_BTN = {
  ...STAFF_PILL_BTN,
  borderColor: 'rgba(142,41,54,0.35)',
  color: '#8E2936',
  background: 'rgba(163,67,79,0.06)',
} as const;

export const STAFF_INPUT_STYLE = {
  height: '38px',
  padding: '0 12px',
  borderRadius: '10px',
  border: '1px solid rgba(48,43,40,0.22)',
  background: '#fff',
  color: 'var(--aom-ink)',
  fontSize: '13.5px',
} as const;

export function cafeTodayIso(timeZone = CAFE_TIMEZONE): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function isoDateInTz(iso: string, timeZone = CAFE_TIMEZONE): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function shiftIsoDate(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + days));
  return dt.toISOString().slice(0, 10);
}

export function formatShortDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return iso;
  }
}

export function formatHm12(hm: string): string {
  const [hStr, mStr] = hm.split(':');
  const h24 = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h24) || !Number.isFinite(m)) return hm;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function subtractMinutesHm(hm: string, mins: number): string {
  const [hStr, mStr] = hm.split(':');
  const total = Math.max(0, Number(hStr) * 60 + Number(mStr) - mins);
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return formatHm12(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
}

export function maskGuestEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
}

export function maskGuestPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '***';
  return `***-***-${digits.slice(-4)}`;
}

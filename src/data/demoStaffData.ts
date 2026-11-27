import type { SandboxEmailPreview } from '../../worker/notifications/sandboxEmailLog';
import type {
  ReservationAuditEntry,
  ReservationRecord,
  TableInventoryItem,
  WeeklyReservationHours,
} from '../../worker/reservations/types';
import type { StaffPermission, StaffRole } from '../../worker/staff/auth';
import type { StaffOrderSummary } from '../../worker/staff/operationsService';
import { PRODUCTS, categoryName } from './catalog';
import type { PublicReservationLocationSummary } from '../services/reservationService';
import type { StaffMeResponse } from '../services/staffReservationService';

/**
 * Isolated synthetic sample dataset for the Public Portfolio Owner Demo & Staff Showcase.
 *
 * - 100% fictional guests (`@example.invalid`, `555-01xx`) and fictional staff (`@artofmatcha.example`).
 * - Purely client-side per-visitor session state — NEVER touches `/api/staff/*`, Square, Resend, or real records.
 */

export interface ShowcaseRosterMember {
  id: string;
  role: StaffRole;
  displayName: string;
  email: string;
  label: string;
  responsibilities: string;
  active: boolean;
  isCore?: boolean;
}

export const SHOWCASE_ROSTER: readonly ShowcaseRosterMember[] = [
  {
    id: 'staff-owner-1',
    role: 'owner',
    displayName: 'Sophia Bennett',
    email: 'sophia.bennett@artofmatcha.example',
    label: 'Owner',
    responsibilities: 'Full administrative access: orders, refunds, menu pricing, sales, tables, hours, blocked dates, team & audit log',
    active: true,
    isCore: true,
  },
  {
    id: 'staff-manager-2',
    role: 'manager',
    displayName: 'Emma Collins',
    email: 'emma.collins@artofmatcha.example',
    label: 'Café Manager',
    responsibilities: 'Orders, refunds, menu & sold-out, sales, emails, reservations, blocked dates & audit log',
    active: true,
    isCore: true,
  },
  {
    id: 'staff-shift-3',
    role: 'shift_lead',
    displayName: 'Lucas Carter',
    email: 'lucas.carter@artofmatcha.example',
    label: 'Shift Lead',
    responsibilities: 'Order fulfillment queue and daily table reservation seating status',
    active: true,
    isCore: true,
  },
  {
    id: 'staff-host-4',
    role: 'host',
    displayName: 'Mia Parker',
    email: 'mia.parker@artofmatcha.example',
    label: 'Host',
    responsibilities: 'Table reservations (seat, complete, no-show, cancel) and read-only order queue',
    active: true,
    isCore: true,
  },
  {
    id: 'staff-barista-5',
    role: 'barista',
    displayName: 'Noah Wilson',
    email: 'noah.wilson@artofmatcha.example',
    label: 'Barista',
    responsibilities: 'Pickup order preparation & handoff (read-only reservation schedule)',
    active: true,
    isCore: true,
  },
];

export const PERMISSION_LABELS: readonly { key: StaffPermission; label: string }[] = [
  { key: 'viewOrders', label: 'View Orders' },
  { key: 'updateOrderStatus', label: 'Prep & Fulfill Orders' },
  { key: 'issueRefund', label: 'Issue Refunds' },
  { key: 'manageCatalog', label: 'Menu & Sold-Out' },
  { key: 'viewSales', label: 'Reports & Sales' },
  { key: 'viewEmails', label: 'Email Previews' },
  { key: 'viewReservations', label: 'View Reservations' },
  { key: 'updateReservationStatus', label: 'Seat & Update Tables' },
  { key: 'manageBlockedDates', label: 'Block Holiday Dates' },
  { key: 'manageSettings', label: 'Edit Tables & Hours' },
  { key: 'exportData', label: 'Export Data' },
  { key: 'viewAuditLog', label: 'View Audit Log' },
];

export function showcasePermissionsFor(role: StaffRole): Record<StaffPermission, boolean> {
  if (role === 'owner') {
    return {
      viewReservations: true,
      updateReservationStatus: true,
      manageBlockedDates: true,
      manageSettings: true,
      exportData: true,
      viewAuditLog: true,
      viewOrders: true,
      updateOrderStatus: true,
      issueRefund: true,
      viewSales: true,
      manageCatalog: true,
      viewEmails: true,
    };
  }
  if (role === 'manager') {
    return {
      viewReservations: true,
      updateReservationStatus: true,
      manageBlockedDates: true,
      manageSettings: false,
      exportData: false,
      viewAuditLog: true,
      viewOrders: true,
      updateOrderStatus: true,
      issueRefund: true,
      viewSales: true,
      manageCatalog: true,
      viewEmails: true,
    };
  }
  if (role === 'shift_lead') {
    return {
      viewReservations: true,
      updateReservationStatus: true,
      manageBlockedDates: false,
      manageSettings: false,
      exportData: false,
      viewAuditLog: false,
      viewOrders: true,
      updateOrderStatus: true,
      issueRefund: false,
      viewSales: false,
      manageCatalog: false,
      viewEmails: false,
    };
  }
  if (role === 'host') {
    return {
      viewReservations: true,
      updateReservationStatus: true,
      manageBlockedDates: false,
      manageSettings: false,
      exportData: false,
      viewAuditLog: false,
      viewOrders: true,
      updateOrderStatus: false,
      issueRefund: false,
      viewSales: false,
      manageCatalog: false,
      viewEmails: false,
    };
  }
  return {
    viewReservations: true,
    updateReservationStatus: false,
    manageBlockedDates: false,
    manageSettings: false,
    exportData: false,
    viewAuditLog: false,
    viewOrders: true,
    updateOrderStatus: true,
    issueRefund: false,
    viewSales: false,
    manageCatalog: false,
    viewEmails: false,
  };
}

export function buildShowcaseMe(role: StaffRole): StaffMeResponse {
  const member = SHOWCASE_ROSTER.find((r) => r.role === role) ?? SHOWCASE_ROSTER[0];
  return {
    ok: true,
    actor: {
      name: member.displayName,
      email: member.email,
      role: member.role,
      authMethod: 'dev_preview_cookie',
      permissions: showcasePermissionsFor(member.role),
    },
    accessConfigured: false,
    devPreviewAvailable: false,
    environment: 'production',
  };
}

export const SHOWCASE_LOCATIONS: PublicReservationLocationSummary[] = [
  {
    locationId: 'blush',
    displayName: 'The Blush House',
    operational: true,
    isPlaceholderConfig: true,
    mode: 'custom_do',
    address: 'Demo Location — Fictional Blossom District, Dallas, TX',
    timezone: 'America/Chicago',
    minPartySize: 1,
    maxPartySize: 6,
    maxAdvanceDays: 30,
    cancellationCutoffMinutes: 120,
    lateArrivalGraceMinutes: 15,
  },
  {
    locationId: 'greenhouse',
    displayName: 'The Greenhouse',
    operational: true,
    isPlaceholderConfig: true,
    mode: 'custom_do',
    address: 'Demo Location — Fictional Garden District, Dallas, TX',
    timezone: 'America/Chicago',
    minPartySize: 1,
    maxPartySize: 6,
    maxAdvanceDays: 30,
    cancellationCutoffMinutes: 120,
    lateArrivalGraceMinutes: 15,
  },
];

export const SHOWCASE_TABLES: Record<string, TableInventoryItem[]> = {
  blush: [
    { id: 'blush-t1', label: 'Window Table 1', minSeats: 1, maxSeats: 2, active: true },
    { id: 'blush-t2', label: 'Window Table 2', minSeats: 1, maxSeats: 2, active: true },
    { id: 'blush-t3', label: 'Blush Corner 3', minSeats: 1, maxSeats: 2, active: true },
    { id: 'blush-t4', label: 'Blush Corner 4', minSeats: 1, maxSeats: 2, active: true },
    { id: 'blush-t5', label: 'Blush Booth 5', minSeats: 2, maxSeats: 4, active: true },
    { id: 'blush-t6', label: 'Blush Booth 6', minSeats: 2, maxSeats: 4, active: true },
    { id: 'blush-t7', label: 'Floral Table 7', minSeats: 2, maxSeats: 4, active: true },
    { id: 'blush-t8', label: 'Matcha Salon Table 8', minSeats: 4, maxSeats: 6, active: true },
  ],
  greenhouse: [
    { id: 'gh-t1', label: 'Fern Nook 1', minSeats: 1, maxSeats: 2, active: true },
    { id: 'gh-t2', label: 'Fern Nook 2', minSeats: 1, maxSeats: 2, active: true },
    { id: 'gh-t3', label: 'Glass Alcove 3', minSeats: 1, maxSeats: 2, active: true },
    { id: 'gh-t4', label: 'Sunroom Table 4', minSeats: 2, maxSeats: 4, active: true },
    { id: 'gh-t5', label: 'Sunroom Table 5', minSeats: 2, maxSeats: 4, active: true },
    { id: 'gh-t6', label: 'Botanical Table 6', minSeats: 2, maxSeats: 4, active: true },
    { id: 'gh-t7', label: 'Conservatory Table 7', minSeats: 4, maxSeats: 6, active: true },
  ],
};

export const SHOWCASE_BUSINESS_HOURS: Record<string, WeeklyReservationHours> = {
  blush: {
    0: { open: '08:00', close: '19:00' },
    1: { open: '07:00', close: '18:00' },
    2: { open: '07:00', close: '18:00' },
    3: { open: '07:00', close: '18:00' },
    4: { open: '07:00', close: '18:00' },
    5: { open: '07:00', close: '18:00' },
    6: { open: '08:00', close: '19:00' },
  },
  greenhouse: {
    0: { open: '08:00', close: '18:00' },
    1: { open: '07:30', close: '17:30' },
    2: { open: '07:30', close: '17:30' },
    3: { open: '07:30', close: '17:30' },
    4: { open: '07:30', close: '17:30' },
    5: { open: '07:30', close: '17:30' },
    6: { open: '08:00', close: '18:00' },
  },
};

export const SHOWCASE_HOURS: Record<string, WeeklyReservationHours> = {
  blush: {
    0: { open: '09:00', close: '18:00' },
    1: { open: '09:00', close: '17:00' },
    2: { open: '09:00', close: '17:00' },
    3: { open: '09:00', close: '17:00' },
    4: { open: '09:00', close: '17:00' },
    5: { open: '09:00', close: '17:00' },
    6: { open: '09:00', close: '18:00' },
  },
  greenhouse: {
    0: { open: '09:00', close: '17:00' },
    1: { open: '09:00', close: '16:30' },
    2: { open: '09:00', close: '16:30' },
    3: { open: '09:00', close: '16:30' },
    4: { open: '09:00', close: '16:30' },
    5: { open: '09:00', close: '16:30' },
    6: { open: '09:00', close: '17:00' },
  },
};

export const SHOWCASE_LAST_SEATING_CUTOFF: Record<string, number> = {
  blush: 60,
  greenhouse: 60,
};

export interface DemoCatalogItem {
  id: string;
  name: string;
  category: string;
  priceCents: number;
  defaultPriceCents: number;
  available: boolean;
}

export function buildShowcaseCatalog(): DemoCatalogItem[] {
  return PRODUCTS.map((p) => ({
    id: p.id,
    name: p.name,
    category: categoryName(p.cat),
    priceCents: p.price,
    defaultPriceCents: p.price,
    available: true,
  }));
}

function formatDemoPlaced(date: Date): {
  placedDate: string;
  placedTime: string;
  timezoneShort: string;
  pickupDateTime: string;
} {
  const tz = 'America/Chicago';
  try {
    const placedDate = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).formatToParts(date);
    const tzShort = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'CST';
    const clock = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    const pickup = new Date(date.getTime() + 15 * 60_000);
    const pickupClock = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(pickup);
    return {
      placedDate,
      placedTime: `${clock} ${tzShort}`,
      timezoneShort: tzShort,
      pickupDateTime: `${placedDate} · ${pickupClock} ${tzShort}`,
    };
  } catch {
    const iso = date.toISOString();
    return {
      placedDate: iso.slice(0, 10),
      placedTime: iso.slice(11, 16) + ' CST',
      timezoneShort: 'CST',
      pickupDateTime: iso.slice(0, 16) + ' CST',
    };
  }
}

export function buildShowcaseOrders(now = new Date()): StaffOrderSummary[] {
  const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000);

  const t1 = minsAgo(8);
  const f1 = formatDemoPlaced(t1);
  const t2 = minsAgo(19);
  const f2 = formatDemoPlaced(t2);
  const t3 = minsAgo(34);
  const f3 = formatDemoPlaced(t3);
  const t4 = minsAgo(95);
  const f4 = formatDemoPlaced(t4);
  const t5 = minsAgo(5);
  const f5 = formatDemoPlaced(t5);

  return [
    {
      orderNo: 'AOM-DEMO-101',
      squareOrderId: 'DEMO_SQ_ORD_101',
      version: 1,
      createdAt: t1.toISOString(),
      timezone: 'America/Chicago',
      timezoneShort: f1.timezoneShort,
      placedDate: f1.placedDate,
      placedTime: f1.placedTime,
      status: 'paid',
      squareOrderState: 'OPEN',
      squareFulfillmentState: 'PROPOSED',
      paymentVerified: true,
      paymentIds: ['DEMO_PAY_101'],
      refundedCents: 0,
      refundStatus: 'none',
      refunds: [],
      customerName: 'Clara Chen (Sample)',
      pickupLocation: 'The Blush House',
      pickupAt: new Date(t1.getTime() + 15 * 60_000).toISOString(),
      pickupDateTime: f1.pickupDateTime,
      pickupDisplayTime: 'As soon as possible (~15 min)',
      baristaNotes: 'Light ice, extra strawberry cold foam',
      lines: [
        {
          name: 'Strawberry Cloud Matcha',
          quantity: 1,
          modifiers: ['Oat Milk (+$0.75)', 'Light Sweet', 'Extra Matcha Shot (+$1.50)'],
          totalCents: 925,
        },
        {
          name: 'Matcha Melt Cookie',
          quantity: 1,
          modifiers: [],
          totalCents: 450,
        },
      ],
      subtotalCents: 1375,
      taxCents: 113,
      discountCents: 0,
      tipCents: 0,
      totalCents: 1488,
      currency: 'USD',
    },
    {
      orderNo: 'AOM-DEMO-102',
      squareOrderId: 'DEMO_SQ_ORD_102',
      version: 2,
      createdAt: t2.toISOString(),
      timezone: 'America/Chicago',
      timezoneShort: f2.timezoneShort,
      placedDate: f2.placedDate,
      placedTime: f2.placedTime,
      status: 'preparing',
      squareOrderState: 'OPEN',
      squareFulfillmentState: 'RESERVED',
      paymentVerified: true,
      paymentIds: ['DEMO_PAY_102'],
      refundedCents: 0,
      refundStatus: 'none',
      refunds: [],
      customerName: 'Devon Morales (Sample)',
      pickupLocation: 'The Greenhouse',
      pickupAt: new Date(t2.getTime() + 15 * 60_000).toISOString(),
      pickupDateTime: f2.pickupDateTime,
      pickupDisplayTime: 'Scheduled pickup',
      lines: [
        {
          name: 'Honey Glow Matcha',
          quantity: 2,
          modifiers: ['Almond Milk (+$0.75)', 'Regular Sweet'],
          totalCents: 1600,
        },
        {
          name: 'Pink Cloud Croissant',
          quantity: 1,
          modifiers: [],
          totalCents: 600,
        },
      ],
      subtotalCents: 2200,
      taxCents: 182,
      discountCents: 0,
      tipCents: 0,
      totalCents: 2382,
      currency: 'USD',
    },
    {
      orderNo: 'AOM-DEMO-103',
      squareOrderId: 'DEMO_SQ_ORD_103',
      version: 3,
      createdAt: t3.toISOString(),
      timezone: 'America/Chicago',
      timezoneShort: f3.timezoneShort,
      placedDate: f3.placedDate,
      placedTime: f3.placedTime,
      status: 'ready_for_pickup',
      squareOrderState: 'OPEN',
      squareFulfillmentState: 'PREPARED',
      paymentVerified: true,
      paymentIds: ['DEMO_PAY_103'],
      refundedCents: 0,
      refundStatus: 'none',
      refunds: [],
      customerName: 'Maya Patel (Sample)',
      pickupLocation: 'The Blush House',
      pickupAt: new Date(t3.getTime() + 15 * 60_000).toISOString(),
      pickupDateTime: f3.pickupDateTime,
      pickupDisplayTime: 'Ready on pickup counter',
      lines: [
        {
          name: 'Dirty Little Matcha',
          quantity: 1,
          modifiers: ['Oat Milk (+$0.75)', 'Unsweetened'],
          totalCents: 875,
        },
      ],
      subtotalCents: 875,
      taxCents: 72,
      discountCents: 0,
      tipCents: 0,
      totalCents: 947,
      currency: 'USD',
    },
    {
      orderNo: 'AOM-DEMO-104',
      squareOrderId: 'DEMO_SQ_ORD_104',
      version: 4,
      createdAt: t4.toISOString(),
      timezone: 'America/Chicago',
      timezoneShort: f4.timezoneShort,
      placedDate: f4.placedDate,
      placedTime: f4.placedTime,
      status: 'completed',
      squareOrderState: 'COMPLETED',
      squareFulfillmentState: 'COMPLETED',
      paymentVerified: true,
      paymentIds: ['DEMO_PAY_104'],
      refundedCents: 0,
      refundStatus: 'none',
      refunds: [],
      customerName: 'Lucas Park (Sample)',
      pickupLocation: 'The Blush House',
      pickupAt: new Date(t4.getTime() + 15 * 60_000).toISOString(),
      pickupDateTime: f4.pickupDateTime,
      pickupDisplayTime: 'Picked up',
      lines: [
        {
          name: 'The Everyday Matcha',
          quantity: 1,
          modifiers: ['Whole Milk', 'Regular Sweet'],
          totalCents: 650,
        },
        {
          name: 'Matcha Cheesecake',
          quantity: 1,
          modifiers: [],
          totalCents: 650,
        },
      ],
      subtotalCents: 1300,
      taxCents: 107,
      discountCents: 0,
      tipCents: 0,
      totalCents: 1407,
      currency: 'USD',
    },
    {
      orderNo: 'AOM-DEMO-105',
      squareOrderId: 'DEMO_SQ_ORD_105',
      version: 1,
      createdAt: t5.toISOString(),
      timezone: 'America/Chicago',
      timezoneShort: f5.timezoneShort,
      placedDate: f5.placedDate,
      placedTime: f5.placedTime,
      status: 'awaiting_payment',
      squareOrderState: 'DRAFT',
      squareFulfillmentState: 'PROPOSED',
      paymentVerified: false,
      paymentIds: [],
      refundedCents: 0,
      refundStatus: 'none',
      refunds: [],
      customerName: 'Unpaid Test Checkout (Sample)',
      pickupLocation: 'The Blush House',
      pickupAt: new Date(t5.getTime() + 15 * 60_000).toISOString(),
      pickupDateTime: f5.pickupDateTime,
      pickupDisplayTime: 'Awaiting payment verification',
      lines: [
        {
          name: 'Blueberry Dream Matcha',
          quantity: 1,
          modifiers: ['Oat Milk (+$0.75)'],
          totalCents: 850,
        },
      ],
      subtotalCents: 850,
      taxCents: 70,
      discountCents: 0,
      tipCents: 0,
      totalCents: 920,
      currency: 'USD',
    },
  ];
}

export function buildShowcaseEmails(now = new Date()): SandboxEmailPreview[] {
  const ago = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  return [
    {
      id: 'demo-em-101',
      category: 'order_confirmed',
      reference: 'AOM-DEMO-101',
      toMasked: 'c***@example.invalid',
      from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
      subject: 'Your Art of Matcha order AOM-DEMO-101 is confirmed ♡',
      text: 'Hi Clara (Sample), your fictional demo order AOM-DEMO-101 (1× Strawberry Cloud Matcha, 1× Matcha Melt Cookie — $14.88) is in the barista queue at The Blush House. No real email was sent.',
      html: '<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Order Confirmed (Demo Preview)</h2><p>Hi Clara (Sample),</p><p>Your fictional pickup order <strong>AOM-DEMO-101</strong> at <strong>The Blush House</strong> has been verified.</p><ul><li>1 × Strawberry Cloud Matcha (Oat Milk, Light Sweet, Extra Matcha Shot)</li><li>1 × Matcha Melt Cookie</li></ul><p><strong>Total: $14.88</strong> · Demo data only — no real payment or email delivery occurred.</p></div>',
      provider: 'sandbox_sink',
      sentAt: ago(8),
    },
    {
      id: 'demo-em-102',
      category: 'order_ready',
      reference: 'AOM-DEMO-103',
      toMasked: 'm***@example.invalid',
      from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
      subject: 'Your Art of Matcha order AOM-DEMO-103 is ready for pickup!',
      text: 'Hi Maya (Sample), your Dirty Little Matcha is freshly whisked and waiting at The Blush House pickup counter. (Demo preview only.)',
      html: '<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Ready on the Counter! (Demo Preview)</h2><p>Hi Maya (Sample),</p><p>Your order <strong>AOM-DEMO-103</strong> (1 × Dirty Little Matcha) is freshly whisked and ready at <strong>The Blush House</strong>.</p><p style="font-size:12px;opacity:.7">Portfolio demo preview — no external email sent.</p></div>',
      provider: 'sandbox_sink',
      sentAt: ago(22),
    },
    {
      id: 'demo-em-103',
      category: 'reservation_confirmed',
      reference: 'RES-SAMPLE-BLUSH-102',
      toMasked: 'm***@example.invalid',
      from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
      subject: 'Table Confirmed at The Blush House — RES-SAMPLE-BLUSH-102',
      text: 'Hi Marcus (Sample), your table for 4 guests (Blush Booth 5) at 11:30 AM is confirmed. Modify or cancel up to 2 hours before seating. (Demo preview only.)',
      html: '<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Table Confirmed (Demo Preview)</h2><p>Hi Marcus (Sample), we reserved <strong>Blush Booth 5</strong> at <strong>The Blush House</strong> for 4 guests at 11:30 AM.</p><p>Free online changes up to 2 hours before seating.</p></div>',
      provider: 'sandbox_sink',
      sentAt: ago(55),
    },
    {
      id: 'demo-em-104',
      category: 'club_welcome',
      reference: 'CLUB-DEMO-001',
      toMasked: 'h***@example.invalid',
      from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
      subject: 'Welcome to The Matcha Club ♡',
      text: 'Welcome to The Matcha Club! Enjoy seasonal drops, birthday perks, and sample code WINTERMATCHA10. One-click unsubscribe included. (Demo preview only.)',
      html: '<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Welcome to The Matcha Club ♡</h2><p>Thank you for joining our fictional café loyalty list! Sample code: <strong>WINTERMATCHA10</strong>.</p><p style="font-size:12px;opacity:.7">Portfolio demo preview — no real subscriber stored or emailed.</p></div>',
      provider: 'sandbox_sink',
      sentAt: ago(110),
    },
  ];
}

function shiftIsoDate(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function buildShowcaseReservations(dateIso: string): Record<string, ReservationRecord[]> {
  const mkIsoFor = (dIso: string, hourCst: number, minute: number) =>
    `${dIso}T${String(hourCst + 6).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
  const mkIso = (hourCst: number, minute: number) => mkIsoFor(dateIso, hourCst, minute);
  const tomorrowIso = shiftIsoDate(dateIso, 1);
  const dayAfterIso = shiftIsoDate(dateIso, 2);
  const nowIso = new Date().toISOString();

  return {
    blush: [
      {
        reference: 'RES-SAMPLE-BLUSH-101',
        locationId: 'blush',
        locationName: 'The Blush House',
        status: 'seated',
        date: dateIso,
        startsAt: mkIso(10, 0),
        endsAt: mkIso(11, 0),
        localTime: '10:00 AM',
        durationMinutes: 60,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 2,
        tableId: 'blush-t1',
        tableLabel: 'Window Table 1',
        guestName: 'Hannah Sato (Sample)',
        guestEmail: 'hannah.sato@example.invalid',
        guestPhone: '(469) 555-0141',
        specialRequests: 'Window seat if available',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
      {
        reference: 'RES-SAMPLE-BLUSH-102',
        locationId: 'blush',
        locationName: 'The Blush House',
        status: 'confirmed',
        date: dateIso,
        startsAt: mkIso(11, 30),
        endsAt: mkIso(13, 0),
        localTime: '11:30 AM',
        durationMinutes: 90,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 4,
        tableId: 'blush-t5',
        tableLabel: 'Blush Booth 5',
        guestName: 'Marcus Reed (Sample)',
        guestEmail: 'marcus.reed@example.invalid',
        guestPhone: '(469) 555-0182',
        specialRequests: 'Birthday pastry plate',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
      {
        reference: 'RES-SAMPLE-BLUSH-103',
        locationId: 'blush',
        locationName: 'The Blush House',
        status: 'confirmed',
        date: dateIso,
        startsAt: mkIso(13, 30),
        endsAt: mkIso(15, 0),
        localTime: '1:30 PM',
        durationMinutes: 90,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 6,
        tableId: 'blush-t8',
        tableLabel: 'Matcha Salon Table 8',
        guestName: 'Priya Nair (Sample)',
        guestEmail: 'priya.nair@example.invalid',
        guestPhone: '(469) 555-0194',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
      {
        reference: 'RES-SAMPLE-BLUSH-104',
        locationId: 'blush',
        locationName: 'The Blush House',
        status: 'completed',
        date: dateIso,
        startsAt: mkIso(9, 0),
        endsAt: mkIso(10, 0),
        localTime: '9:00 AM',
        durationMinutes: 60,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 2,
        tableId: 'blush-t2',
        tableLabel: 'Window Table 2',
        guestName: 'Daniel Kim (Sample)',
        guestEmail: 'daniel.kim@example.invalid',
        guestPhone: '(469) 555-0117',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
      {
        reference: 'RES-SAMPLE-BLUSH-105',
        locationId: 'blush',
        locationName: 'The Blush House',
        status: 'confirmed',
        date: tomorrowIso,
        startsAt: mkIsoFor(tomorrowIso, 14, 0),
        endsAt: mkIsoFor(tomorrowIso, 15, 30),
        localTime: '2:00 PM',
        durationMinutes: 90,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 4,
        tableId: 'blush-t6',
        tableLabel: 'Blush Booth 6',
        guestName: 'Elena Alvarez (Sample)',
        guestEmail: 'elena.alvarez@example.invalid',
        guestPhone: '(469) 555-0198',
        specialRequests: 'Matcha flight tasting for 4',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
    ],
    greenhouse: [
      {
        reference: 'RES-SAMPLE-GREEN-201',
        locationId: 'greenhouse',
        locationName: 'The Greenhouse',
        status: 'confirmed',
        date: dateIso,
        startsAt: mkIso(10, 30),
        endsAt: mkIso(11, 30),
        localTime: '10:30 AM',
        durationMinutes: 60,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 2,
        tableId: 'gh-t1',
        tableLabel: 'Fern Nook 1',
        guestName: 'Olivia Brooks (Sample)',
        guestEmail: 'olivia.brooks@example.invalid',
        guestPhone: '(469) 555-0155',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
      {
        reference: 'RES-SAMPLE-GREEN-202',
        locationId: 'greenhouse',
        locationName: 'The Greenhouse',
        status: 'seated',
        date: dateIso,
        startsAt: mkIso(12, 0),
        endsAt: mkIso(13, 30),
        localTime: '12:00 PM',
        durationMinutes: 90,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 4,
        tableId: 'gh-t4',
        tableLabel: 'Sunroom Table 4',
        guestName: 'Liam Foster (Sample)',
        guestEmail: 'liam.foster@example.invalid',
        guestPhone: '(469) 555-0163',
        specialRequests: 'Oat milk tasting flight',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
      {
        reference: 'RES-SAMPLE-GREEN-203',
        locationId: 'greenhouse',
        locationName: 'The Greenhouse',
        status: 'confirmed',
        date: dayAfterIso,
        startsAt: mkIsoFor(dayAfterIso, 11, 0),
        endsAt: mkIsoFor(dayAfterIso, 12, 0),
        localTime: '11:00 AM',
        durationMinutes: 60,
        turnoverBufferMinutes: 15,
        timezone: 'America/Chicago',
        partySize: 2,
        tableId: 'gh-t3',
        tableLabel: 'Glass Alcove 3',
        guestName: 'Noah Bennett-Test (Sample)',
        guestEmail: 'noah.guest@example.invalid',
        guestPhone: '(469) 555-0174',
        specialRequests: 'Quiet corner table',
        createdAt: nowIso,
        updatedAt: nowIso,
        isPlaceholderConfig: true,
      },
    ],
  };
}

export function buildInitialShowcaseAudit(): ReservationAuditEntry[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 102,
      occurredAt: nowIso,
      actorEmail: 'mia.parker@artofmatcha.example',
      actorRole: 'host',
      action: 'status_changed',
      targetReference: 'RES-SAMPLE-BLUSH-101',
      summary: 'confirmed → seated (Sample)',
    },
    {
      id: 101,
      occurredAt: nowIso,
      actorEmail: 'sophia.bennett@artofmatcha.example',
      actorRole: 'owner',
      action: 'date_blocked',
      targetReference: '2026-11-26',
      summary: 'Closed for Thanksgiving (Sample)',
    },
  ];
}

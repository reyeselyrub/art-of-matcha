import type { SandboxEmailPreview } from '../../worker/notifications/sandboxEmailLog';
import {
  buildDefaultSandboxReservationPolicies,
  computeCandidateSlots,
  countAvailableTables,
} from '../../worker/reservations/policy';
import type {
  ReservationAuditEntry,
  ReservationAvailabilityResponse,
  ReservationRecord,
  ReservationSlot,
  ReservationStatus,
  TableInventoryItem,
  WeeklyReservationHours,
} from '../../worker/reservations/types';
import type { StaffRole } from '../../worker/staff/auth';
import type {
  StaffOrderAppStatus,
  StaffOrderSummary,
  StaffOrderTargetStatus,
} from '../../worker/staff/operationsService';
import {
  buildInitialShowcaseAudit,
  buildShowcaseCatalog,
  buildShowcaseEmails,
  buildShowcaseOrders,
  buildShowcaseReservations,
  SHOWCASE_HOURS,
  SHOWCASE_LAST_SEATING_CUTOFF,
  SHOWCASE_ROSTER,
  SHOWCASE_TABLES,
  showcasePermissionsFor,
  type DemoCatalogItem,
  type ShowcaseRosterMember,
} from '../data/demoStaffData';
import { STORAGE_KEYS } from '../config/site';
import { createStore, useStore } from '../lib/createStore';
import { demoModeStore, listSessionDemoReservations } from './demoMode';
import { syncDemoMenuOverlay } from './menu';
import type { Order } from '../services/orderService';

/**
 * Isolated Per-Visitor Owner Demo Sandbox (`sessionStorage`, 30-min sliding TTL, hard caps).
 *
 * Security & Cost Guarantees:
 *   - Runs 100% inside the visitor's own browser tab (`sessionStorage` key `aom_demo_owner_sandbox_v1`).
 *   - Makes ZERO network calls to `/api/staff/*`, Square, Resend, KV, or Durable Objects ($0/mo).
 *   - Never mints or stores any staff authentication cookie, JWT, or Bearer token.
 *   - Enforces the exact 5-role permission matrix client-side for realistic RBAC exploration.
 *   - Automatically expires after 30 minutes of inactivity, vanishes on tab close, and resets in 1 click.
 */

export const DEMO_SANDBOX_STORAGE_KEY = 'aom_demo_owner_sandbox_v1';
export const DEMO_SANDBOX_TTL_MS = 30 * 60_000;

export const DEMO_CAPS = {
  maxOrders: 25,
  maxReservationsPerLoc: 25,
  maxTablesPerLoc: 20,
  maxBlockedPerLoc: 20,
  maxTeamMembers: 15,
  maxAuditEntries: 50,
  maxEmailPreviews: 40,
} as const;

export interface DemoBlockedDate {
  date: string;
  reason: string;
}

export interface DemoStaffSandboxState {
  version: 1;
  entered: boolean;
  activeRole: StaffRole;
  createdAt: number;
  lastActivityAt: number;
  expiresAt: number;
  orders: StaffOrderSummary[];
  reservationsByLoc: Record<string, ReservationRecord[]>;
  tablesByLoc: Record<string, TableInventoryItem[]>;
  hoursByLoc: Record<string, WeeklyReservationHours>;
  lastSeatingCutoffByLoc: Record<string, number>;
  blockedDatesByLoc: Record<string, DemoBlockedDate[]>;
  catalogItems: DemoCatalogItem[];
  team: ShowcaseRosterMember[];
  emails: SandboxEmailPreview[];
  audit: ReservationAuditEntry[];
}

export interface DemoActionResult {
  ok: boolean;
  message: string;
}

export interface DemoSalesSummary {
  grossCollectedCents: number;
  refundsTotalCents: number;
  netCollectedCents: number;
  taxCollectedCents: number;
  paidOrderCount: number;
  unpaidOrderCount: number;
  canceledOrderCount: number;
  refundCount: number;
  itemSales: { name: string; quantitySold: number; grossCents: number }[];
  recentRefunds: {
    id: string;
    orderNo: string;
    customerName: string;
    amountCents: number;
    status: string;
    reason?: string;
    createdAt?: string;
  }[];
}

function cafeTodayIso(now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Chicago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function cloneTables(): Record<string, TableInventoryItem[]> {
  return {
    blush: SHOWCASE_TABLES.blush.map((t) => ({ ...t })),
    greenhouse: SHOWCASE_TABLES.greenhouse.map((t) => ({ ...t })),
  };
}

function cloneHours(): Record<string, WeeklyReservationHours> {
  const copy = (h: WeeklyReservationHours) =>
    Object.fromEntries(
      Object.entries(h).map(([k, v]) => [Number(k), v ? { ...v } : null]),
    ) as WeeklyReservationHours;
  return {
    blush: copy(SHOWCASE_HOURS.blush),
    greenhouse: copy(SHOWCASE_HOURS.greenhouse),
  };
}

function defaultBlockedDates(): Record<string, DemoBlockedDate[]> {
  return {
    blush: [
      { date: '2026-11-26', reason: 'Closed for Thanksgiving.' },
      { date: '2026-12-25', reason: 'Closed for Christmas.' },
    ],
    greenhouse: [
      { date: '2026-11-26', reason: 'Closed for Thanksgiving.' },
      { date: '2026-12-25', reason: 'Closed for Christmas.' },
    ],
  };
}

export function createInitialDemoSandbox(nowMs = Date.now(), entered = false): DemoStaffSandboxState {
  const now = new Date(nowMs);
  return {
    version: 1,
    entered,
    activeRole: 'owner',
    createdAt: nowMs,
    lastActivityAt: nowMs,
    expiresAt: nowMs + DEMO_SANDBOX_TTL_MS,
    orders: buildShowcaseOrders(now),
    reservationsByLoc: buildShowcaseReservations(cafeTodayIso(now)),
    tablesByLoc: cloneTables(),
    hoursByLoc: cloneHours(),
    lastSeatingCutoffByLoc: { ...SHOWCASE_LAST_SEATING_CUTOFF },
    blockedDatesByLoc: defaultBlockedDates(),
    catalogItems: buildShowcaseCatalog(),
    team: SHOWCASE_ROSTER.map((m) => ({ ...m })),
    emails: buildShowcaseEmails(now),
    audit: buildInitialShowcaseAudit(),
  };
}

function readStoredSandbox(nowMs = Date.now()): DemoStaffSandboxState {
  if (typeof window === 'undefined') return createInitialDemoSandbox(nowMs, false);
  try {
    const raw = window.sessionStorage.getItem(DEMO_SANDBOX_STORAGE_KEY);
    if (!raw) return createInitialDemoSandbox(nowMs, false);
    const parsed = JSON.parse(raw) as Partial<DemoStaffSandboxState> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.expiresAt !== 'number' ||
      nowMs > parsed.expiresAt ||
      !Array.isArray(parsed.orders) ||
      !Array.isArray(parsed.catalogItems) ||
      !Array.isArray(parsed.team)
    ) {
      window.sessionStorage.removeItem(DEMO_SANDBOX_STORAGE_KEY);
      return createInitialDemoSandbox(nowMs, false);
    }
    return {
      ...(parsed as DemoStaffSandboxState),
      lastSeatingCutoffByLoc:
        parsed.lastSeatingCutoffByLoc && typeof parsed.lastSeatingCutoffByLoc === 'object'
          ? { ...SHOWCASE_LAST_SEATING_CUTOFF, ...parsed.lastSeatingCutoffByLoc }
          : { ...SHOWCASE_LAST_SEATING_CUTOFF },
    };
  } catch {
    return createInitialDemoSandbox(nowMs, false);
  }
}

function persistSandbox(state: DemoStaffSandboxState): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(DEMO_SANDBOX_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore storage quota errors in restricted browsing */
  }
}

export const demoStaffSandboxStore = createStore<DemoStaffSandboxState>(readStoredSandbox());

function commit(
  updater: (prev: DemoStaffSandboxState, nowMs: number) => DemoStaffSandboxState,
  nowMs = Date.now(),
): DemoStaffSandboxState {
  let cur = demoStaffSandboxStore.get();
  if (nowMs > cur.expiresAt) {
    cur = createInitialDemoSandbox(nowMs, cur.entered);
  }
  const next = updater(cur, nowMs);
  const stamped: DemoStaffSandboxState = {
    ...next,
    lastActivityAt: nowMs,
    expiresAt: nowMs + DEMO_SANDBOX_TTL_MS,
  };
  demoStaffSandboxStore.set(stamped);
  persistSandbox(stamped);
  syncDemoMenuOverlay();
  return stamped;
}

function activeActor(state: DemoStaffSandboxState) {
  const member =
    state.team.find((m) => m.role === state.activeRole && m.active) ??
    SHOWCASE_ROSTER.find((m) => m.role === state.activeRole) ??
    SHOWCASE_ROSTER[0];
  return {
    member,
    permissions: showcasePermissionsFor(state.activeRole),
  };
}

function appendAudit(
  prev: ReservationAuditEntry[],
  actorEmail: string,
  actorRole: StaffRole,
  action: ReservationAuditEntry['action'],
  targetReference: string,
  summary: string,
  nowMs: number,
): ReservationAuditEntry[] {
  const entry: ReservationAuditEntry = {
    id: nowMs + Math.floor(Math.random() * 1000),
    occurredAt: new Date(nowMs).toISOString(),
    actorEmail,
    actorRole,
    action,
    targetReference,
    summary,
  };
  return [entry, ...prev].slice(0, DEMO_CAPS.maxAuditEntries);
}

function appendEmail(
  prev: SandboxEmailPreview[],
  item: SandboxEmailPreview,
): SandboxEmailPreview[] {
  return [item, ...prev].slice(0, DEMO_CAPS.maxEmailPreviews);
}

function parseCents(moneyStr: string | undefined): number {
  if (!moneyStr) return 0;
  const num = Number(moneyStr.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
}

/**
 * Merges any Demo Checkout order (`aom_last_order_v1`) and Demo Reservations (`aom_demo_reservations_v1`)
 * created by the visitor on the public storefront into Sophia Bennett's Owner Demo dashboard.
 */
export function syncVisitorStorefrontDemoActivity(nowMs = Date.now()): void {
  if (typeof window === 'undefined') return;

  // 1. Check for a visitor-placed Demo Checkout order
  let visitorOrder: Order | null = null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEYS.lastOrder);
    if (raw) {
      const parsed = JSON.parse(raw) as Order | null;
      if (parsed && parsed.isDemo === true && typeof parsed.no === 'string') {
        visitorOrder = parsed;
      }
    }
  } catch {
    /* ignore */
  }

  // 2. Check for visitor-placed Demo Reservations
  const visitorReservations = listSessionDemoReservations();

  if (!visitorOrder && visitorReservations.length === 0) return;

  commit((prev) => {
    let orders = prev.orders;
    let emails = prev.emails;
    let changed = false;

    if (visitorOrder && !orders.some((o) => o.orderNo === visitorOrder!.no) && orders.length < DEMO_CAPS.maxOrders) {
      const created = new Date(visitorOrder.createdAt || nowMs);
      const totalCents = parseCents(visitorOrder.totalStr);
      const subtotalCents = parseCents(visitorOrder.subtotalStr) || totalCents;
      const taxCents = parseCents(visitorOrder.taxStr);
      const tz = 'America/Chicago';
      const placedDate = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }).format(created);
      const clock = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(created);
      const mapped: StaffOrderSummary = {
        orderNo: visitorOrder.no,
        squareOrderId: `DEMO_VISITOR_${visitorOrder.no}`,
        version: 1,
        createdAt: created.toISOString(),
        timezone: tz,
        timezoneShort: 'CST',
        placedDate,
        placedTime: `${clock} CST`,
        status: 'paid',
        squareOrderState: 'OPEN',
        squareFulfillmentState: 'PROPOSED',
        paymentVerified: true,
        paymentIds: [`DEMO_PAY_${visitorOrder.no}`],
        refundedCents: 0,
        refundStatus: 'none',
        refunds: [],
        customerName: `${visitorOrder.name} (Your Demo Order)`,
        pickupLocation: visitorOrder.locationName || 'The Blush House',
        pickupAt: visitorOrder.pickupAt,
        pickupDateTime: `${placedDate} · ${visitorOrder.time}`,
        pickupDisplayTime: visitorOrder.time,
        lines: visitorOrder.items.map((it) => ({
          name: it.name,
          quantity: it.qty,
          modifiers: it.opts ? it.opts.split(' · ').filter(Boolean) : [],
          totalCents: parseCents(it.lineStr),
        })),
        subtotalCents,
        taxCents,
        discountCents: 0,
        tipCents: 0,
        totalCents,
        currency: 'USD',
      };
      orders = [mapped, ...orders].slice(0, DEMO_CAPS.maxOrders);
      emails = appendEmail(emails, {
        id: `demo-em-ord-${visitorOrder.no}`,
        category: 'order_confirmed',
        reference: visitorOrder.no,
        toMasked: 'visitor@example.invalid',
        from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
        subject: `Your Art of Matcha demo order ${visitorOrder.no} is confirmed ♡`,
        text: `Hi ${visitorOrder.name}, your browser-only demo order ${visitorOrder.no} (${visitorOrder.totalStr}) at ${mapped.pickupLocation} was received in Sophia Bennett's Owner Demo.`,
        html: `<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Demo Order Confirmed</h2><p>Hi ${visitorOrder.name},</p><p>Your browser-session demo order <strong>${visitorOrder.no}</strong> (${visitorOrder.totalStr}) at <strong>${mapped.pickupLocation}</strong> is ready to explore inside the Owner Demo.</p></div>`,
        provider: 'sandbox_sink',
        sentAt: created.toISOString(),
      });
      changed = true;
    }

    const reservationsByLoc = { ...prev.reservationsByLoc };
    for (const r of visitorReservations) {
      const locKey = r.locationId === 'greenhouse' ? 'greenhouse' : 'blush';
      const existingList = reservationsByLoc[locKey] ?? [];
      if (
        !existingList.some((x) => x.reference === r.reference) &&
        existingList.length < DEMO_CAPS.maxReservationsPerLoc
      ) {
        reservationsByLoc[locKey] = [
          { ...r, guestName: `${r.guestName} (Your Demo Booking)` },
          ...existingList,
        ].slice(0, DEMO_CAPS.maxReservationsPerLoc);
        changed = true;
      }
    }

    return changed ? { ...prev, orders, reservationsByLoc, emails } : prev;
  }, nowMs);
}

export function enterOwnerDemo(role: StaffRole = 'owner', nowMs = Date.now()): void {
  commit((prev) => ({ ...prev, entered: true, activeRole: role }), nowMs);
  syncVisitorStorefrontDemoActivity(nowMs);
}

export function exitOwnerDemo(nowMs = Date.now()): void {
  commit((prev) => ({ ...prev, entered: false }), nowMs);
}

export function switchDemoRole(role: StaffRole, nowMs = Date.now()): void {
  commit((prev) => ({ ...prev, activeRole: role }), nowMs);
}

export function resetDemoStaffSandbox(keepEntered = true, nowMs = Date.now()): void {
  const fresh = createInitialDemoSandbox(nowMs, keepEntered);
  demoStaffSandboxStore.set(fresh);
  persistSandbox(fresh);
  syncDemoMenuOverlay();
}

export function checkAndExpireDemoSandbox(nowMs = Date.now()): boolean {
  const cur = demoStaffSandboxStore.get();
  if (nowMs > cur.expiresAt) {
    const fresh = createInitialDemoSandbox(nowMs, false);
    demoStaffSandboxStore.set(fresh);
    persistSandbox(fresh);
    syncDemoMenuOverlay();
    return true;
  }
  return false;
}

export function updateDemoOrderStatus(
  orderNo: string,
  target: StaffOrderTargetStatus,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.updateOrderStatus) {
    return {
      ok: false,
      message: `Permission enforced: ${member.displayName} (${member.label}) has read-only access to the order queue.`,
    };
  }
  const order = cur.orders.find((o) => o.orderNo === orderNo);
  if (!order) return { ok: false, message: `Sample order ${orderNo} not found.` };

  // Enforce the exact unpaid-order prep block from the real backend!
  if (!order.paymentVerified && (target === 'preparing' || target === 'ready_for_pickup' || target === 'completed')) {
    return {
      ok: false,
      message: `Safety guard active: Unpaid order ${orderNo} is blocked from preparation until payment is verified (matching real backend 422 payment_required).`,
    };
  }

  const fulfillmentMap: Record<StaffOrderTargetStatus, string> = {
    preparing: 'RESERVED',
    ready_for_pickup: 'PREPARED',
    completed: 'COMPLETED',
    canceled: 'CANCELED',
  };
  const nextStatus: StaffOrderAppStatus = target;

  commit((prev) => {
    const orders = prev.orders.map((o) =>
      o.orderNo === orderNo
        ? {
            ...o,
            status: nextStatus,
            version: o.version + 1,
            squareOrderState: target === 'completed' ? 'COMPLETED' : target === 'canceled' ? 'CANCELED' : 'OPEN',
            squareFulfillmentState: fulfillmentMap[target],
          }
        : o,
    );
    let emails = prev.emails;
    if (target === 'ready_for_pickup') {
      emails = appendEmail(emails, {
        id: `demo-em-ready-${orderNo}-${nowMs}`,
        category: 'order_ready',
        reference: orderNo,
        toMasked: 'sample***@example.invalid',
        from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
        subject: `Your Art of Matcha order ${orderNo} is ready for pickup!`,
        text: `Hi ${order.customerName}, your demo order ${orderNo} is freshly whisked and waiting at ${order.pickupLocation}. (Isolated browser preview — no real email sent.)`,
        html: `<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Ready on the Counter! (Demo Preview)</h2><p>Hi ${order.customerName},</p><p>Your demo order <strong>${orderNo}</strong> is ready for pickup at <strong>${order.pickupLocation}</strong>.</p><p style="font-size:12px;opacity:.7">Generated inside your isolated browser demo — no external email sent.</p></div>`,
        provider: 'sandbox_sink',
        sentAt: new Date(nowMs).toISOString(),
      });
    }
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'status_changed',
      orderNo,
      `Order ${order.status} → ${nextStatus} (Sample)`,
      nowMs,
    );
    return { ...prev, orders, emails, audit };
  }, nowMs);

  return {
    ok: true,
    message:
      target === 'ready_for_pickup'
        ? `Sample order ${orderNo} marked Ready for Pickup — a Ready-for-Pickup preview was added to Email Previews (isolated browser demo).`
        : `Sample order ${orderNo} updated to "${target.replace(/_/g, ' ')}" (isolated browser demo).`,
  };
}

export function issueDemoRefund(
  orderNo: string,
  reason = 'Sample owner refund in Portfolio Demo',
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.issueRefund) {
    return {
      ok: false,
      message: `Permission enforced: ${member.displayName} (${member.label}) cannot issue refunds (Owner or Café Manager required).`,
    };
  }
  const order = cur.orders.find((o) => o.orderNo === orderNo);
  if (!order) return { ok: false, message: `Sample order ${orderNo} not found.` };
  if (!order.paymentVerified) {
    return { ok: false, message: `Cannot refund unpaid sample order ${orderNo}.` };
  }
  if (order.refundStatus === 'full') {
    return { ok: false, message: `Sample order ${orderNo} has already been fully refunded.` };
  }

  const refundId = `DEMO_REF_${nowMs.toString(36).toUpperCase()}`;
  const cleanReason = reason.trim().slice(0, 140) || 'Sample owner refund in Portfolio Demo';

  commit((prev) => {
    const orders = prev.orders.map((o) =>
      o.orderNo === orderNo
        ? {
            ...o,
            refundedCents: o.totalCents,
            refundStatus: 'full' as const,
            latestRefundStatus: 'DEMO_COMPLETED',
            refunds: [
              {
                id: refundId,
                status: 'DEMO_COMPLETED',
                amountCents: o.totalCents,
                createdAt: new Date(nowMs).toISOString(),
                reason: cleanReason,
              },
              ...o.refunds,
            ],
          }
        : o,
    );
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'status_changed',
      orderNo,
      `Sample refund ${refundId} issued (${cleanReason}) — zero Square API calls`,
      nowMs,
    );
    return { ...prev, orders, audit };
  }, nowMs);

  return {
    ok: true,
    message: `Sample refund ${refundId} recorded on ${orderNo} (isolated browser state only — no Square API call or money moved). Reports & Sales updated.`,
  };
}

export function updateDemoReservationStatus(
  locationId: string,
  reference: string,
  nextStatus: ReservationStatus,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.updateReservationStatus) {
    return {
      ok: false,
      message: `Permission enforced: ${member.displayName} (${member.label}) has read-only reservation access.`,
    };
  }
  const list = cur.reservationsByLoc[locationId] ?? [];
  const existing = list.find((r) => r.reference === reference);
  if (!existing) return { ok: false, message: `Sample reservation ${reference} not found.` };

  commit((prev) => {
    const reservationsByLoc = {
      ...prev.reservationsByLoc,
      [locationId]: (prev.reservationsByLoc[locationId] ?? []).map((r) =>
        r.reference === reference ? { ...r, status: nextStatus, updatedAt: new Date(nowMs).toISOString() } : r,
      ),
    };
    let emails = prev.emails;
    if (nextStatus === 'cancelled') {
      emails = appendEmail(emails, {
        id: `demo-em-res-${reference}-${nowMs}`,
        category: 'reservation_cancelled',
        reference,
        toMasked: 'sample***@example.invalid',
        from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
        subject: `Reservation Cancelled — ${reference} (Demo Preview)`,
        text: `Hi ${existing.guestName}, sample reservation ${reference} at ${existing.locationName} was cancelled in the portfolio demo.`,
        html: `<div style="font-family:sans-serif;padding:20px;background:#FFF9F1;color:#302B28"><h2 style="color:#34472C;margin-top:0">Reservation Cancelled (Demo Preview)</h2><p>Sample booking <strong>${reference}</strong> (${existing.tableLabel}) was released in your browser session.</p></div>`,
        provider: 'sandbox_sink',
        sentAt: new Date(nowMs).toISOString(),
      });
    }
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'status_changed',
      reference,
      `Reservation ${existing.status} → ${nextStatus} (Sample)`,
      nowMs,
    );
    return { ...prev, reservationsByLoc, emails, audit };
  }, nowMs);

  return {
    ok: true,
    message: `Sample reservation ${reference} updated to "${nextStatus.replace('_', ' ')}" (isolated browser demo).`,
  };
}

export function saveDemoLocationSettings(
  locationId: string,
  tables: TableInventoryItem[],
  weeklyHours: WeeklyReservationHours,
  lastSeatingMinutesBeforeClose?: number,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageSettings) {
    return {
      ok: false,
      message: `Permission enforced: Only the Owner role can edit table inventory and reservation hours (${member.label} is read-only).`,
    };
  }
  if (tables.length < 1) {
    return { ok: false, message: 'At least one table must remain configured.' };
  }
  if (tables.length > DEMO_CAPS.maxTablesPerLoc) {
    return {
      ok: false,
      message: `Demo cap reached: maximum ${DEMO_CAPS.maxTablesPerLoc} sample tables per café.`,
    };
  }
  const cleaned = tables.map((t) => {
    const min = Math.max(1, Math.min(12, Math.floor(Number(t.minSeats) || 1)));
    const max = Math.max(min, Math.min(12, Math.floor(Number(t.maxSeats) || min)));
    return { ...t, label: t.label.trim().slice(0, 48) || t.id, minSeats: min, maxSeats: max };
  });

  // Validate open < close for every enabled day
  const cleanedHours: WeeklyReservationHours = {};
  for (let dow = 0; dow <= 6; dow++) {
    const win = weeklyHours[dow];
    if (!win) {
      cleanedHours[dow] = null;
      continue;
    }
    const openStr = String(win.open ?? '').trim();
    const closeStr = String(win.close ?? '').trim();
    if (!/^\d{2}:\d{2}$/.test(openStr) || !/^\d{2}:\d{2}$/.test(closeStr) || openStr >= closeStr) {
      return {
        ok: false,
        message: 'Each open day must have a valid reservation start time earlier than its end time.',
      };
    }
    cleanedHours[dow] = { open: openStr, close: closeStr };
  }

  const nextCutoff =
    lastSeatingMinutesBeforeClose !== undefined
      ? Math.max(0, Math.min(240, Math.floor(Number(lastSeatingMinutesBeforeClose))))
      : (cur.lastSeatingCutoffByLoc[locationId] ?? 60);

  commit((prev) => {
    const tablesByLoc = { ...prev.tablesByLoc, [locationId]: cleaned };
    const hoursByLoc = { ...prev.hoursByLoc, [locationId]: cleanedHours };
    const lastSeatingCutoffByLoc = { ...prev.lastSeatingCutoffByLoc, [locationId]: nextCutoff };
    const activeCnt = cleaned.filter((t) => t.active).length;
    const seatsCnt = cleaned.filter((t) => t.active).reduce((s, t) => s + t.maxSeats, 0);
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'settings_updated',
      locationId,
      `Updated sample tables (${activeCnt} active · ${seatsCnt} seats), weekly reservation hours, and last-seating cutoff (${nextCutoff}m before close)`,
      nowMs,
    );
    return { ...prev, tablesByLoc, hoursByLoc, lastSeatingCutoffByLoc, audit };
  }, nowMs);

  const activeCnt = cleaned.filter((t) => t.active).length;
  const seatsCnt = cleaned.filter((t) => t.active).reduce((s, t) => s + t.maxSeats, 0);
  return {
    ok: true,
    message: `Saved sample tables (${activeCnt} active · ${seatsCnt} seats), reservation hours, and ${nextCutoff}-min last-seating cutoff. Customer availability preview and storefront booking slots are updated in this browser tab.`,
  };
}

export function recordDemoExportAudit(
  datasetLabel: string,
  format: 'csv' | 'xlsx' | 'json',
  rowCount: number,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.exportData) {
    return {
      ok: false,
      message: `Permission enforced: Only the Owner role can export café records (${member.label} is not authorized).`,
    };
  }
  commit((prev) => {
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'data_exported',
      datasetLabel,
      `Exported ${rowCount} sample ${datasetLabel} records (${format.toUpperCase()})`,
      nowMs,
    );
    return { ...prev, audit };
  }, nowMs);

  return {
    ok: true,
    message: `Exported ${rowCount} sample ${datasetLabel} record${rowCount === 1 ? '' : 's'} as ${format.toUpperCase()} (fictional portfolio demo data only).`,
  };
}

export function addDemoBlockedDate(
  locationId: string,
  date: string,
  reason: string,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageBlockedDates) {
    return {
      ok: false,
      message: `Permission enforced: ${member.displayName} (${member.label}) cannot block dates.`,
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, message: 'Please choose a valid YYYY-MM-DD date.' };
  }
  const list = cur.blockedDatesByLoc[locationId] ?? [];
  if (list.some((d) => d.date === date)) {
    return { ok: false, message: `${date} is already blocked in this demo.` };
  }
  if (list.length >= DEMO_CAPS.maxBlockedPerLoc) {
    return { ok: false, message: `Demo cap reached: maximum ${DEMO_CAPS.maxBlockedPerLoc} blocked dates per café.` };
  }
  const cleanReason = reason.trim().slice(0, 120) || 'Café closure (Sample)';

  commit((prev) => {
    const blockedDatesByLoc = {
      ...prev.blockedDatesByLoc,
      [locationId]: [...(prev.blockedDatesByLoc[locationId] ?? []), { date, reason: cleanReason }].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
    };
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'date_blocked',
      date,
      `${cleanReason} (${locationId}, Sample)`,
      nowMs,
    );
    return { ...prev, blockedDatesByLoc, audit };
  }, nowMs);

  return { ok: true, message: `Blocked ${date} (${cleanReason}) in isolated browser demo.` };
}

export function removeDemoBlockedDate(
  locationId: string,
  date: string,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageBlockedDates) {
    return {
      ok: false,
      message: `Permission enforced: ${member.displayName} (${member.label}) cannot remove blocked dates.`,
    };
  }
  commit((prev) => {
    const blockedDatesByLoc = {
      ...prev.blockedDatesByLoc,
      [locationId]: (prev.blockedDatesByLoc[locationId] ?? []).filter((d) => d.date !== date),
    };
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'date_unblocked',
      date,
      `Unblocked ${date} (${locationId}, Sample)`,
      nowMs,
    );
    return { ...prev, blockedDatesByLoc, audit };
  }, nowMs);

  return { ok: true, message: `Unblocked ${date} in isolated browser demo.` };
}

export function updateDemoCatalogItem(
  pid: string,
  patch: { priceCents?: number; available?: boolean },
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageCatalog) {
    return {
      ok: false,
      message: `Permission enforced: ${member.displayName} (${member.label}) cannot edit menu prices or availability.`,
    };
  }
  const existing = cur.catalogItems.find((i) => i.id === pid);
  if (!existing) return { ok: false, message: `Sample menu item "${pid}" not found.` };

  let nextPrice = existing.priceCents;
  if (patch.priceCents !== undefined) {
    if (!Number.isInteger(patch.priceCents) || patch.priceCents < 50 || patch.priceCents > 5000) {
      return { ok: false, message: 'Sample price must be between $0.50 and $50.00.' };
    }
    nextPrice = patch.priceCents;
  }
  const nextAvail = patch.available !== undefined ? patch.available : existing.available;

  commit((prev) => {
    const catalogItems = prev.catalogItems.map((item) =>
      item.id === pid ? { ...item, priceCents: nextPrice, available: nextAvail } : item,
    );
    const changes: string[] = [];
    if (nextPrice !== existing.priceCents) {
      changes.push(`price $${(existing.priceCents / 100).toFixed(2)} → $${(nextPrice / 100).toFixed(2)}`);
    }
    if (nextAvail !== existing.available) {
      changes.push(nextAvail ? 'marked In Stock' : 'marked Sold Out');
    }
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'settings_updated',
      pid,
      `${existing.name}: ${changes.join(', ') || 'updated'} (Sample — browser session only)`,
      nowMs,
    );
    return { ...prev, catalogItems, audit };
  }, nowMs);

  return {
    ok: true,
    message: `Updated ${existing.name} in your browser demo session — visit /menu in this tab to see it live (never touches Square).`,
  };
}

export function inviteDemoTeamMember(
  input: { displayName: string; role: StaffRole },
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageSettings) {
    return {
      ok: false,
      message: `Permission enforced: Only the Owner role can invite employees.`,
    };
  }
  if (cur.team.length >= DEMO_CAPS.maxTeamMembers) {
    return { ok: false, message: `Demo cap reached: maximum ${DEMO_CAPS.maxTeamMembers} sample employees.` };
  }
  const cleanName = input.displayName.trim().slice(0, 48);
  if (cleanName.length < 2) {
    return { ok: false, message: 'Enter an employee name (at least 2 characters).' };
  }
  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '') || 'staff';
  const email = `${slug}.${nowMs.toString(36).slice(-3)}@artofmatcha.example`;
  const roleLabelMap: Record<StaffRole, string> = {
    owner: 'Owner',
    manager: 'Café Manager',
    shift_lead: 'Shift Lead',
    host: 'Host',
    barista: 'Barista',
  };
  const newMember: ShowcaseRosterMember = {
    id: `staff-demo-${nowMs.toString(36)}`,
    role: input.role,
    displayName: `${cleanName} (Sample)`,
    email,
    label: roleLabelMap[input.role],
    responsibilities: `Invited sample ${roleLabelMap[input.role]} (isolated browser demo)`,
    active: true,
    isCore: false,
  };

  commit((prev) => {
    const team = [...prev.team, newMember];
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'settings_updated',
      newMember.email,
      `Invited sample employee ${newMember.displayName} as ${newMember.label}`,
      nowMs,
    );
    return { ...prev, team, audit };
  }, nowMs);

  return {
    ok: true,
    message: `Added sample employee ${newMember.displayName} (${newMember.label}) in isolated browser demo (no real email or account created).`,
  };
}

export function updateDemoTeamMemberRole(
  memberId: string,
  nextRole: StaffRole,
  nowMs = Date.now(),
): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageSettings) {
    return { ok: false, message: 'Permission enforced: Only the Owner role can change employee roles.' };
  }
  const target = cur.team.find((m) => m.id === memberId);
  if (!target) return { ok: false, message: 'Sample employee not found.' };
  if (target.id === 'staff-owner-1') {
    return { ok: false, message: 'Primary demo owner Sophia Bennett remains Owner so you never lock yourself out of the demo.' };
  }
  const roleLabelMap: Record<StaffRole, string> = {
    owner: 'Owner',
    manager: 'Café Manager',
    shift_lead: 'Shift Lead',
    host: 'Host',
    barista: 'Barista',
  };

  commit((prev) => {
    const team = prev.team.map((m) =>
      m.id === memberId ? { ...m, role: nextRole, label: roleLabelMap[nextRole] } : m,
    );
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'settings_updated',
      target.email,
      `Changed ${target.displayName} role ${target.label} → ${roleLabelMap[nextRole]} (Sample)`,
      nowMs,
    );
    return { ...prev, team, audit };
  }, nowMs);

  return { ok: true, message: `Updated ${target.displayName} to ${roleLabelMap[nextRole]} (isolated browser demo).` };
}

export function toggleDemoTeamMemberAccess(memberId: string, nowMs = Date.now()): DemoActionResult {
  const cur = demoStaffSandboxStore.get();
  const { member, permissions } = activeActor(cur);
  if (!permissions.manageSettings) {
    return { ok: false, message: 'Permission enforced: Only the Owner role can revoke or restore employee access.' };
  }
  const target = cur.team.find((m) => m.id === memberId);
  if (!target) return { ok: false, message: 'Sample employee not found.' };
  if (target.id === 'staff-owner-1') {
    return { ok: false, message: 'Cannot revoke the primary demo owner account.' };
  }
  const nextActive = !target.active;

  commit((prev) => {
    const team = prev.team.map((m) => (m.id === memberId ? { ...m, active: nextActive } : m));
    const audit = appendAudit(
      prev.audit,
      member.email,
      member.role,
      'settings_updated',
      target.email,
      `${nextActive ? 'Restored' : 'Revoked'} access for ${target.displayName} (Sample)`,
      nowMs,
    );
    return { ...prev, team, audit };
  }, nowMs);

  return {
    ok: true,
    message: `${nextActive ? 'Restored' : 'Revoked'} sample access for ${target.displayName} (isolated browser demo).`,
  };
}

export function computeDemoSalesSummary(orders: StaffOrderSummary[]): DemoSalesSummary {
  let grossCollectedCents = 0;
  let refundsTotalCents = 0;
  let taxCollectedCents = 0;
  let paidOrderCount = 0;
  let unpaidOrderCount = 0;
  let canceledOrderCount = 0;
  const itemMap = new Map<string, { name: string; quantitySold: number; grossCents: number }>();
  const recentRefunds: DemoSalesSummary['recentRefunds'] = [];

  for (const ord of orders) {
    if (ord.status === 'canceled') {
      canceledOrderCount++;
      continue;
    }
    if (!ord.paymentVerified) {
      unpaidOrderCount++;
      continue;
    }
    paidOrderCount++;
    grossCollectedCents += ord.totalCents;
    taxCollectedCents += ord.taxCents;
    refundsTotalCents += ord.refundedCents;

    for (const line of ord.lines) {
      const prev = itemMap.get(line.name) ?? { name: line.name, quantitySold: 0, grossCents: 0 };
      prev.quantitySold += line.quantity;
      prev.grossCents += line.totalCents;
      itemMap.set(line.name, prev);
    }

    for (const ref of ord.refunds) {
      recentRefunds.push({
        id: ref.id,
        orderNo: ord.orderNo,
        customerName: ord.customerName,
        amountCents: ref.amountCents,
        status: ref.status,
        reason: ref.reason,
        createdAt: ref.createdAt,
      });
    }
  }

  return {
    grossCollectedCents,
    refundsTotalCents,
    netCollectedCents: Math.max(0, grossCollectedCents - refundsTotalCents),
    taxCollectedCents,
    paidOrderCount,
    unpaidOrderCount,
    canceledOrderCount,
    refundCount: recentRefunds.length,
    itemSales: [...itemMap.values()].sort((a, b) => b.grossCents - a.grossCents),
    recentRefunds,
  };
}

/**
 * Returns per-visitor demo catalog overrides ONLY when `PUBLIC_DEMO_MODE` is explicitly active.
 * Always returns `null` in private dev and production builds so real Square prices are never overridden.
 */
export function getActiveDemoCatalogOverrides(): {
  productPrices: Record<string, number>;
  productAvailability: Record<string, boolean>;
} | null {
  if (!demoModeStore.get().active) return null;
  const st = demoStaffSandboxStore.get();
  if (Date.now() > st.expiresAt) return null;
  const productPrices: Record<string, number> = {};
  const productAvailability: Record<string, boolean> = {};
  for (const item of st.catalogItems) {
    productPrices[item.id] = item.priceCents;
    productAvailability[item.id] = item.available;
  }
  return { productPrices, productAvailability };
}

/**
 * Computes live reservation availability using the visitor's own browser-session demo settings
 * (tables, weekly reservation hours, last-seating cutoff, blocked dates, and active demo bookings).
 *
 * Strictly returns `null` when `PUBLIC_DEMO_MODE` is false so private dev & production ALWAYS
 * rely exclusively on the authoritative Durable Object SQLite backend.
 */
export function computeDemoReservationAvailability(
  locationId: string,
  dateStr: string,
  partySize: number,
  now = new Date(),
  ignoreDemoModeFlag = false,
): ReservationAvailabilityResponse | null {
  if (!ignoreDemoModeFlag && !demoModeStore.get().active) return null;
  const st = demoStaffSandboxStore.get();
  if (now.getTime() > st.expiresAt) return null;

  const basePolicy = buildDefaultSandboxReservationPolicies().find(
    (p) => p.locationId === locationId,
  );
  if (!basePolicy) return null;

  const locKey = locationId === 'greenhouse' ? 'greenhouse' : 'blush';
  const tables = st.tablesByLoc[locKey] ?? basePolicy.tables;
  const hours = st.hoursByLoc[locKey] ?? basePolicy.weeklyHours;
  const cutoff = st.lastSeatingCutoffByLoc?.[locKey] ?? basePolicy.lastSeatingMinutesBeforeClose;
  const blockedMap = new Map<string, string | undefined>();
  for (const b of st.blockedDatesByLoc[locKey] ?? []) {
    blockedMap.set(b.date, b.reason);
  }
  const effectivePolicy = {
    ...basePolicy,
    lastSeatingMinutesBeforeClose: cutoff,
    closedDates: [], // Demo blockedDatesByLoc already contains Thanksgiving & Christmas so owner can unblock/edit them freely
  };

  try {
    const computed = computeCandidateSlots({
      policy: effectivePolicy,
      effectiveHours: hours,
      blockedDates: blockedMap,
      dateStr,
      partySize,
      now,
    });

    if (computed.closed) {
      return {
        ok: true,
        locationId: effectivePolicy.locationId,
        displayName: effectivePolicy.displayName,
        date: dateStr,
        timezone: effectivePolicy.timezone,
        partySize,
        isPlaceholderConfig: true,
        closed: true,
        closedReason: computed.closedReason,
        slots: [],
      };
    }

    const activeBookings = (st.reservationsByLoc[locKey] ?? []).filter(
      (r) => (r.status === 'confirmed' || r.status === 'seated') && r.date === dateStr,
    );

    const slots: ReservationSlot[] = computed.candidates.map((c) => {
      const occupied = new Set<string>();
      for (const b of activeBookings) {
        const bStart = Date.parse(b.startsAt);
        const bBlockedUntil = Date.parse(b.endsAt) + (b.turnoverBufferMinutes || 15) * 60_000;
        if (bStart < c.blockedUntilMs && bBlockedUntil > c.startsAtMs) {
          occupied.add(b.tableId);
        }
      }
      const remaining = countAvailableTables(tables, partySize, occupied);
      return {
        startsAt: new Date(c.startsAtMs).toISOString(),
        endsAt: new Date(c.endsAtMs).toISOString(),
        localTime: c.localTime,
        durationMinutes: computed.durationMinutes,
        available: remaining > 0,
        remainingTables: remaining,
        ...(remaining === 0 ? { unavailableReason: 'All suitable tables are booked at this time.' } : {}),
      };
    });

    return {
      ok: true,
      locationId: effectivePolicy.locationId,
      displayName: effectivePolicy.displayName,
      date: dateStr,
      timezone: effectivePolicy.timezone,
      partySize,
      isPlaceholderConfig: true,
      closed: false,
      ...(computed.schedule ? { schedule: computed.schedule } : {}),
      slots,
    };
  } catch {
    return null;
  }
}

export function useDemoStaffSandbox(): DemoStaffSandboxState {
  return useStore(demoStaffSandboxStore, (s) => s);
}

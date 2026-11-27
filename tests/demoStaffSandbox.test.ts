import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../src/data/catalog';
import { showcasePermissionsFor } from '../src/data/demoStaffData';
import {
  createSessionDemoReservation,
  resetDemoModeForTest,
  setPublicDemoMode,
} from '../src/store/demoMode';
import {
  addDemoBlockedDate,
  checkAndExpireDemoSandbox,
  computeDemoSalesSummary,
  DEMO_CAPS,
  DEMO_SANDBOX_STORAGE_KEY,
  DEMO_SANDBOX_TTL_MS,
  demoStaffSandboxStore,
  enterOwnerDemo,
  exitOwnerDemo,
  getActiveDemoCatalogOverrides,
  inviteDemoTeamMember,
  issueDemoRefund,
  removeDemoBlockedDate,
  resetDemoStaffSandbox,
  saveDemoLocationSettings,
  switchDemoRole,
  toggleDemoTeamMemberAccess,
  updateDemoCatalogItem,
  updateDemoOrderStatus,
  updateDemoReservationStatus,
  updateDemoTeamMemberRole,
} from '../src/store/demoStaffSandbox';
import { liveProductAvailable, liveProductPrice, resetLiveMenu } from '../src/store/menu';
import { STORAGE_KEYS } from '../src/config/site';
import { permissionsForRole } from '../worker/staff/auth';

function createMemorySessionStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('Public Portfolio Owner Demo Sandbox (sessionStorage, RBAC, TTL, Isolation)', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    const memStorage = createMemorySessionStorage();
    vi.stubGlobal('window', { sessionStorage: memStorage });
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockReset();
    resetDemoModeForTest();
    resetLiveMenu();
    resetDemoStaffSandbox(false);
  });

  afterEach(() => {
    resetDemoModeForTest();
    resetLiveMenu();
    vi.unstubAllGlobals();
  });

  it('initializes with entered=false, canonical tables/seats, 5 orders, 11 products, 5 team members, and zero network calls', () => {
    const st = demoStaffSandboxStore.get();
    expect(st.entered).toBe(false);
    expect(st.activeRole).toBe('owner');
    expect(st.orders).toHaveLength(5);
    expect(st.catalogItems).toHaveLength(PRODUCTS.length);
    expect(st.team).toHaveLength(5);

    const blushSeats = st.tablesByLoc.blush.reduce((s, t) => s + t.maxSeats, 0);
    const greenSeats = st.tablesByLoc.greenhouse.reduce((s, t) => s + t.maxSeats, 0);
    expect(st.tablesByLoc.blush).toHaveLength(8);
    expect(blushSeats).toBe(26);
    expect(st.tablesByLoc.greenhouse).toHaveLength(7);
    expect(greenSeats).toBe(24);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('matches the exact backend 5-role permission matrix 1-to-1', () => {
    const roles = ['owner', 'manager', 'shift_lead', 'host', 'barista'] as const;
    for (const r of roles) {
      expect(showcasePermissionsFor(r)).toEqual(permissionsForRole(r));
    }
  });

  it('enters and exits Owner Demo, persisting strictly in sessionStorage and syncing visitor demo orders/reservations', () => {
    setPublicDemoMode(true);
    window.sessionStorage.setItem(
      STORAGE_KEYS.lastOrder,
      JSON.stringify({
        no: 'AOM-VISITOR-999',
        isDemo: true,
        paymentVerified: false,
        name: 'Taylor Guest',
        locationName: 'The Blush House',
        time: 'ASAP (10–15 min)',
        pickupAt: new Date(1_700_000_600_000).toISOString(),
        createdAt: new Date(1_700_000_000_000).toISOString(),
        items: [{ name: 'Cloud Nine Strawberry Matcha', qty: 1, opts: 'Oat Milk', lineStr: '$7.50' }],
        subtotalStr: '$7.50',
        taxStr: '$0.62',
        totalStr: '$8.12',
      }),
    );
    createSessionDemoReservation({
      locationId: 'greenhouse',
      locationName: 'The Greenhouse',
      date: '2026-12-01',
      startsAt: '2026-12-01T17:00:00.000Z',
      endsAt: '2026-12-01T18:00:00.000Z',
      durationMinutes: 60,
      timezone: 'America/Chicago',
      partySize: 2,
      guestName: 'Morgan Visitor',
      guestEmail: 'morgan@example.invalid',
      guestPhone: '555-0100',
    });

    enterOwnerDemo('owner', 1_700_000_100_000);
    const st = demoStaffSandboxStore.get();
    expect(st.entered).toBe(true);
    expect(st.orders.some((o) => o.orderNo === 'AOM-VISITOR-999')).toBe(true);
    expect(st.reservationsByLoc.greenhouse.some((r) => r.guestName.includes('Morgan Visitor'))).toBe(true);
    expect(window.sessionStorage.getItem(DEMO_SANDBOX_STORAGE_KEY)).toBeTruthy();

    exitOwnerDemo(1_700_000_200_000);
    expect(demoStaffSandboxStore.get().entered).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('enforces the unpaid-order prep block and generates a live Ready-for-Pickup email preview on paid orders', () => {
    enterOwnerDemo('owner', 1_700_000_000_000);

    // Unpaid order AOM-DEMO-105 cannot move to preparing
    const blocked = updateDemoOrderStatus('AOM-DEMO-105', 'preparing', 1_700_000_010_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toMatch(/unpaid/i);
    expect(demoStaffSandboxStore.get().orders.find((o) => o.orderNo === 'AOM-DEMO-105')?.status).toBe(
      'awaiting_payment',
    );

    // Paid order AOM-DEMO-101 -> preparing -> ready_for_pickup generates email preview
    const beforeEmails = demoStaffSandboxStore.get().emails.length;
    expect(updateDemoOrderStatus('AOM-DEMO-101', 'preparing', 1_700_000_020_000).ok).toBe(true);
    expect(updateDemoOrderStatus('AOM-DEMO-101', 'ready_for_pickup', 1_700_000_030_000).ok).toBe(true);

    const after = demoStaffSandboxStore.get();
    expect(after.orders.find((o) => o.orderNo === 'AOM-DEMO-101')?.status).toBe('ready_for_pickup');
    expect(after.emails.length).toBe(beforeEmails + 1);
    expect(after.emails[0].category).toBe('order_ready');
    expect(after.emails[0].reference).toBe('AOM-DEMO-101');
  });

  it('records sample refunds, updates Reports & Sales net revenue, and blocks duplicate refunds', () => {
    enterOwnerDemo('owner', 1_700_000_000_000);
    const beforeSales = computeDemoSalesSummary(demoStaffSandboxStore.get().orders);
    const order101 = demoStaffSandboxStore.get().orders.find((o) => o.orderNo === 'AOM-DEMO-101')!;

    const first = issueDemoRefund('AOM-DEMO-101', 'Spilled cup replacement', 1_700_000_050_000);
    expect(first.ok).toBe(true);

    const afterSales = computeDemoSalesSummary(demoStaffSandboxStore.get().orders);
    expect(afterSales.refundCount).toBe(beforeSales.refundCount + 1);
    expect(afterSales.refundsTotalCents).toBe(beforeSales.refundsTotalCents + order101.totalCents);
    expect(afterSales.netCollectedCents).toBe(beforeSales.netCollectedCents - order101.totalCents);

    // Duplicate refund blocked
    const dup = issueDemoRefund('AOM-DEMO-101', 'Duplicate attempt', 1_700_000_060_000);
    expect(dup.ok).toBe(false);
    expect(dup.message).toMatch(/already/i);
  });

  it('strictly enforces RBAC across Barista, Host, Shift Lead, Manager, and Owner roles', () => {
    enterOwnerDemo('barista');
    const blushRef = demoStaffSandboxStore.get().reservationsByLoc.blush[0].reference;
    const firstProd = PRODUCTS[0].id;

    // Barista: can prep paid orders, cannot refund/edit menu/seat reservations/block dates/edit tables/invite team
    expect(updateDemoOrderStatus('AOM-DEMO-101', 'preparing').ok).toBe(true);
    expect(issueDemoRefund('AOM-DEMO-101').ok).toBe(false);
    expect(updateDemoCatalogItem(firstProd, { available: false }).ok).toBe(false);
    expect(updateDemoReservationStatus('blush', blushRef, 'seated').ok).toBe(false);
    expect(addDemoBlockedDate('blush', '2026-12-31', 'Test').ok).toBe(false);
    expect(saveDemoLocationSettings('blush', demoStaffSandboxStore.get().tablesByLoc.blush, {}).ok).toBe(false);
    expect(inviteDemoTeamMember({ displayName: 'Alex Barista', role: 'barista' }).ok).toBe(false);

    // Host: can seat reservations, cannot prep orders or manage catalog
    switchDemoRole('host');
    expect(updateDemoReservationStatus('blush', blushRef, 'seated').ok).toBe(true);
    expect(updateDemoOrderStatus('AOM-DEMO-101', 'ready_for_pickup').ok).toBe(false);
    expect(updateDemoCatalogItem(firstProd, { available: false }).ok).toBe(false);

    // Shift Lead: can prep orders and seat reservations, cannot refund or manage catalog
    switchDemoRole('shift_lead');
    expect(updateDemoOrderStatus('AOM-DEMO-101', 'ready_for_pickup').ok).toBe(true);
    expect(issueDemoRefund('AOM-DEMO-101').ok).toBe(false);
    expect(updateDemoCatalogItem(firstProd, { available: false }).ok).toBe(false);

    // Manager: can refund, manage catalog, block dates; CANNOT edit tables or invite/revoke team
    switchDemoRole('manager');
    expect(updateDemoCatalogItem(firstProd, { available: false }).ok).toBe(true);
    expect(addDemoBlockedDate('blush', '2026-12-31', 'NYE').ok).toBe(true);
    expect(removeDemoBlockedDate('blush', '2026-12-31').ok).toBe(true);
    expect(saveDemoLocationSettings('blush', demoStaffSandboxStore.get().tablesByLoc.blush, {}).ok).toBe(false);
    expect(inviteDemoTeamMember({ displayName: 'Jordan', role: 'host' }).ok).toBe(false);

    // Owner: can edit tables, invite team, change roles, revoke access (and cannot lock out Sophia)
    switchDemoRole('owner');
    const invite = inviteDemoTeamMember({ displayName: 'Jordan Kim', role: 'host' });
    expect(invite.ok).toBe(true);
    const added = demoStaffSandboxStore.get().team.find((m) => m.displayName.includes('Jordan Kim'))!;
    expect(updateDemoTeamMemberRole(added.id, 'shift_lead').ok).toBe(true);
    expect(toggleDemoTeamMemberAccess(added.id).ok).toBe(true);
    expect(demoStaffSandboxStore.get().team.find((m) => m.id === added.id)?.active).toBe(false);
    expect(toggleDemoTeamMemberAccess('staff-owner-1').ok).toBe(false);
  });

  it('auto-expires after 30 minutes idle and enforces hard resource caps', () => {
    const t0 = Date.now();
    enterOwnerDemo('owner', t0);
    updateDemoOrderStatus('AOM-DEMO-101', 'preparing', t0 + 1000);

    // Not expired at +29m
    expect(checkAndExpireDemoSandbox(t0 + DEMO_SANDBOX_TTL_MS - 10_000)).toBe(false);
    expect(demoStaffSandboxStore.get().entered).toBe(true);

    // Expired after +30m
    expect(checkAndExpireDemoSandbox(t0 + DEMO_SANDBOX_TTL_MS + 5_000)).toBe(true);
    expect(demoStaffSandboxStore.get().entered).toBe(false);
    expect(demoStaffSandboxStore.get().orders.find((o) => o.orderNo === 'AOM-DEMO-101')?.status).toBe('paid');

    // Enforce hard cap on tables per location
    enterOwnerDemo('owner', t0 + DEMO_SANDBOX_TTL_MS + 6_000);
    const tooManyTables = Array.from({ length: DEMO_CAPS.maxTablesPerLoc + 1 }, (_, i) => ({
      id: `t-${i}`,
      label: `Table ${i}`,
      minSeats: 2,
      maxSeats: 4,
      active: true,
    }));
    const capRes = saveDemoLocationSettings('blush', tooManyTables, {}, t0 + DEMO_SANDBOX_TTL_MS + 7_000);
    expect(capRes.ok).toBe(false);
    expect(capRes.message).toMatch(/cap/i);
  });

  it('NEVER overrides live menu prices/availability when PUBLIC_DEMO_MODE is false, and reflects/resets cleanly when true', () => {
    const target = PRODUCTS[0];

    // 1. Private dev / production (PUBLIC_DEMO_MODE = false)
    setPublicDemoMode(false);
    enterOwnerDemo('owner');
    updateDemoCatalogItem(target.id, { priceCents: 1250, available: false });

    expect(getActiveDemoCatalogOverrides()).toBeNull();
    expect(liveProductPrice(target)).toBe(target.price);
    expect(liveProductAvailable(target.id)).toBe(true);

    // 2. Public portfolio demo (PUBLIC_DEMO_MODE = true)
    setPublicDemoMode(true);
    expect(getActiveDemoCatalogOverrides()).not.toBeNull();
    expect(liveProductPrice(target)).toBe(1250);
    expect(liveProductAvailable(target.id)).toBe(false);

    // 3. Reset restores original price and In Stock immediately
    resetDemoStaffSandbox(true);
    expect(liveProductPrice(target)).toBe(target.price);
    expect(liveProductAvailable(target.id)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

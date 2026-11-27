import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  ReservationRecord,
  TableInventoryItem,
  WeeklyReservationHours,
} from '../../../worker/reservations/types';
import type { StaffRole } from '../../../worker/staff/auth';
import type { StaffOrderSummary } from '../../../worker/staff/operationsService';
import {
  PERMISSION_LABELS,
  SHOWCASE_BUSINESS_HOURS,
  SHOWCASE_LOCATIONS,
  SHOWCASE_ROSTER,
  showcasePermissionsFor,
} from '../../data/demoStaffData';
import { formatPrice } from '../../domain/money';
import {
  downloadCsvFile,
  downloadJsonFile,
  downloadXlsxFile,
} from '../../lib/spreadsheetExport';
import {
  buildMenuExportSheet,
  buildOrderExportSheet,
  buildReservationExportSheet,
  buildSalesCsvRows,
  buildSalesExportSheets,
} from '../../lib/staffReportExports';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import {
  addDemoBlockedDate,
  checkAndExpireDemoSandbox,
  computeDemoReservationAvailability,
  computeDemoSalesSummary,
  DEMO_CAPS,
  enterOwnerDemo,
  exitOwnerDemo,
  inviteDemoTeamMember,
  issueDemoRefund,
  recordDemoExportAudit,
  removeDemoBlockedDate,
  resetDemoStaffSandbox,
  saveDemoLocationSettings,
  switchDemoRole,
  syncVisitorStorefrontDemoActivity,
  toggleDemoTeamMemberAccess,
  updateDemoCatalogItem,
  updateDemoOrderStatus,
  updateDemoReservationStatus,
  updateDemoTeamMemberRole,
  useDemoStaffSandbox,
} from '../../store/demoStaffSandbox';

import { StaffSignInGate } from './StaffSignInGate';
import { StaffExportButtons } from './shared/StaffExportButtons';
import {
  cafeTodayIso as demoTodayIso,
  isoDateInTz as isoDateInChicago,
  maskGuestEmail as maskEmail,
  maskGuestPhone as maskPhone,
  ORDER_STATUS_META,
  RES_STATUS_STYLE,
  shiftIsoDate as shiftIso,
  STAFF_DANGER_BTN as DANGER_PILL,
  STAFF_INPUT_STYLE as INPUT_STYLE,
  STAFF_PILL_BTN as PILL,
  STAFF_PRIMARY_BTN as PRIMARY,
} from './shared/staffFormat';
import { TablesAndHoursEditor } from './shared/TablesAndHoursEditor';

type DemoWorkspace = 'orders' | 'reservations' | 'catalog' | 'sales' | 'emails' | 'team';
type ReservationSubTab = 'bookings' | 'tables' | 'blocked' | 'audit';
type DemoDateMode = 'upcoming' | 'single' | 'range';

const ALL_ROLES: readonly { role: StaffRole; label: string }[] = [
  { role: 'owner', label: 'Owner' },
  { role: 'manager', label: 'Café Manager' },
  { role: 'shift_lead', label: 'Shift Lead' },
  { role: 'host', label: 'Host' },
  { role: 'barista', label: 'Barista' },
];

const EMAIL_CATEGORY_LABEL: Record<string, string> = {
  order_confirmed: 'Order Confirmed',
  order_ready: 'Ready for Pickup',
  reservation_confirmed: 'Reservation Confirmed',
  reservation_cancelled: 'Reservation Cancelled',
  club_welcome: 'Matcha Club Welcome',
};

const CARD_STYLE = {
  background: '#fff',
  borderRadius: '22px',
  padding: 'clamp(16px, 2.5vw, 22px)',
  border: '1px solid rgba(48,43,40,0.1)',
} as const;

function formatClock(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatShortDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function minutesUntil(expiresAt: number, nowMs: number): number {
  return Math.max(1, Math.ceil((expiresAt - nowMs) / 60_000));
}

/**
 * Public Portfolio `/staff` Experience:
 *
 * 1. Entry Screen: Realistic Café Staff Sign-In interface (disabled in public portfolio mode)
 *    + clearly separated "Explore Owner Demo" entry for potential clients.
 * 2. Interactive Owner Demo: Full 6-workspace café operations dashboard backed strictly by
 *    per-visitor `sessionStorage` (`src/store/demoStaffSandbox.ts`), 30-min idle expiry,
 *    hard resource caps, 1-click reset, and ZERO calls to `/api/staff/*`, Square, or Resend.
 */
export function StaffShowcase() {
  const navigate = useNavigate();
  const sandbox = useDemoStaffSandbox();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expiryNotice, setExpiryNotice] = useState('');

  // Keep session TTL enforced and sync any visitor-placed demo checkout / reservations
  useEffect(() => {
    if (checkAndExpireDemoSandbox()) {
      setExpiryNotice('Your previous 30-minute demo session expired and was cleanly reset.');
    } else if (sandbox.entered) {
      syncVisitorStorefrontDemoActivity();
    }
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (checkAndExpireDemoSandbox(now)) {
        setExpiryNotice('Your 30-minute Owner Demo session expired due to inactivity and was reset cleanly.');
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [sandbox.entered]);

  if (!sandbox.entered) {
    return (
      <StaffSignInGate
        expiryNotice={expiryNotice}
        onExploreOwnerDemo={() => {
          setExpiryNotice('');
          enterOwnerDemo('owner');
        }}
        onBackToSite={() => navigate(paths.home())}
      />
    );
  }

  return (
    <InteractiveOwnerDemo
      nowMs={nowMs}
      onBackToSite={() => navigate(paths.home())}
      onPreviewMenu={() => navigate(paths.menu())}
      onExitDemo={() => exitOwnerDemo()}
    />
  );
}

/* ------------------------------------------------------------------ */
/* 2. FULL INTERACTIVE 6-WORKSPACE OWNER DEMO                         */
/* ------------------------------------------------------------------ */

function InteractiveOwnerDemo({
  nowMs,
  onBackToSite,
  onPreviewMenu,
  onExitDemo,
}: {
  nowMs: number;
  onBackToSite: () => void;
  onPreviewMenu: () => void;
  onExitDemo: () => void;
}) {
  const sandbox = useDemoStaffSandbox();
  const [workspace, setWorkspace] = useState<DemoWorkspace>('orders');
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  // Orders workspace state
  const [orderFilter, setOrderFilter] = useState<string>('all');
  const [orderDateFrom, setOrderDateFrom] = useState('');
  const [orderDateTo, setOrderDateTo] = useState('');
  const [orderSortDir, setOrderSortDir] = useState<'desc' | 'asc'>('desc');
  const [refundModal, setRefundModal] = useState<{
    orderNo: string;
    customerName: string;
    amountCents: number;
    reason: string;
  } | null>(null);

  // Reservations workspace state
  const [locationFilter, setLocationFilter] = useState<'all' | 'blush' | 'greenhouse'>('all');
  const [resTab, setResTab] = useState<ReservationSubTab>('bookings');
  const [resDateMode, setResDateMode] = useState<DemoDateMode>('upcoming');
  const [resSelectedDate, setResSelectedDate] = useState(() => demoTodayIso());
  const [resRangeFrom, setResRangeFrom] = useState(() => demoTodayIso());
  const [resRangeTo, setResRangeTo] = useState(() => shiftIso(demoTodayIso(), 14));
  const [resSortDir, setResSortDir] = useState<'asc' | 'desc'>('asc');
  const [resStatusFilter, setResStatusFilter] = useState<string>('all');
  const [revealedContacts, setRevealedContacts] = useState<Record<string, boolean>>({});
  const [settingsLocation, setSettingsLocation] = useState<'blush' | 'greenhouse'>('blush');
  const [draftTables, setDraftTables] = useState<TableInventoryItem[]>(() => sandbox.tablesByLoc.blush ?? []);
  const [draftHours, setDraftHours] = useState<WeeklyReservationHours>(() => ({ ...(sandbox.hoursByLoc.blush ?? {}) }));
  const [draftCutoff, setDraftCutoff] = useState<number>(() => sandbox.lastSeatingCutoffByLoc?.blush ?? 60);
  const [previewDate, setPreviewDate] = useState(() => shiftIso(demoTodayIso(), 1));
  const [previewPartySize, setPreviewPartySize] = useState<number>(4);
  const [newTableLabel, setNewTableLabel] = useState('');
  const [newTableMin, setNewTableMin] = useState(2);
  const [newTableMax, setNewTableMax] = useState(4);
  const [blockDateInput, setBlockDateInput] = useState('2026-12-31');
  const [blockReasonInput, setBlockReasonInput] = useState('Private holiday tasting');

  // Catalog workspace state
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});

  // Email workspace state
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [emailViewMode, setEmailViewMode] = useState<'html' | 'text'>('html');

  // Team workspace state
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<StaffRole>('barista');

  const role = sandbox.activeRole;
  const perms = useMemo(() => showcasePermissionsFor(role), [role]);
  const activeMember = useMemo(
    () =>
      sandbox.team.find((m) => m.role === role && m.isCore) ??
      SHOWCASE_ROSTER.find((m) => m.role === role) ??
      SHOWCASE_ROSTER[0],
    [sandbox.team, role],
  );

  // Sync draft tables, reservation hours & cutoff when switching location or resetting sandbox
  useEffect(() => {
    setDraftTables((sandbox.tablesByLoc[settingsLocation] ?? []).map((t) => ({ ...t })));
    const srcHours = sandbox.hoursByLoc[settingsLocation] ?? {};
    const cloned: WeeklyReservationHours = {};
    for (let dow = 0; dow <= 6; dow++) {
      cloned[dow] = srcHours[dow] ? { ...srcHours[dow]! } : null;
    }
    setDraftHours(cloned);
    setDraftCutoff(sandbox.lastSeatingCutoffByLoc?.[settingsLocation] ?? 60);
  }, [settingsLocation, sandbox.tablesByLoc, sandbox.hoursByLoc, sandbox.lastSeatingCutoffByLoc]);

  // If switching to a role that cannot view the active workspace, move safely to orders
  useEffect(() => {
    if (workspace === 'catalog' && !perms.manageCatalog) setWorkspace('orders');
    if (workspace === 'sales' && !perms.viewSales) setWorkspace('orders');
    if (workspace === 'emails' && !perms.viewEmails) setWorkspace('orders');
    if (resTab === 'blocked' && !perms.manageBlockedDates) setResTab('bookings');
    if (resTab === 'audit' && !perms.viewAuditLog) setResTab('bookings');
  }, [workspace, resTab, perms]);

  const notify = (res: { ok: boolean; message: string }) => {
    setBanner({ tone: res.ok ? 'ok' : 'err', text: res.message });
  };

  const salesSummary = useMemo(() => computeDemoSalesSummary(sandbox.orders), [sandbox.orders]);

  // Orders filtering & date sorting
  const filteredOrders = useMemo(() => {
    return sandbox.orders
      .filter((o) => {
        if (orderFilter === 'unpaid' && o.paymentVerified) return false;
        if (orderFilter !== 'all' && orderFilter !== 'unpaid' && o.status !== orderFilter) return false;
        const dStr = isoDateInChicago(o.createdAt);
        if (orderDateFrom && dStr < orderDateFrom) return false;
        if (orderDateTo && dStr > orderDateTo) return false;
        return true;
      })
      .slice()
      .sort((a, b) =>
        orderSortDir === 'desc'
          ? b.createdAt.localeCompare(a.createdAt)
          : a.createdAt.localeCompare(b.createdAt),
      );
  }, [sandbox.orders, orderFilter, orderDateFrom, orderDateTo, orderSortDir]);

  // Reservations aggregation, date filtering & sorting across locations
  const visibleReservations = useMemo(() => {
    const combined: (ReservationRecord & { _locKey: 'blush' | 'greenhouse' })[] = [];
    if (locationFilter === 'all' || locationFilter === 'blush') {
      for (const r of sandbox.reservationsByLoc.blush ?? []) combined.push({ ...r, _locKey: 'blush' });
    }
    if (locationFilter === 'all' || locationFilter === 'greenhouse') {
      for (const r of sandbox.reservationsByLoc.greenhouse ?? []) combined.push({ ...r, _locKey: 'greenhouse' });
    }
    const today = demoTodayIso();
    const maxUpcoming = shiftIso(today, 30);
    const filtered = combined.filter((r) => {
      if (resStatusFilter !== 'all' && r.status !== resStatusFilter) return false;
      if (resDateMode === 'single') return r.date === resSelectedDate;
      if (resDateMode === 'range') {
        if (resRangeFrom && r.date < resRangeFrom) return false;
        if (resRangeTo && r.date > resRangeTo) return false;
        return true;
      }
      // upcoming (30 days)
      return r.date >= today && r.date <= maxUpcoming;
    });
    return filtered.sort((a, b) =>
      resSortDir === 'desc'
        ? b.startsAt.localeCompare(a.startsAt)
        : a.startsAt.localeCompare(b.startsAt),
    );
  }, [
    sandbox.reservationsByLoc,
    locationFilter,
    resStatusFilter,
    resDateMode,
    resSelectedDate,
    resRangeFrom,
    resRangeTo,
    resSortDir,
  ]);

  const confirmedCount = useMemo(
    () => visibleReservations.filter((r) => r.status === 'confirmed').length,
    [visibleReservations],
  );
  const seatedCount = useMemo(
    () => visibleReservations.filter((r) => r.status === 'seated').length,
    [visibleReservations],
  );

  const liveDemoAvailability = useMemo(
    () =>
      computeDemoReservationAvailability(
        settingsLocation,
        previewDate,
        previewPartySize,
        new Date(),
        true,
      ),
    [
      settingsLocation,
      previewDate,
      previewPartySize,
      sandbox.tablesByLoc,
      sandbox.hoursByLoc,
      sandbox.lastSeatingCutoffByLoc,
      sandbox.blockedDatesByLoc,
      sandbox.reservationsByLoc,
    ],
  );

  const settingsDirty = useMemo(() => {
    const savedTables = sandbox.tablesByLoc[settingsLocation] ?? [];
    const savedHours = sandbox.hoursByLoc[settingsLocation] ?? {};
    const savedCutoff = sandbox.lastSeatingCutoffByLoc?.[settingsLocation] ?? 60;
    return (
      JSON.stringify(draftTables) !== JSON.stringify(savedTables) ||
      JSON.stringify(draftHours) !== JSON.stringify(savedHours) ||
      draftCutoff !== savedCutoff
    );
  }, [draftTables, draftHours, draftCutoff, sandbox.tablesByLoc, sandbox.hoursByLoc, sandbox.lastSeatingCutoffByLoc, settingsLocation]);

  const activeTablesCount = useMemo(() => {
    const locs: ('blush' | 'greenhouse')[] =
      locationFilter === 'all' ? ['blush', 'greenhouse'] : [locationFilter];
    let tables = 0;
    let seats = 0;
    for (const l of locs) {
      for (const t of sandbox.tablesByLoc[l] ?? []) {
        if (t.active) {
          tables++;
          seats += t.maxSeats;
        }
      }
    }
    return { tables, seats };
  }, [sandbox.tablesByLoc, locationFilter]);

  const activeCovers = useMemo(
    () =>
      visibleReservations
        .filter((r) => r.status === 'confirmed' || r.status === 'seated')
        .reduce((sum, r) => sum + r.partySize, 0),
    [visibleReservations],
  );

  const selectedEmail =
    sandbox.emails.find((e) => e.id === selectedEmailId) ?? sandbox.emails[0] ?? null;

  const remainingMins = minutesUntil(sandbox.expiresAt, nowMs);

  const handleConfirmRefund = (e: FormEvent) => {
    e.preventDefault();
    if (!refundModal) return;
    const res = issueDemoRefund(refundModal.orderNo, refundModal.reason);
    notify(res);
    setRefundModal(null);
  };

  const handleAddDraftTable = (e: FormEvent) => {
    e.preventDefault();
    if (!perms.manageSettings) return;
    const label = newTableLabel.trim();
    if (!label) return;
    if (draftTables.length >= DEMO_CAPS.maxTablesPerLoc) {
      setBanner({
        tone: 'err',
        text: `Demo cap reached: maximum ${DEMO_CAPS.maxTablesPerLoc} sample tables per café.`,
      });
      return;
    }
    const min = Math.max(1, Math.min(12, Number(newTableMin) || 1));
    const max = Math.max(min, Math.min(12, Number(newTableMax) || min));
    setDraftTables((prev) => [
      ...prev,
      {
        id: `${settingsLocation}-demo-${Date.now().toString(36)}`,
        label,
        minSeats: min,
        maxSeats: max,
        active: true,
      },
    ]);
    setNewTableLabel('');
  };

  const handleSaveTables = () => {
    const res = saveDemoLocationSettings(
      settingsLocation,
      draftTables,
      draftHours,
      draftCutoff,
    );
    notify(res);
  };

  // Owner-only Export handlers (fictional sample data only)
  const exportStamp = demoTodayIso();

  const handleExportDemoOrders = (format: 'csv' | 'xlsx') => {
    const audit = recordDemoExportAudit('orders', format, filteredOrders.length);
    if (!audit.ok) return notify(audit);
    const sheet = buildOrderExportSheet(filteredOrders, 'Sample Pickup Orders');
    if (format === 'csv') {
      downloadCsvFile(`sample-orders-${exportStamp}.csv`, sheet.headers, sheet.rows);
    } else {
      downloadXlsxFile(`sample-orders-${exportStamp}.xlsx`, [sheet]);
    }
    notify(audit);
  };

  const handleExportDemoReservations = (format: 'csv' | 'xlsx' | 'json') => {
    const audit = recordDemoExportAudit('reservations', format, visibleReservations.length);
    if (!audit.ok) return notify(audit);
    const sheet = buildReservationExportSheet(visibleReservations, 'Sample Reservations');
    if (format === 'csv') {
      downloadCsvFile(`sample-reservations-${locationFilter}-${exportStamp}.csv`, sheet.headers, sheet.rows);
    } else if (format === 'xlsx') {
      downloadXlsxFile(`sample-reservations-${locationFilter}-${exportStamp}.xlsx`, [sheet]);
    } else {
      downloadJsonFile(`sample-reservations-${locationFilter}-${exportStamp}.json`, {
        exportedAt: new Date().toISOString(),
        portfolioDemo: true,
        locationFilter,
        dateMode: resDateMode,
        statusFilter: resStatusFilter,
        reservationCount: visibleReservations.length,
        reservations: visibleReservations.map(({ _locKey, ...r }) => r),
      });
    }
    notify(audit);
  };

  const handleExportDemoCatalog = (format: 'csv' | 'xlsx') => {
    const audit = recordDemoExportAudit('menu-catalog', format, sandbox.catalogItems.length);
    if (!audit.ok) return notify(audit);
    const sheet = buildMenuExportSheet(
      sandbox.catalogItems.map((it) => ({
        id: it.id,
        name: it.name,
        category: it.category,
        available: it.available,
        priceCents: it.priceCents,
        defaultPriceCents: it.defaultPriceCents,
        note: 'Portfolio Demo Sample Item',
      })),
      'Sample Menu & Availability',
    );
    if (format === 'csv') {
      downloadCsvFile(`sample-menu-${exportStamp}.csv`, sheet.headers, sheet.rows);
    } else {
      downloadXlsxFile(`sample-menu-${exportStamp}.xlsx`, [sheet]);
    }
    notify(audit);
  };

  const handleExportDemoSales = (format: 'csv' | 'xlsx') => {
    const audit = recordDemoExportAudit('sales-report', format, salesSummary.itemSales.length);
    if (!audit.ok) return notify(audit);
    const dataset = {
      environmentLabel: 'Art of Matcha Portfolio Owner Demo (Sample Data)',
      generatedAt: new Date().toISOString(),
      grossCollectedCents: salesSummary.grossCollectedCents,
      refundsTotalCents: salesSummary.refundsTotalCents,
      netCollectedCents: salesSummary.netCollectedCents,
      taxCollectedCents: salesSummary.taxCollectedCents,
      paidOrderCount: salesSummary.paidOrderCount,
      unpaidOrderCount: salesSummary.unpaidOrderCount,
      canceledOrderCount: salesSummary.canceledOrderCount,
      itemSales: salesSummary.itemSales,
      recentRefunds: salesSummary.recentRefunds,
    };
    if (format === 'csv') {
      const csv = buildSalesCsvRows(dataset);
      downloadCsvFile(`sample-sales-report-${exportStamp}.csv`, csv.headers, csv.rows);
    } else {
      downloadXlsxFile(`sample-sales-report-${exportStamp}.xlsx`, buildSalesExportSheets(dataset));
    }
    notify(audit);
  };

  const handleBlockDateSubmit = (e: FormEvent) => {
    e.preventDefault();
    const res = addDemoBlockedDate(settingsLocation, blockDateInput, blockReasonInput);
    notify(res);
    if (res.ok) setBlockReasonInput('');
  };

  const handleSaveCatalogPrice = (pid: string, currentCents: number) => {
    const raw = (priceDrafts[pid] ?? (currentCents / 100).toFixed(2)).trim().replace(/^\$/, '');
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setBanner({ tone: 'err', text: 'Enter a valid dollar price (for example 7.50).' });
      return;
    }
    const cents = Math.round(parsed * 100);
    const res = updateDemoCatalogItem(pid, { priceCents: cents });
    notify(res);
    if (res.ok) {
      setPriceDrafts((prev) => {
        const next = { ...prev };
        delete next[pid];
        return next;
      });
    }
  };

  const handleInviteSubmit = (e: FormEvent) => {
    e.preventDefault();
    const res = inviteDemoTeamMember({ displayName: inviteName, role: inviteRole });
    notify(res);
    if (res.ok) setInviteName('');
  };

  const handleResetDemo = () => {
    resetDemoStaffSandbox(true);
    setPriceDrafts({});
    setBanner({
      tone: 'ok',
      text: 'Demo data reset to the fresh fictional sample dataset (orders, reservations, tables, menu prices, emails, and team restored).',
    });
  };

  const blockedForLoc = sandbox.blockedDatesByLoc[settingsLocation] ?? [];

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'var(--aom-cream)',
        color: 'var(--aom-ink)',
        padding: 'clamp(16px, 3vw, 32px) clamp(12px, 3.5vw, 40px) 64px',
      }}
    >
      <div style={{ maxWidth: '1220px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {/* Unmistakable Portfolio Demo Isolation Banner */}
        <div
          role="status"
          style={{
            padding: '12px 16px',
            borderRadius: '16px',
            background: '#34472C',
            color: '#FFF9F1',
            fontSize: '13px',
            lineHeight: 1.5,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span style={{ flex: '1 1 320px' }}>
            <strong>Portfolio Owner Demo · Fictional Café &amp; Sample Data Only:</strong> Changes stay strictly inside your browser tab (resets in ~{remainingMins}m idle). Zero calls to <code>/api/staff/*</code>, Square, real payments, refunds, or external email.
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <button
              type="button"
              onClick={handleResetDemo}
              style={{
                ...PILL,
                minHeight: '32px',
                padding: '4px 12px',
                background: 'rgba(255,249,241,0.16)',
                color: '#FFF9F1',
                borderColor: 'rgba(255,249,241,0.38)',
              }}
            >
              Reset Demo Data
            </button>
            <button
              type="button"
              onClick={onExitDemo}
              style={{
                ...PILL,
                minHeight: '32px',
                padding: '4px 12px',
                background: 'rgba(255,249,241,0.1)',
                color: '#FFF9F1',
                borderColor: 'rgba(255,249,241,0.28)',
              }}
            >
              Exit Demo
            </button>
          </div>
        </div>

        {/* Header */}
        <header
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            paddingBottom: '12px',
            borderBottom: '1px solid rgba(48,43,40,0.12)',
          }}
        >
          <div>
            <p
              style={{
                margin: '0 0 4px',
                fontSize: '11px',
                letterSpacing: '0.2em',
                textTransform: 'uppercase',
                color: 'var(--aom-matcha)',
                fontWeight: 600,
              }}
            >
              Art of Matcha · Interactive Owner Demo
            </p>
            <h1
              style={{
                margin: 0,
                fontFamily: 'var(--aom-font-display)',
                fontSize: 'clamp(28px, 4vw, 42px)',
                fontWeight: 500,
                lineHeight: 1.04,
              }}
            >
              Café Operations Dashboard
            </h1>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <button type="button" style={PILL} onClick={onPreviewMenu}>
              Preview /menu Live
            </button>
            <button type="button" style={PILL} onClick={onBackToSite}>
              Back to Website
            </button>
          </div>
        </header>

        {/* 5-Role Perspective Switcher */}
        <section
          aria-label="Switch fictional staff role"
          style={{
            ...CARD_STYLE,
            padding: '14px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', letterSpacing: '0.12em', textTransform: 'uppercase', fontWeight: 700, color: 'var(--aom-matcha)' }}>
              Demo Persona: {activeMember.displayName} · {activeMember.label}
            </span>
            <span style={{ fontSize: '12.5px', opacity: 0.72 }}>
              {activeMember.email} · {activeMember.responsibilities}
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {SHOWCASE_ROSTER.map((member) => {
              const active = member.role === role;
              return (
                <button
                  key={member.role}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    switchDemoRole(member.role);
                    setBanner({
                      tone: 'ok',
                      text: `Switched demo perspective to ${member.displayName} (${member.label}) — role-based permissions updated immediately.`,
                    });
                  }}
                  style={active ? PRIMARY : PILL}
                >
                  {member.displayName} · {member.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Primary 6-Workspace Navigation */}
        <nav aria-label="Owner demo workspaces" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            aria-pressed={workspace === 'orders'}
            style={workspace === 'orders' ? PRIMARY : PILL}
            onClick={() => setWorkspace('orders')}
          >
            Pickup Orders ({sandbox.orders.length})
          </button>
          <button
            type="button"
            aria-pressed={workspace === 'reservations'}
            style={workspace === 'reservations' ? PRIMARY : PILL}
            onClick={() => setWorkspace('reservations')}
          >
            Table Reservations (
            {(sandbox.reservationsByLoc.blush?.length ?? 0) +
              (sandbox.reservationsByLoc.greenhouse?.length ?? 0)}
            )
          </button>
          {perms.manageCatalog && (
            <button
              type="button"
              aria-pressed={workspace === 'catalog'}
              style={workspace === 'catalog' ? PRIMARY : PILL}
              onClick={() => setWorkspace('catalog')}
            >
              Menu &amp; Sold-Out ({sandbox.catalogItems.length})
            </button>
          )}
          {perms.viewSales && (
            <button
              type="button"
              aria-pressed={workspace === 'sales'}
              style={workspace === 'sales' ? PRIMARY : PILL}
              onClick={() => setWorkspace('sales')}
            >
              Reports &amp; Sales
            </button>
          )}
          {perms.viewEmails && (
            <button
              type="button"
              aria-pressed={workspace === 'emails'}
              style={workspace === 'emails' ? PRIMARY : PILL}
              onClick={() => setWorkspace('emails')}
            >
              Email Previews ({sandbox.emails.length})
            </button>
          )}
          <button
            type="button"
            aria-pressed={workspace === 'team'}
            style={workspace === 'team' ? PRIMARY : PILL}
            onClick={() => setWorkspace('team')}
          >
            Team &amp; Roles ({sandbox.team.length})
          </button>
        </nav>

        {/* Action Feedback Banner */}
        {banner && (
          <div
            role="status"
            style={{
              padding: '12px 16px',
              borderRadius: '14px',
              background: banner.tone === 'ok' ? '#EBF1E2' : 'rgba(163,67,79,0.12)',
              color: banner.tone === 'ok' ? '#27402B' : '#8E2936',
              fontSize: '13.5px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss notice"
              style={{
                border: 0,
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: '16px',
                fontWeight: 700,
                padding: '0 4px',
              }}
            >
              ×
            </button>
          </div>
        )}

        {/* ============================================================ */}
        {/* WORKSPACE 1: PICKUP ORDERS QUEUE                             */}
        {/* ============================================================ */}
        {workspace === 'orders' && (
          <section style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                  Pickup Orders Queue (Sample Data)
                </h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.74 }}>
                  Explore barista fulfillment, unpaid-order prep safety guards, and simulated owner refunds. Marking an order <strong>Ready for Pickup</strong> generates a live preview in <strong>Email Previews</strong>.
                </p>
              </div>
              <StaffExportButtons
                canExport={perms.exportData}
                onExportCsv={() => handleExportDemoOrders('csv')}
                onExportXlsx={() => handleExportDemoOrders('xlsx')}
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {(
                  [
                    ['all', 'All'],
                    ['paid', 'New Paid'],
                    ['preparing', 'Preparing'],
                    ['ready_for_pickup', 'Ready'],
                    ['completed', 'Completed'],
                    ['unpaid', 'Unpaid'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setOrderFilter(key)}
                    style={orderFilter === key ? PRIMARY : PILL}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', fontSize: '12.5px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  From
                  <input
                    type="date"
                    aria-label="Filter sample orders from date"
                    value={orderDateFrom}
                    onChange={(e) => setOrderDateFrom(e.target.value)}
                    style={{ ...INPUT_STYLE, height: '34px' }}
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  To
                  <input
                    type="date"
                    aria-label="Filter sample orders to date"
                    value={orderDateTo}
                    onChange={(e) => setOrderDateTo(e.target.value)}
                    style={{ ...INPUT_STYLE, height: '34px' }}
                  />
                </label>
                {(orderDateFrom || orderDateTo) && (
                  <button
                    type="button"
                    style={PILL}
                    onClick={() => {
                      setOrderDateFrom('');
                      setOrderDateTo('');
                    }}
                  >
                    Clear Dates
                  </button>
                )}
                <button
                  type="button"
                  style={PILL}
                  onClick={() => setOrderSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                >
                  Sort: {orderSortDir === 'desc' ? 'Newest First ↓' : 'Oldest First ↑'}
                </button>
              </div>
            </div>

            {!perms.updateOrderStatus && (
              <p style={{ margin: 0, fontSize: '13px', padding: '10px 14px', borderRadius: '12px', background: 'rgba(58,90,64,0.08)' }}>
                <strong>Read-Only Order Queue ({activeMember.label}):</strong> {activeMember.displayName} can inspect pickup orders for guest coordination, while drink prep transitions are reserved for Barista, Shift Lead, Café Manager, and Owner roles.
              </p>
            )}

            <div style={{ display: 'grid', gap: '14px' }}>
              {filteredOrders.length === 0 ? (
                <p style={{ margin: 0, fontSize: '14px', opacity: 0.7 }}>No sample orders match this filter.</p>
              ) : (
                filteredOrders.map((ord) => (
                  <DemoOrderCard
                    key={ord.orderNo}
                    order={ord}
                    canUpdateStatus={perms.updateOrderStatus}
                    canIssueRefund={perms.issueRefund}
                    onTransition={(target) => notify(updateDemoOrderStatus(ord.orderNo, target))}
                    onOpenRefund={() =>
                      setRefundModal({
                        orderNo: ord.orderNo,
                        customerName: ord.customerName,
                        amountCents: Math.max(0, ord.totalCents - ord.refundedCents),
                        reason: 'Customer requested sample refund',
                      })
                    }
                  />
                ))
              )}
            </div>
          </section>
        )}

        {/* ============================================================ */}
        {/* WORKSPACE 2: TABLE RESERVATIONS                              */}
        {/* ============================================================ */}
        {workspace === 'reservations' && (
          <section style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                  Table Reservations &amp; Floor Plan (Sample)
                </h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.74 }}>
                  Both fictional cafés share independent table inventories, reservation hours, last-seating cutoffs, holiday blocks, exports, and staff audit trails.
                </p>
              </div>
            </div>

            {/* Restored 4-Card KPI Summary Strip */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '10px' }}>
              <KpiTile label="Upcoming Confirmed" value={String(confirmedCount)} />
              <KpiTile label="Currently Seated" value={String(seatedCount)} />
              <KpiTile label="Active Covers" value={String(activeCovers)} />
              <KpiTile
                label="Active Capacity"
                value={`${activeTablesCount.tables} tables`}
                sub={`${activeTablesCount.seats} seats`}
                tone="accent"
              />
            </div>

            {/* Location & Sub-Tab Controls */}
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {(
                  [
                    ['all', 'All Locations'],
                    ['blush', 'The Blush House'],
                    ['greenhouse', 'The Greenhouse'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={locationFilter === id}
                    onClick={() => {
                      setLocationFilter(id);
                      if (id !== 'all') setSettingsLocation(id);
                    }}
                    style={locationFilter === id ? PRIMARY : PILL}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '6px', marginLeft: 'auto', maxWidth: '100%' }}>
                <button type="button" style={resTab === 'bookings' ? PRIMARY : PILL} onClick={() => setResTab('bookings')}>
                  Bookings
                </button>
                <button type="button" style={resTab === 'tables' ? PRIMARY : PILL} onClick={() => setResTab('tables')}>
                  Tables &amp; Hours
                </button>
                {perms.manageBlockedDates && (
                  <button type="button" style={resTab === 'blocked' ? PRIMARY : PILL} onClick={() => setResTab('blocked')}>
                    Blocked Dates
                  </button>
                )}
                {perms.viewAuditLog && (
                  <button type="button" style={resTab === 'audit' ? PRIMARY : PILL} onClick={() => setResTab('audit')}>
                    Audit Log ({sandbox.audit.length})
                  </button>
                )}
              </div>
            </div>

            {/* Sub-tab: Bookings */}
            {resTab === 'bookings' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {/* Date Filtering & Sorting Bar (intentional 2-row grouping in Single Date & Date Range modes) */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', borderRadius: '14px', background: 'var(--aom-cream)' }}>
                  {/* Row 1: Date mode controls (+ Sort inline when Upcoming 30 Days is active) */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                      <button
                        type="button"
                        style={resDateMode === 'upcoming' ? PRIMARY : PILL}
                        onClick={() => setResDateMode('upcoming')}
                      >
                        Upcoming (30 Days)
                      </button>
                      <button
                        type="button"
                        style={resDateMode === 'single' ? PRIMARY : PILL}
                        onClick={() => setResDateMode('single')}
                      >
                        Single Date
                      </button>
                      <button
                        type="button"
                        style={resDateMode === 'range' ? PRIMARY : PILL}
                        onClick={() => setResDateMode('range')}
                      >
                        Date Range
                      </button>
                    </div>

                    {resDateMode === 'upcoming' && (
                      <button
                        type="button"
                        style={PILL}
                        onClick={() => setResSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                      >
                        Sort: {resSortDir === 'asc' ? 'Soonest First ↑' : 'Latest First ↓'}
                      </button>
                    )}
                  </div>

                  {/* Row 2 (Single Date mode): ← Prev + Date selector + Next →, Today, Tomorrow, Sort */}
                  {resDateMode === 'single' && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                      <div style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                        <button type="button" style={PILL} onClick={() => setResSelectedDate(shiftIso(resSelectedDate, -1))}>
                          ← Prev
                        </button>
                        <input
                          type="date"
                          aria-label="Filter reservations by date"
                          value={resSelectedDate}
                          onChange={(e) => setResSelectedDate(e.target.value)}
                          style={{ ...INPUT_STYLE, height: '36px' }}
                        />
                        <button type="button" style={PILL} onClick={() => setResSelectedDate(shiftIso(resSelectedDate, 1))}>
                          Next →
                        </button>
                      </div>
                      <button type="button" style={PILL} onClick={() => setResSelectedDate(demoTodayIso())}>
                        Today
                      </button>
                      <button type="button" style={PILL} onClick={() => setResSelectedDate(shiftIso(demoTodayIso(), 1))}>
                        Tomorrow
                      </button>
                      <button
                        type="button"
                        style={PILL}
                        onClick={() => setResSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                      >
                        Sort: {resSortDir === 'asc' ? 'Soonest First ↑' : 'Latest First ↓'}
                      </button>
                    </div>
                  )}

                  {/* Row 2 (Date Range mode): From + To date inputs, Sort */}
                  {resDateMode === 'range' && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px', whiteSpace: 'nowrap' }}>
                        From
                        <input
                          type="date"
                          aria-label="Filter reservations from date"
                          value={resRangeFrom}
                          onChange={(e) => setResRangeFrom(e.target.value)}
                          style={{ ...INPUT_STYLE, height: '36px' }}
                        />
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px', whiteSpace: 'nowrap' }}>
                        To
                        <input
                          type="date"
                          aria-label="Filter reservations to date"
                          value={resRangeTo}
                          onChange={(e) => setResRangeTo(e.target.value)}
                          style={{ ...INPUT_STYLE, height: '36px' }}
                        />
                      </label>
                      <button
                        type="button"
                        style={PILL}
                        onClick={() => setResSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                      >
                        Sort: {resSortDir === 'asc' ? 'Soonest First ↑' : 'Latest First ↓'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Status Filter + Owner-Only Exports */}
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {(['all', 'confirmed', 'seated', 'completed', 'no_show', 'cancelled'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setResStatusFilter(st)}
                        style={resStatusFilter === st ? PRIMARY : PILL}
                      >
                        {st === 'all' ? 'All Statuses' : RES_STATUS_STYLE[st].label}
                      </button>
                    ))}
                  </div>

                  <StaffExportButtons
                    canExport={perms.exportData}
                    onExportCsv={() => handleExportDemoReservations('csv')}
                    onExportXlsx={() => handleExportDemoReservations('xlsx')}
                    onExportJson={() => handleExportDemoReservations('json')}
                  />
                </div>

                {!perms.updateReservationStatus && (
                  <p style={{ margin: 0, fontSize: '13px', padding: '10px 14px', borderRadius: '12px', background: 'rgba(58,90,64,0.08)' }}>
                    <strong>Read-Only Schedule ({activeMember.label}):</strong> {activeMember.displayName} can view reservations for prep planning; seating changes require Host, Shift Lead, Café Manager, or Owner.
                  </p>
                )}

                {visibleReservations.length === 0 ? (
                  <p style={{ margin: 0, padding: '20px', textAlign: 'center', borderRadius: '14px', background: 'var(--aom-cream)', fontSize: '14px', opacity: 0.78 }}>
                    No sample reservations match your current location, date, and status filters.
                  </p>
                ) : (
                  visibleReservations.map((b) => {
                    const badge = RES_STATUS_STYLE[b.status];
                    const showContact = Boolean(revealedContacts[b.reference]);
                    return (
                      <article
                        key={b.reference}
                        style={{
                          border: '1px solid rgba(48,43,40,0.1)',
                          borderRadius: '16px',
                          padding: '14px 16px',
                          display: 'flex',
                          flexWrap: 'wrap',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '12px',
                        }}
                      >
                        <div style={{ minWidth: '240px', flex: '1 1 320px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: '15.5px' }}>{b.guestName}</strong>
                            <span
                              style={{
                                padding: '3px 10px',
                                borderRadius: '999px',
                                fontSize: '12px',
                                fontWeight: 600,
                                background: badge.bg,
                                color: badge.color,
                              }}
                            >
                              {badge.label}
                            </span>
                            <span style={{ fontSize: '12px', opacity: 0.7 }}>{b.locationName}</span>
                            <code style={{ fontSize: '11.5px', opacity: 0.65 }}>{b.reference}</code>
                          </div>
                          <p style={{ margin: '6px 0 0', fontSize: '13.5px', opacity: 0.86 }}>
                            {b.date} · {formatClock(b.startsAt)} ({b.durationMinutes}m) · Party of {b.partySize} · {b.tableLabel}
                            {b.specialRequests ? ` · Note: "${b.specialRequests}"` : ''}
                          </p>
                          <p style={{ margin: '4px 0 0', fontSize: '12px', opacity: 0.68 }}>
                            {perms.updateReservationStatus ? (
                              <>
                                Synthetic guest contact:{' '}
                                {showContact ? b.guestEmail : maskEmail(b.guestEmail)} ·{' '}
                                {showContact ? b.guestPhone : maskPhone(b.guestPhone)}{' '}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRevealedContacts((prev) => ({
                                      ...prev,
                                      [b.reference]: !prev[b.reference],
                                    }))
                                  }
                                  style={{
                                    border: 0,
                                    background: 'transparent',
                                    color: 'var(--aom-matcha)',
                                    cursor: 'pointer',
                                    fontSize: '12px',
                                    textDecoration: 'underline',
                                    padding: 0,
                                  }}
                                >
                                  {showContact ? 'Hide contact' : 'Show contact'}
                                </button>
                              </>
                            ) : (
                              'Guest contact hidden for this role (Host, Shift Lead, Manager, or Owner required).'
                            )}
                          </p>
                        </div>

                        {perms.updateReservationStatus && (
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            {b.status === 'confirmed' && (
                              <button
                                type="button"
                                style={PRIMARY}
                                onClick={() => notify(updateDemoReservationStatus(b._locKey, b.reference, 'seated'))}
                              >
                                Mark Seated
                              </button>
                            )}
                            {b.status === 'seated' && (
                              <button
                                type="button"
                                style={PRIMARY}
                                onClick={() => notify(updateDemoReservationStatus(b._locKey, b.reference, 'completed'))}
                              >
                                Complete
                              </button>
                            )}
                            {b.status === 'confirmed' && (
                              <button
                                type="button"
                                style={PILL}
                                onClick={() => notify(updateDemoReservationStatus(b._locKey, b.reference, 'no_show'))}
                              >
                                No-Show
                              </button>
                            )}
                            {b.status !== 'cancelled' && b.status !== 'completed' && (
                              <button
                                type="button"
                                style={DANGER_PILL}
                                onClick={() => notify(updateDemoReservationStatus(b._locKey, b.reference, 'cancelled'))}
                              >
                                Cancel
                              </button>
                            )}
                            {(b.status === 'cancelled' || b.status === 'no_show') && (
                              <button
                                type="button"
                                style={PILL}
                                onClick={() => notify(updateDemoReservationStatus(b._locKey, b.reference, 'confirmed'))}
                              >
                                Restore Confirmed
                              </button>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            )}

            {/* Sub-tab: Tables & Hours (shared presentation component) */}
            {resTab === 'tables' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {SHOWCASE_LOCATIONS.map((loc) => (
                      <button
                        key={loc.locationId}
                        type="button"
                        onClick={() => setSettingsLocation(loc.locationId as 'blush' | 'greenhouse')}
                        style={settingsLocation === loc.locationId ? PRIMARY : PILL}
                      >
                        {loc.displayName}
                      </button>
                    ))}
                  </div>
                </div>
                <TablesAndHoursEditor
                  locationName={settingsLocation === 'blush' ? 'The Blush House' : 'The Greenhouse'}
                  canEdit={perms.manageSettings}
                  readOnlyNotice="Owner-Only Configuration: Switch to Sophia Bennett (Owner) to edit tables, reservation hours, unavailable days, or the last-seating cutoff."
                  draftTables={draftTables}
                  onChangeTables={setDraftTables}
                  draftHours={draftHours}
                  onChangeHours={setDraftHours}
                  businessHours={SHOWCASE_BUSINESS_HOURS[settingsLocation]}
                  draftCutoff={draftCutoff}
                  onChangeCutoff={setDraftCutoff}
                  settingsDirty={settingsDirty}
                  onSave={handleSaveTables}
                  newTableLabel={newTableLabel}
                  onChangeNewTableLabel={setNewTableLabel}
                  newTableMin={newTableMin}
                  onChangeNewTableMin={setNewTableMin}
                  newTableMax={newTableMax}
                  onChangeNewTableMax={setNewTableMax}
                  onAddTable={handleAddDraftTable}
                  availability={liveDemoAvailability}
                  availabilityPartySize={previewPartySize}
                  onChangeAvailabilityPartySize={setPreviewPartySize}
                  previewDate={previewDate}
                  onChangePreviewDate={setPreviewDate}
                  tablePlaceholder="New sample table name (e.g. Patio Bistro 9)"
                />
              </div>
            )}

            {/* Sub-tab: Blocked Dates */}
            {resTab === 'blocked' && perms.manageBlockedDates && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {SHOWCASE_LOCATIONS.map((loc) => (
                    <button
                      key={loc.locationId}
                      type="button"
                      onClick={() => setSettingsLocation(loc.locationId as 'blush' | 'greenhouse')}
                      style={settingsLocation === loc.locationId ? PRIMARY : PILL}
                    >
                      {loc.displayName}
                    </button>
                  ))}
                </div>
                <form onSubmit={handleBlockDateSubmit} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                  <input type="date" value={blockDateInput} onChange={(e) => setBlockDateInput(e.target.value)} style={INPUT_STYLE} />
                  <input
                    type="text"
                    value={blockReasonInput}
                    onChange={(e) => setBlockReasonInput(e.target.value)}
                    placeholder="Closure reason"
                    style={{ ...INPUT_STYLE, flex: '1 1 220px' }}
                  />
                  <button type="submit" style={PRIMARY}>Block Date (Sample)</button>
                </form>
                <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
                  {blockedForLoc.map((d) => (
                    <li
                      key={d.date}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '12px 14px',
                        borderRadius: '12px',
                        background: 'var(--aom-cream)',
                      }}
                    >
                      <span><strong>{d.date}</strong> · {d.reason}</span>
                      <button type="button" style={PILL} onClick={() => notify(removeDemoBlockedDate(settingsLocation, d.date))}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Sub-tab: Audit Log */}
            {resTab === 'audit' && perms.viewAuditLog && (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
                {sandbox.audit.map((entry) => (
                  <li key={entry.id} style={{ padding: '12px 14px', borderRadius: '12px', background: 'var(--aom-cream)', fontSize: '13.5px' }}>
                    <strong>{entry.action}</strong>
                    {entry.targetReference ? <> on <code>{entry.targetReference}</code></> : null} — {entry.summary}
                    <div style={{ fontSize: '12px', opacity: 0.66, marginTop: '3px' }}>
                      {entry.actorEmail} ({entry.actorRole}) · {formatShortDateTime(entry.occurredAt)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* ============================================================ */}
        {/* WORKSPACE 3: MENU & SOLD-OUT MANAGER                         */}
        {/* ============================================================ */}
        {workspace === 'catalog' && perms.manageCatalog && (
          <section style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                  Menu Pricing &amp; Sold-Out Manager (Sample)
                </h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.74 }}>
                  Toggle items Sold Out or adjust sample prices below, then click <strong>Preview /menu Live</strong> to see your changes reflected across the storefront in <strong>this browser tab only</strong>. Real Square Catalog items are never modified.
                </p>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <StaffExportButtons
                  canExport={perms.exportData}
                  onExportCsv={() => handleExportDemoCatalog('csv')}
                  onExportXlsx={() => handleExportDemoCatalog('xlsx')}
                />
                <button type="button" style={PRIMARY} onClick={onPreviewMenu}>
                  Preview Changes on /menu →
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gap: '10px' }}>
              {sandbox.catalogItems.map((item) => {
                const draftVal = priceDrafts[item.id] ?? (item.priceCents / 100).toFixed(2);
                return (
                  <article
                    key={item.id}
                    style={{
                      border: '1px solid rgba(48,43,40,0.1)',
                      borderRadius: '16px',
                      padding: '14px 16px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      background: item.available ? '#fff' : 'rgba(163,67,79,0.04)',
                    }}
                  >
                    <div style={{ minWidth: '210px', flex: '1 1 260px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '15.5px' }}>{item.name}</strong>
                        <span
                          style={{
                            padding: '2px 9px',
                            borderRadius: '999px',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            background: item.available ? '#DDE5C9' : 'rgba(163,67,79,0.16)',
                            color: item.available ? '#27402B' : '#8E2936',
                          }}
                        >
                          {item.available ? 'In Stock' : 'Sold Out'}
                        </span>
                      </div>
                      <p style={{ margin: '4px 0 0', fontSize: '12.5px', opacity: 0.7 }}>
                        {item.category === 'drink' ? 'Signature Drink' : 'Bakery Pastry'} · Current sample price: <strong>{formatPrice(item.priceCents)}</strong> (default {formatPrice(item.defaultPriceCents)})
                      </p>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '13px' }}>
                        <span>$</span>
                        <input
                          type="number"
                          step="0.25"
                          min="0.50"
                          max="50.00"
                          aria-label={`Sample price for ${item.name}`}
                          value={draftVal}
                          onChange={(e) =>
                            setPriceDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          style={{ ...INPUT_STYLE, width: '88px' }}
                        />
                      </label>
                      <button
                        type="button"
                        style={PILL}
                        onClick={() => handleSaveCatalogPrice(item.id, item.priceCents)}
                      >
                        Save Price
                      </button>
                      <button
                        type="button"
                        style={item.available ? DANGER_PILL : PRIMARY}
                        onClick={() =>
                          notify(updateDemoCatalogItem(item.id, { available: !item.available }))
                        }
                      >
                        {item.available ? 'Mark Sold Out' : 'Restore In Stock'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* ============================================================ */}
        {/* WORKSPACE 4: REPORTS & SALES                                 */}
        {/* ============================================================ */}
        {workspace === 'sales' && perms.viewSales && (
          <section style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '18px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                  Reports &amp; Sales Summary (Sample Data)
                </h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.74 }}>
                  Dynamically calculated from your browser session&apos;s sample orders and sample refunds. Issue a sample refund in <strong>Pickup Orders</strong> to watch net collected revenue adjust live.
                </p>
              </div>
              <StaffExportButtons
                canExport={perms.exportData}
                onExportCsv={() => handleExportDemoSales('csv')}
                onExportXlsx={() => handleExportDemoSales('xlsx')}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px' }}>
              <KpiTile label="Gross Collected (Sample)" value={formatPrice(salesSummary.grossCollectedCents)} />
              <KpiTile label="Sample Refunds" value={formatPrice(salesSummary.refundsTotalCents)} tone="warn" />
              <KpiTile label="Net Collected (Sample)" value={formatPrice(salesSummary.netCollectedCents)} tone="accent" />
              <KpiTile
                label="Orders Breakdown"
                value={`${salesSummary.paidOrderCount} paid`}
                sub={`${salesSummary.unpaidOrderCount} unpaid · ${salesSummary.canceledOrderCount} canceled`}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '16px' }}>
              <div style={{ padding: '16px', borderRadius: '16px', background: 'var(--aom-cream)' }}>
                <h3 style={{ margin: '0 0 10px', fontSize: '16px' }}>Item Sales Breakdown (Sample)</h3>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13.5px' }}>
                    <thead>
                      <tr style={{ textAlign: 'left', borderBottom: '1px solid rgba(48,43,40,0.14)' }}>
                        <th style={{ padding: '6px 4px' }}>Item</th>
                        <th style={{ padding: '6px 4px', textAlign: 'right' }}>Qty</th>
                        <th style={{ padding: '6px 4px', textAlign: 'right' }}>Gross</th>
                      </tr>
                    </thead>
                    <tbody>
                      {salesSummary.itemSales.map((row) => (
                        <tr key={row.name} style={{ borderBottom: '1px solid rgba(48,43,40,0.06)' }}>
                          <td style={{ padding: '7px 4px' }}>{row.name}</td>
                          <td style={{ padding: '7px 4px', textAlign: 'right' }}>{row.quantitySold}</td>
                          <td style={{ padding: '7px 4px', textAlign: 'right', fontWeight: 600 }}>
                            {formatPrice(row.grossCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div style={{ padding: '16px', borderRadius: '16px', background: 'var(--aom-cream)' }}>
                <h3 style={{ margin: '0 0 10px', fontSize: '16px' }}>
                  Recent Sample Refunds ({salesSummary.refundCount})
                </h3>
                {salesSummary.recentRefunds.length === 0 ? (
                  <p style={{ margin: 0, fontSize: '13.5px', opacity: 0.72 }}>
                    No sample refunds issued yet. Open <strong>Pickup Orders</strong> and click <strong>Issue Sample Refund</strong> on any paid order to test the full refund accounting flow.
                  </p>
                ) : (
                  <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
                    {salesSummary.recentRefunds.map((ref) => (
                      <li
                        key={ref.id}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '12px',
                          background: '#fff',
                          border: '1px solid rgba(142,41,54,0.18)',
                          fontSize: '13px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                          <strong>{ref.orderNo} · {ref.customerName}</strong>
                          <strong style={{ color: '#8E2936' }}>-{formatPrice(ref.amountCents)}</strong>
                        </div>
                        <div style={{ fontSize: '12px', opacity: 0.72, marginTop: '3px' }}>
                          {ref.id} · {ref.status} {ref.reason ? `· ${ref.reason}` : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        )}

        {/* ============================================================ */}
        {/* WORKSPACE 5: TRANSACTIONAL EMAIL PREVIEWS                    */}
        {/* ============================================================ */}
        {workspace === 'emails' && perms.viewEmails && (
          <section style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div>
              <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                Transactional Email Previews (Demo Only)
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.74 }}>
                Preview the branded emails Art of Matcha generates for pickup orders, ready-on-counter alerts, table reservations, and Matcha Club signups. <strong>No real external emails are ever sent in Portfolio Demo mode.</strong>
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '16px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {sandbox.emails.map((em) => {
                  const active = selectedEmail?.id === em.id;
                  return (
                    <button
                      key={em.id}
                      type="button"
                      onClick={() => setSelectedEmailId(em.id)}
                      style={{
                        textAlign: 'left',
                        padding: '12px 14px',
                        borderRadius: '14px',
                        border: active ? '2px solid var(--aom-matcha)' : '1px solid rgba(48,43,40,0.12)',
                        background: active ? '#F4F7EE' : '#fff',
                        cursor: 'pointer',
                        color: 'var(--aom-ink)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: '11px',
                            fontWeight: 700,
                            textTransform: 'uppercase',
                            letterSpacing: '0.08em',
                            color: 'var(--aom-matcha)',
                          }}
                        >
                          {EMAIL_CATEGORY_LABEL[em.category] ?? em.category}
                        </span>
                        <span style={{ fontSize: '11.5px', opacity: 0.65 }}>{formatShortDateTime(em.sentAt)}</span>
                      </div>
                      <div style={{ fontWeight: 600, fontSize: '13.5px', marginTop: '4px' }}>{em.subject}</div>
                      <div style={{ fontSize: '12px', opacity: 0.68, marginTop: '2px' }}>
                        To: {em.toMasked} · Ref: {em.reference}
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedEmail && (
                <div
                  style={{
                    borderRadius: '16px',
                    border: '1px solid rgba(48,43,40,0.14)',
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    background: 'var(--aom-cream)',
                  }}
                >
                  <div
                    style={{
                      padding: '12px 16px',
                      borderBottom: '1px solid rgba(48,43,40,0.1)',
                      background: '#fff',
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    <div style={{ fontSize: '12.5px' }}>
                      <div><strong>Subject:</strong> {selectedEmail.subject}</div>
                      <div style={{ opacity: 0.72 }}><strong>From:</strong> {selectedEmail.from} · <strong>To:</strong> {selectedEmail.toMasked}</div>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        type="button"
                        style={emailViewMode === 'html' ? PRIMARY : PILL}
                        onClick={() => setEmailViewMode('html')}
                      >
                        HTML Preview
                      </button>
                      <button
                        type="button"
                        style={emailViewMode === 'text' ? PRIMARY : PILL}
                        onClick={() => setEmailViewMode('text')}
                      >
                        Plain Text
                      </button>
                    </div>
                  </div>
                  {emailViewMode === 'html' ? (
                    <iframe
                      title={`Email preview: ${selectedEmail.subject}`}
                      sandbox=""
                      srcDoc={selectedEmail.html}
                      style={{ width: '100%', minHeight: '260px', border: 0, background: '#FFF9F1' }}
                    />
                  ) : (
                    <pre
                      style={{
                        margin: 0,
                        padding: '16px',
                        whiteSpace: 'pre-wrap',
                        fontFamily: 'inherit',
                        fontSize: '13.5px',
                        lineHeight: 1.55,
                      }}
                    >
                      {selectedEmail.text}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {/* ============================================================ */}
        {/* WORKSPACE 6: TEAM & EMPLOYEE MANAGEMENT + RBAC MATRIX        */}
        {/* ============================================================ */}
        {workspace === 'team' && (
          <section style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '18px' }}>
            <div>
              <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                Team &amp; Role-Based Access Control (Sample)
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.74 }}>
                Art of Matcha enforces 5 distinct café roles with exact server-side permissions. As <strong>Owner</strong>, test inviting sample staff, changing roles, or revoking access inside your isolated demo session.
              </p>
            </div>

            {perms.manageSettings ? (
              <form
                onSubmit={handleInviteSubmit}
                style={{
                  padding: '14px 16px',
                  borderRadius: '16px',
                  background: 'var(--aom-cream)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '10px',
                  alignItems: 'center',
                }}
              >
                <strong style={{ fontSize: '13.5px', marginRight: '4px' }}>Invite Sample Employee:</strong>
                <input
                  type="text"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="Full name (e.g. Jordan Kim)"
                  style={{ ...INPUT_STYLE, flex: '1 1 200px' }}
                />
                <select
                  aria-label="New employee role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as StaffRole)}
                  style={INPUT_STYLE}
                >
                  {ALL_ROLES.map((r) => (
                    <option key={r.role} value={r.role}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <button type="submit" style={PRIMARY}>
                  Add Sample Employee
                </button>
              </form>
            ) : (
              <p style={{ margin: 0, fontSize: '13px', padding: '10px 14px', borderRadius: '12px', background: 'rgba(58,90,64,0.08)' }}>
                <strong>Owner-Only Team Administration:</strong> Switch to <strong>Sophia Bennett (Owner)</strong> to invite sample employees, change roles, or revoke access.
              </p>
            )}

            {/* Roster List */}
            <div style={{ display: 'grid', gap: '10px' }}>
              {sandbox.team.map((member) => (
                <article
                  key={member.id}
                  style={{
                    padding: '14px 16px',
                    borderRadius: '16px',
                    border: '1px solid rgba(48,43,40,0.1)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    opacity: member.active ? 1 : 0.65,
                  }}
                >
                  <div style={{ minWidth: '220px', flex: '1 1 280px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '15.5px' }}>{member.displayName}</strong>
                      <span
                        style={{
                          padding: '2px 10px',
                          borderRadius: '999px',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          background: member.active ? '#DDE5C9' : 'rgba(163,67,79,0.14)',
                          color: member.active ? '#27402B' : '#8E2936',
                        }}
                      >
                        {member.active ? member.label : `${member.label} · Revoked`}
                      </span>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: '12.5px', opacity: 0.72 }}>
                      {member.email} · {member.responsibilities}
                    </p>
                  </div>

                  {perms.manageSettings && (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <select
                        aria-label={`Role for ${member.displayName}`}
                        value={member.role}
                        disabled={member.id === 'staff-owner-1'}
                        onChange={(e) =>
                          notify(updateDemoTeamMemberRole(member.id, e.target.value as StaffRole))
                        }
                        style={{
                          ...INPUT_STYLE,
                          opacity: member.id === 'staff-owner-1' ? 0.65 : 1,
                        }}
                      >
                        {ALL_ROLES.map((r) => (
                          <option key={r.role} value={r.role}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                      {member.id !== 'staff-owner-1' && (
                        <button
                          type="button"
                          style={member.active ? DANGER_PILL : PILL}
                          onClick={() => notify(toggleDemoTeamMemberAccess(member.id))}
                        >
                          {member.active ? 'Revoke Access' : 'Restore Access'}
                        </button>
                      )}
                    </div>
                  )}
                </article>
              ))}
            </div>

            {/* 5-Role x 12-Permission RBAC Matrix */}
            <div style={{ padding: '16px', borderRadius: '16px', background: 'var(--aom-cream)' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '16px' }}>
                Canonical 5-Role Permission Matrix
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', minWidth: '560px' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1px solid rgba(48,43,40,0.16)' }}>
                      <th style={{ padding: '8px 6px' }}>Permission</th>
                      {ALL_ROLES.map((r) => (
                        <th
                          key={r.role}
                          style={{
                            padding: '8px 6px',
                            textAlign: 'center',
                            background: r.role === role ? 'rgba(58,90,64,0.12)' : 'transparent',
                            borderRadius: '8px 8px 0 0',
                          }}
                        >
                          {r.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {PERMISSION_LABELS.map(({ key: perm, label }) => (
                      <tr key={perm} style={{ borderBottom: '1px solid rgba(48,43,40,0.07)' }}>
                        <td style={{ padding: '7px 6px', fontWeight: 500 }}>{label}</td>
                        {ALL_ROLES.map((r) => {
                          const allowed = showcasePermissionsFor(r.role)[perm];
                          return (
                            <td
                              key={r.role}
                              style={{
                                padding: '7px 6px',
                                textAlign: 'center',
                                fontWeight: 700,
                                color: allowed ? '#27402B' : 'rgba(48,43,40,0.34)',
                                background: r.role === role ? 'rgba(58,90,64,0.06)' : 'transparent',
                              }}
                            >
                              {allowed ? '✓' : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}
      </div>

      {/* ============================================================ */}
      {/* SAMPLE REFUND MODAL                                          */}
      {/* ============================================================ */}
      {refundModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Issue sample refund"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(30,27,25,0.52)',
            display: 'grid',
            placeItems: 'center',
            padding: '16px',
          }}
        >
          <form
            onSubmit={handleConfirmRefund}
            style={{
              width: '100%',
              maxWidth: '460px',
              background: '#fff',
              borderRadius: '22px',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              boxShadow: '0 24px 60px rgba(0,0,0,0.24)',
            }}
          >
            <div>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  color: '#8E2936',
                }}
              >
                Sample Refund · Browser Demo Only
              </span>
              <h3 style={{ margin: '4px 0 0', fontFamily: 'var(--aom-font-display)', fontSize: '28px', fontWeight: 500 }}>
                Refund {refundModal.orderNo}?
              </h3>
            </div>
            <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.5, opacity: 0.85 }}>
              Record a simulated refund of <strong>{formatPrice(refundModal.amountCents)}</strong> for{' '}
              <strong>{refundModal.customerName}</strong>. This updates only your local browser session and{' '}
              <strong>Reports &amp; Sales</strong> — zero Square API calls and no money is moved.
            </p>
            <label style={{ display: 'grid', gap: '5px', fontSize: '13px', fontWeight: 500 }}>
              <span>Reason (Sample)</span>
              <input
                type="text"
                value={refundModal.reason}
                onChange={(e) => setRefundModal({ ...refundModal, reason: e.target.value })}
                style={INPUT_STYLE}
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" style={PILL} onClick={() => setRefundModal(null)}>
                Cancel
              </button>
              <button
                type="submit"
                style={{
                  ...PRIMARY,
                  background: '#8E2936',
                }}
              >
                Confirm Sample Refund
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* HELPER COMPONENTS                                                  */
/* ------------------------------------------------------------------ */

function KpiTile({
  label,
  value,
  sub,
  tone = 'default',
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'default' | 'accent' | 'warn';
}) {
  const bg =
    tone === 'accent' ? '#EBF1E2' : tone === 'warn' ? 'rgba(163,67,79,0.08)' : 'var(--aom-cream)';
  const valColor =
    tone === 'accent' ? '#27402B' : tone === 'warn' ? '#8E2936' : 'var(--aom-ink)';
  return (
    <div style={{ padding: '16px', borderRadius: '16px', background: bg }}>
      <div style={{ fontSize: '12px', fontWeight: 600, opacity: 0.72, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {label}
      </div>
      <div style={{ fontSize: '26px', fontWeight: 700, color: valColor, marginTop: '6px' }}>{value}</div>
      {sub && <div style={{ fontSize: '12px', opacity: 0.7, marginTop: '4px' }}>{sub}</div>}
    </div>
  );
}

function DemoOrderCard({
  order,
  canUpdateStatus,
  canIssueRefund,
  onTransition,
  onOpenRefund,
}: {
  order: StaffOrderSummary;
  canUpdateStatus: boolean;
  canIssueRefund: boolean;
  onTransition: (target: 'preparing' | 'ready_for_pickup' | 'completed' | 'canceled') => void;
  onOpenRefund: () => void;
}) {
  const badge = ORDER_STATUS_META[order.status];
  return (
    <article
      style={{
        border: '1px solid rgba(48,43,40,0.12)',
        borderRadius: '18px',
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        background: '#fff',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
            <strong style={{ fontSize: '16px' }}>{order.orderNo}</strong>
            <span
              style={{
                padding: '3px 10px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 600,
                background: badge.bg,
                color: badge.color,
              }}
            >
              {badge.label}
            </span>
            <span
              style={{
                padding: '3px 10px',
                borderRadius: '999px',
                fontSize: '11.5px',
                fontWeight: 600,
                background: order.paymentVerified ? '#EBF1E2' : '#FCE3CC',
                color: order.paymentVerified ? '#27402B' : '#7A3E0A',
              }}
            >
              {order.paymentVerified ? 'Payment Verified (Demo)' : 'Unpaid · Prep Blocked'}
            </span>
            {order.refundStatus === 'full' && (
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: '999px',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  background: 'rgba(163,67,79,0.14)',
                  color: '#8E2936',
                }}
              >
                Sample Refunded · {formatPrice(order.refundedCents)}
              </span>
            )}
          </div>
          <p style={{ margin: '6px 0 0', fontSize: '13.5px', fontWeight: 500 }}>
            {order.customerName} · {order.pickupLocation}
          </p>
          <p style={{ margin: '3px 0 0', fontSize: '12.5px', opacity: 0.72 }}>
            Placed: {order.placedDate} · {order.placedTime} ({order.timezone}) · Pickup: {order.pickupDateTime}
          </p>
        </div>

        <div style={{ textAlign: 'right' }}>
          <strong style={{ fontSize: '17px' }}>{formatPrice(order.totalCents)}</strong>
          <div style={{ fontSize: '12px', opacity: 0.65 }}>
            Sub {formatPrice(order.subtotalCents)} + Tax {formatPrice(order.taxCents)}
          </div>
        </div>
      </div>

      {/* Items */}
      <ul style={{ listStyle: 'none', padding: '10px 12px', margin: 0, borderRadius: '12px', background: 'var(--aom-cream)', display: 'grid', gap: '6px', fontSize: '13.5px' }}>
        {order.lines.map((line, i) => (
          <li key={`${order.orderNo}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
            <div>
              <strong>{line.quantity}× {line.name}</strong>
              {line.modifiers.length > 0 && (
                <span style={{ opacity: 0.75 }}> — {line.modifiers.join(' · ')}</span>
              )}
              {line.note && (
                <div style={{ fontSize: '12.5px', color: '#6E2630', marginTop: '2px' }}>
                  Barista note: &ldquo;{line.note}&rdquo;
                </div>
              )}
            </div>
            <span style={{ fontWeight: 600 }}>{formatPrice(line.totalCents)}</span>
          </li>
        ))}
      </ul>

      {/* Action Buttons */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        {canUpdateStatus && order.status === 'paid' && (
          <>
            <button type="button" style={PRIMARY} onClick={() => onTransition('preparing')}>
              Start Preparing
            </button>
            <button type="button" style={PILL} onClick={() => onTransition('ready_for_pickup')}>
              Mark Ready for Pickup
            </button>
            <button type="button" style={DANGER_PILL} onClick={() => onTransition('canceled')}>
              Cancel Order
            </button>
          </>
        )}
        {canUpdateStatus && order.status === 'preparing' && (
          <>
            <button type="button" style={PRIMARY} onClick={() => onTransition('ready_for_pickup')}>
              Mark Ready for Pickup
            </button>
            <button type="button" style={PILL} onClick={() => onTransition('completed')}>
              Mark Picked Up
            </button>
            <button type="button" style={DANGER_PILL} onClick={() => onTransition('canceled')}>
              Cancel Order
            </button>
          </>
        )}
        {canUpdateStatus && order.status === 'ready_for_pickup' && (
          <button type="button" style={PRIMARY} onClick={() => onTransition('completed')}>
            Mark Picked Up
          </button>
        )}
        {canUpdateStatus && order.status === 'awaiting_payment' && (
          <>
            <button type="button" style={PILL} onClick={() => onTransition('preparing')}>
              Test Unpaid Prep Guard
            </button>
            <button type="button" style={DANGER_PILL} onClick={() => onTransition('canceled')}>
              Cancel Unpaid Order
            </button>
          </>
        )}
        {canIssueRefund && order.paymentVerified && order.refundStatus !== 'full' && order.status !== 'canceled' && (
          <button type="button" style={DANGER_PILL} onClick={onOpenRefund}>
            Issue Sample Refund
          </button>
        )}
      </div>
    </article>
  );
}

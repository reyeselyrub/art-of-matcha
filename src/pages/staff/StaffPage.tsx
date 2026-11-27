import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { detectDemoMode, useDemoModeStatus } from '../../store/demoMode';
import {
  StaffCatalogPanel,
  StaffEmailsPanel,
  StaffOrdersPanel,
  StaffSalesPanel,
} from './StaffOperationsPanels';

const StaffShowcase = lazy(() =>
  import('./StaffShowcase').then((m) => ({ default: m.StaffShowcase })),
);
import {
  fetchReservationAvailability,
  fetchReservationLocations,
  type PublicReservationLocationSummary,
  type ReservationAvailabilityResponse,
} from '../../services/reservationService';
import {
  addStaffBlockedDate,
  buildStaffReservationsExportUrl,
  devPreviewSignIn,
  devPreviewSignOut,
  fetchStaffAuditLog,
  fetchStaffMe,
  fetchStaffReservations,
  fetchStaffReservationsExportData,
  removeStaffBlockedDate,
  StaffApiError,
  updateStaffLocationSettings,
  updateStaffReservationStatus,
  type ReservationAuditEntry,
  type ReservationRecord,
  type ReservationStatus,
  type StaffMeResponse,
  type StaffReservationListResponse,
  type TableInventoryItem,
  type WeeklyReservationHours,
} from '../../services/staffReservationService';
import { downloadXlsxFile } from '../../lib/spreadsheetExport';
import { buildReservationExportSheet } from '../../lib/staffReportExports';
import { StaffExportButtons } from './shared/StaffExportButtons';
import {
  cafeTodayIso as todayIso,
  formatShortDate,
  maskGuestEmail,
  maskGuestPhone,
  RES_STATUS_STYLE as STATUS_STYLE,
  ROLE_LABELS,
  shiftIsoDate as shiftDate,
} from './shared/staffFormat';
import { TablesAndHoursEditor } from './shared/TablesAndHoursEditor';

type StaffTab = 'bookings' | 'capacity' | 'blocked' | 'audit';
type StaffWorkspace = 'orders' | 'reservations' | 'catalog' | 'sales' | 'emails';
type ReservationDateMode = 'upcoming' | 'single' | 'range';

const DEMO_ROSTER: readonly { name: string; role: 'owner' | 'manager' | 'shift_lead' | 'host' | 'barista'; label: string }[] = [
  { name: 'Sophia Bennett', role: 'owner', label: 'Owner' },
  { name: 'Emma Collins', role: 'manager', label: 'Café Manager' },
  { name: 'Lucas Carter', role: 'shift_lead', label: 'Shift Lead' },
  { name: 'Mia Parker', role: 'host', label: 'Host' },
  { name: 'Noah Wilson', role: 'barista', label: 'Barista' },
];

const PILL_BTN = {
  height: '38px',
  padding: '0 16px',
  borderRadius: '999px',
  border: '1px solid rgba(48,43,40,0.2)',
  background: '#fff',
  color: 'var(--aom-ink)',
  cursor: 'pointer',
  fontSize: '13px',
  fontWeight: 500,
} as const;

const PRIMARY_BTN = {
  height: '40px',
  padding: '0 18px',
  borderRadius: '999px',
  border: 0,
  background: 'var(--aom-matcha)',
  color: 'var(--aom-cream)',
  cursor: 'pointer',
  fontSize: '13.5px',
  fontWeight: 500,
} as const;

/**
 * Protected Café Staff Reservation Dashboard (/staff).
 *
 * Authenticates via Cloudflare Access JWT (verified server-side with RS256 JWKS + RBAC).
 * Never stores STAFF_API_TOKEN or any backend secret in frontend JavaScript.
 */
export function StaffPage() {
  const { active: publicDemoMode, checked } = useDemoModeStatus();

  useEffect(() => {
    if (!checked) void detectDemoMode();
  }, [checked]);

  if (publicDemoMode) {
    return (
      <Suspense
        fallback={
          <main style={{ minHeight: '100vh', background: 'var(--aom-cream)', color: 'var(--aom-ink)', display: 'grid', placeItems: 'center', padding: '24px' }}>
            <p style={{ fontSize: '15px', opacity: 0.72 }}>Loading Art of Matcha portfolio demo…</p>
          </main>
        }
      >
        <StaffShowcase />
      </Suspense>
    );
  }
  if (!checked) {
    return (
      <main
        style={{
          minHeight: '100vh',
          background: 'var(--aom-cream)',
          color: 'var(--aom-ink)',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
        }}
      >
        <p style={{ fontSize: '15px', opacity: 0.72 }}>Loading Art of Matcha staff portal…</p>
      </main>
    );
  }
  return <ProtectedStaffDashboard />;
}

function ProtectedStaffDashboard() {
  const navigate = useNavigate();
  const [me, setMe] = useState<StaffMeResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<{ status: number; message: string; devPreview: boolean } | null>(null);

  const [locations, setLocations] = useState<PublicReservationLocationSummary[]>([]);
  const [locationId, setLocationId] = useState<string>('all');
  const [dateMode, setDateMode] = useState<ReservationDateMode>('upcoming');
  const [selectedDate, setSelectedDate] = useState(() => todayIso());
  const [rangeFrom, setRangeFrom] = useState(() => todayIso());
  const [rangeTo, setRangeTo] = useState(() => shiftDate(todayIso(), 14));
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [availabilityPartySize, setAvailabilityPartySize] = useState<number>(4);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [workspace, setWorkspace] = useState<StaffWorkspace>('orders');
  const [tab, setTab] = useState<StaffTab>('bookings');

  const [board, setBoard] = useState<StaffReservationListResponse | null>(null);
  const [allLocationBoards, setAllLocationBoards] = useState<StaffReservationListResponse[]>([]);
  const [availability, setAvailability] = useState<ReservationAvailabilityResponse | null>(null);
  const [auditEntries, setAuditEntries] = useState<ReservationAuditEntry[]>([]);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [revealedContacts, setRevealedContacts] = useState<Record<string, boolean>>({});

  // Owner-only form state
  const [blockDateInput, setBlockDateInput] = useState(() => shiftDate(todayIso(), 1));
  const [blockReasonInput, setBlockReasonInput] = useState('');
  const [draftTables, setDraftTables] = useState<TableInventoryItem[]>([]);
  const [draftHours, setDraftHours] = useState<WeeklyReservationHours>({});
  const [draftCutoff, setDraftCutoff] = useState<number>(60);
  const [newTableLabel, setNewTableLabel] = useState('');
  const [newTableMin, setNewTableMin] = useState(2);
  const [newTableMax, setNewTableMax] = useState(4);
  const [savingSettings, setSavingSettings] = useState(false);

  const knownLocations =
    locations.length > 0
      ? locations
      : [
          { locationId: 'blush', displayName: 'The Blush House' },
          { locationId: 'greenhouse', displayName: 'The Greenhouse' },
        ];

  const locationDisplayName = (id: string) =>
    knownLocations.find((l) => l.locationId === id)?.displayName ?? id;

  const effectiveSingleLocationId =
    locationId === 'all' ? (knownLocations[0]?.locationId ?? 'blush') : locationId;

  const loadIdentity = useCallback(async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const info = await fetchStaffMe();
      setMe(info);
    } catch (err) {
      setMe(null);
      if (err instanceof StaffApiError) {
        setAuthError({
          status: err.status,
          message: err.message,
          devPreview: err.devPreviewAvailable,
        });
      } else {
        setAuthError({ status: 0, message: 'Unable to verify staff session.', devPreview: false });
      }
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIdentity();
    fetchReservationLocations()
      .then((res) => {
        if (res.locations.length > 0) {
          setLocations(res.locations);
        }
      })
      .catch(() => {});
  }, [loadIdentity]);

  const loadBoard = useCallback(async () => {
    if (!me || !me.actor.permissions.viewReservations) return;
    setLoadingBoard(true);
    try {
      const today = todayIso();
      const rangeParams =
        dateMode === 'upcoming'
          ? { from: today, to: shiftDate(today, 30), status: statusFilter }
          : dateMode === 'range'
            ? { from: rangeFrom || today, to: rangeTo || shiftDate(today, 14), status: statusFilter }
            : { date: selectedDate, status: statusFilter };
      const availDate =
        dateMode === 'upcoming'
          ? shiftDate(today, 1)
          : dateMode === 'range'
            ? (rangeFrom || shiftDate(today, 1))
            : selectedDate;

      if (locationId === 'all' && tab === 'bookings') {
        const targetIds =
          locations.length > 0 ? locations.map((l) => l.locationId) : ['blush', 'greenhouse'];
        const results = await Promise.all(
          targetIds.map((locId) =>
            fetchStaffReservations({ locationId: locId, ...rangeParams }),
          ),
        );
        setAllLocationBoards(results);
        setBoard(results[0] ?? null);
        setAvailability(null);
      } else {
        const targetLoc = locationId === 'all' ? (locations[0]?.locationId ?? 'blush') : locationId;
        const [listData, availData] = await Promise.all([
          fetchStaffReservations({ locationId: targetLoc, ...rangeParams }),
          fetchReservationAvailability(targetLoc, availDate, availabilityPartySize).catch(() => null),
        ]);
        setBoard(listData);
        setAllLocationBoards([listData]);
        setAvailability(availData);
        setDraftTables(listData.tables);
        setDraftHours(listData.weeklyHours);
        setDraftCutoff(listData.lastSeatingMinutesBeforeClose ?? 60);

        if (me.actor.permissions.viewAuditLog) {
          fetchStaffAuditLog(targetLoc, 60)
            .then((a) => setAuditEntries(a.entries))
            .catch(() => {});
        }
      }
    } catch (err) {
      setBanner({
        tone: 'err',
        text: err instanceof StaffApiError ? err.message : 'Could not load reservations.',
      });
    } finally {
      setLoadingBoard(false);
    }
  }, [me, locationId, locations, tab, dateMode, selectedDate, rangeFrom, rangeTo, statusFilter, availabilityPartySize]);

  useEffect(() => {
    if (workspace === 'reservations') {
      void loadBoard();
    }
  }, [workspace, loadBoard]);

  const handleSelectTab = (nextTab: StaffTab) => {
    if (nextTab !== 'bookings' && locationId === 'all') {
      setLocationId(knownLocations[0]?.locationId ?? 'blush');
    }
    setTab(nextTab);
  };

  const handleStatusChange = async (res: ReservationRecord, nextStatus: ReservationStatus) => {
    let reason: string | undefined;
    if (nextStatus === 'cancelled') {
      const entered = window.prompt(
        `Cancel reservation ${res.reference} for ${res.guestName}? Optional note for cancellation record:`,
        'Cancelled by café staff',
      );
      if (entered === null) return;
      reason = entered.trim() || undefined;
    }
    setBusyRef(res.reference);
    setBanner(null);
    try {
      await updateStaffReservationStatus(res.reference, nextStatus, reason);
      setBanner({
        tone: 'ok',
        text: `Updated ${res.reference} (${res.guestName}) to ${STATUS_STYLE[nextStatus].label}.`,
      });
      await loadBoard();
    } catch (err) {
      setBanner({
        tone: 'err',
        text: err instanceof StaffApiError ? err.message : 'Status update failed.',
      });
    } finally {
      setBusyRef(null);
    }
  };

  const handleBlockDate = async (e: FormEvent) => {
    e.preventDefault();
    if (!blockDateInput) return;
    setBanner(null);
    try {
      await addStaffBlockedDate(
        effectiveSingleLocationId,
        blockDateInput,
        blockReasonInput.trim() || undefined,
      );
      setBlockReasonInput('');
      setBanner({
        tone: 'ok',
        text: `Blocked ${blockDateInput} for ${locationDisplayName(effectiveSingleLocationId)}.`,
      });
      await loadBoard();
    } catch (err) {
      setBanner({
        tone: 'err',
        text: err instanceof StaffApiError ? err.message : 'Could not block date.',
      });
    }
  };

  const handleUnblockDate = async (dateStr: string) => {
    setBanner(null);
    try {
      await removeStaffBlockedDate(effectiveSingleLocationId, dateStr);
      setBanner({
        tone: 'ok',
        text: `Unblocked ${dateStr} for ${locationDisplayName(effectiveSingleLocationId)}.`,
      });
      await loadBoard();
    } catch (err) {
      setBanner({
        tone: 'err',
        text: err instanceof StaffApiError ? err.message : 'Could not unblock date.',
      });
    }
  };

  const handleSaveSettings = async () => {
    const cleaned = draftTables.map((t) => {
      const min = Math.max(1, Math.min(12, Math.floor(Number(t.minSeats) || 1)));
      const max = Math.max(min, Math.min(12, Math.floor(Number(t.maxSeats) || min)));
      return {
        ...t,
        label: t.label.trim() || t.id,
        minSeats: min,
        maxSeats: max,
      };
    });
    if (cleaned.length === 0) {
      setBanner({ tone: 'err', text: 'At least one table must remain configured.' });
      return;
    }
    setSavingSettings(true);
    setBanner(null);
    try {
      await updateStaffLocationSettings(effectiveSingleLocationId, {
        tables: cleaned,
        weeklyHours: draftHours,
        lastSeatingMinutesBeforeClose: draftCutoff,
      });
      const activeCnt = cleaned.filter((t) => t.active).length;
      const seatCnt = cleaned.filter((t) => t.active).reduce((s, t) => s + t.maxSeats, 0);
      setBanner({
        tone: 'ok',
        text: `Saved ${locationDisplayName(effectiveSingleLocationId)}: ${activeCnt} active tables · ${seatCnt} seats · last-seating cutoff ${draftCutoff} min before reservation close. Customer availability is updated.`,
      });
      await loadBoard();
    } catch (err) {
      setBanner({
        tone: 'err',
        text: err instanceof StaffApiError ? err.message : 'Could not save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddTable = (e: FormEvent) => {
    e.preventDefault();
    const label = newTableLabel.trim();
    if (!label) return;
    const min = Math.max(1, Math.min(12, Math.floor(Number(newTableMin) || 1)));
    const max = Math.max(min, Math.min(12, Math.floor(Number(newTableMax) || min)));
    const prefix = effectiveSingleLocationId === 'greenhouse' ? 'gh' : effectiveSingleLocationId;
    const id = `${prefix}-t${Date.now().toString(36).slice(-4)}`;
    setDraftTables((prev) => [
      ...prev,
      { id, label, minSeats: min, maxSeats: max, active: true },
    ]);
    setNewTableLabel('');
  };

  // --- Auth Gate Screen ---
  if (authLoading) {
    return (
      <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '24px', background: 'var(--aom-cream)', color: 'var(--aom-ink)' }}>
        <p style={{ fontSize: '16px' }}>Verifying staff session…</p>
      </main>
    );
  }

  if (!me) {
    return (
      <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '24px', background: 'var(--aom-cream)', color: 'var(--aom-ink)' }}>
        <section style={{ width: '100%', maxWidth: '520px', background: '#fff', borderRadius: '26px', padding: '32px', border: '1px solid rgba(48,43,40,0.12)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <p style={{ margin: 0, fontSize: '11.5px', letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--aom-matcha)', fontWeight: 600 }}>
            Art of Matcha · Staff Portal
          </p>
          <h1 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '38px', fontWeight: 500, lineHeight: 1 }}>
            {authError?.status === 403 ? 'Access Denied.' : 'Staff Sign-In Required.'}
          </h1>
          <p style={{ margin: 0, fontSize: '15px', lineHeight: 1.6 }}>
            {authError?.message ?? 'This dashboard is protected by Cloudflare Access. Sign in with your authorized Art of Matcha employee email to continue.'}
          </p>

          {authError?.devPreview && (
            <div style={{ padding: '16px', borderRadius: '16px', background: 'var(--aom-pink)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5 }}>
                <strong>Local Portfolio Simulation Preview Only:</strong> Choose a fictional café employee to preview least-privilege role permissions via an HttpOnly local cookie (hard-disabled in production):
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {DEMO_ROSTER.map((member) => (
                  <button
                    key={member.role}
                    type="button"
                    style={member.role === 'owner' ? PRIMARY_BTN : PILL_BTN}
                    onClick={async () => {
                      await devPreviewSignIn(member.role);
                      await loadIdentity();
                    }}
                  >
                    {member.name} ({member.label})
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button type="button" style={PILL_BTN} onClick={() => navigate(paths.home())}>
              Return to Website
            </button>
          </div>
        </section>
      </main>
    );
  }

  const { actor } = me;
  const isOwner = actor.role === 'owner';
  const reservations = (
    locationId === 'all' && tab === 'bookings'
      ? allLocationBoards.flatMap((b) => b.reservations)
      : (board?.reservations ?? [])
  )
    .slice()
    .sort((a, b) =>
      sortDir === 'desc'
        ? b.startsAt.localeCompare(a.startsAt)
        : a.startsAt.localeCompare(b.startsAt),
    );
  const exportFilterQuery = {
    locationId: tab === 'bookings' ? locationId : effectiveSingleLocationId,
    ...(dateMode === 'upcoming'
      ? { from: todayIso(), to: shiftDate(todayIso(), 30) }
      : dateMode === 'range'
        ? { from: rangeFrom || todayIso(), to: rangeTo || shiftDate(todayIso(), 14) }
        : { date: selectedDate }),
    status: statusFilter,
    sort: sortDir,
  };
  const handleExportReservationsXlsx = async () => {
    setExportingXlsx(true);
    setBanner(null);
    try {
      const exported = await fetchStaffReservationsExportData({
        ...exportFilterQuery,
        auditFormat: 'xlsx',
      });
      const stamp = todayIso();
      const locTag = exportFilterQuery.locationId;
      const sheet = buildReservationExportSheet(exported.reservations);
      downloadXlsxFile(`reservations-${locTag}-${stamp}.xlsx`, [sheet]);
      setBanner({
        tone: 'ok',
        text: `Exported ${exported.reservations.length} reservation${exported.reservations.length === 1 ? '' : 's'} to Excel (.xlsx) matching your active filters.`,
      });
    } catch (err) {
      setBanner({
        tone: 'err',
        text: err instanceof StaffApiError ? err.message : 'Could not export Excel workbook.',
      });
    } finally {
      setExportingXlsx(false);
    }
  };
  const confirmedCount = reservations.filter((r) => r.status === 'confirmed').length;
  const seatedCount = reservations.filter((r) => r.status === 'seated').length;
  const activeCovers = reservations
    .filter((r) => r.status === 'confirmed' || r.status === 'seated')
    .reduce((sum, r) => sum + r.partySize, 0);
  const displayedTables =
    locationId === 'all' && tab === 'bookings'
      ? allLocationBoards.flatMap((b) => b.tables)
      : (board?.tables ?? []);
  const activeTablesCount = displayedTables.filter((t) => t.active).length;
  const totalSeatsCount = displayedTables.filter((t) => t.active).reduce((s, t) => s + t.maxSeats, 0);
  const settingsDirty =
    board !== null &&
    (JSON.stringify(draftTables) !== JSON.stringify(board.tables) ||
      JSON.stringify(draftHours) !== JSON.stringify(board.weeklyHours) ||
      draftCutoff !== (board.lastSeatingMinutesBeforeClose ?? 60));

  return (
    <main style={{ minHeight: '100vh', background: 'var(--aom-cream)', color: 'var(--aom-ink)', padding: 'clamp(20px, 3vw, 36px) clamp(16px, 4vw, 48px) 64px' }}>
      <div style={{ maxWidth: '1240px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {/* Top Bar */}
        <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '14px', paddingBottom: '16px', borderBottom: '1px solid rgba(48,43,40,0.12)' }}>
          <div>
            <p style={{ margin: '0 0 4px', fontSize: '11px', letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--aom-matcha)', fontWeight: 600 }}>
              Art of Matcha · Café Operations Portal
            </p>
            <h1 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: 'clamp(30px, 4vw, 44px)', fontWeight: 500, lineHeight: 1 }}>
              Orders, Tables &amp; Store Manager
            </h1>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
            <span
              style={{
                padding: '6px 12px',
                borderRadius: '999px',
                background: isOwner ? 'var(--aom-matcha)' : 'var(--aom-sage)',
                color: isOwner ? 'var(--aom-cream)' : 'var(--aom-ink)',
                fontSize: '12px',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.1em',
              }}
            >
              {ROLE_LABELS[actor.role] ?? actor.role}
            </span>
            <span style={{ fontSize: '13.5px', opacity: 0.85 }}>
              {actor.name ? `${actor.name} · ${actor.email}` : actor.email}
            </span>
            {me.devPreviewAvailable && actor.authMethod === 'dev_preview_cookie' && (
              <>
                <select
                  aria-label="Switch simulated staff member"
                  value={actor.role}
                  onChange={async (e) => {
                    await devPreviewSignIn(e.target.value as typeof actor.role);
                    setTab('bookings');
                    await loadIdentity();
                  }}
                  style={{ height: '38px', padding: '0 12px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff', fontSize: '13px' }}
                >
                  {DEMO_ROSTER.map((m) => (
                    <option key={m.role} value={m.role}>
                      {m.name} ({m.label})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  style={PILL_BTN}
                  onClick={async () => {
                    await devPreviewSignOut();
                    await loadIdentity();
                  }}
                >
                  Sign Out
                </button>
              </>
            )}
            <button type="button" style={PILL_BTN} onClick={() => navigate(paths.home())}>
              Public Site
            </button>
          </div>
        </header>

        {/* Workspace Switcher (RBAC-gated across Orders, Reservations, Catalog, Sales, Emails) */}
        <nav aria-label="Café operations workspaces" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {actor.permissions.viewOrders && (
            <button type="button" style={workspace === 'orders' ? PRIMARY_BTN : PILL_BTN} onClick={() => setWorkspace('orders')}>
              Pickup Orders Queue
            </button>
          )}
          {actor.permissions.viewReservations && (
            <button type="button" style={workspace === 'reservations' ? PRIMARY_BTN : PILL_BTN} onClick={() => setWorkspace('reservations')}>
              Table Reservations
            </button>
          )}
          {actor.permissions.manageCatalog && (
            <button type="button" style={workspace === 'catalog' ? PRIMARY_BTN : PILL_BTN} onClick={() => setWorkspace('catalog')}>
              Menu &amp; Sold-Out
            </button>
          )}
          {actor.permissions.viewSales && (
            <button type="button" style={workspace === 'sales' ? PRIMARY_BTN : PILL_BTN} onClick={() => setWorkspace('sales')}>
              Reports &amp; Sales
            </button>
          )}
          {actor.permissions.viewEmails && (
            <button type="button" style={workspace === 'emails' ? PRIMARY_BTN : PILL_BTN} onClick={() => setWorkspace('emails')}>
              Email Previews
            </button>
          )}
        </nav>

        {workspace === 'orders' && actor.permissions.viewOrders && (
          <StaffOrdersPanel
            canUpdateStatus={actor.permissions.updateOrderStatus}
            canIssueRefund={actor.permissions.issueRefund}
            canExport={actor.permissions.exportData}
          />
        )}

        {workspace === 'catalog' && actor.permissions.manageCatalog && (
          <StaffCatalogPanel canExport={actor.permissions.exportData} />
        )}

        {workspace === 'sales' && actor.permissions.viewSales && (
          <StaffSalesPanel canExport={actor.permissions.exportData} />
        )}

        {workspace === 'emails' && actor.permissions.viewEmails && <StaffEmailsPanel />}

        {workspace === 'reservations' && (
          <>
        {/* Controls Bar: left area holds contextual view controls; right area keeps persistent subsection nav fixed on the right */}
        <section style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 320px', minWidth: 0 }}>
            {/* Row 1: Location selector + date mode switches (plus inline actions when no second row is active) */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
              <select
                aria-label="Select café location"
                value={tab === 'bookings' ? locationId : effectiveSingleLocationId}
                onChange={(e) => setLocationId(e.target.value)}
                style={{ height: '40px', padding: '0 14px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff', fontSize: '14px' }}
              >
                {tab === 'bookings' && <option value="all">All Locations</option>}
                {knownLocations.map((l) => (
                  <option key={l.locationId} value={l.locationId}>
                    {l.displayName}
                  </option>
                ))}
              </select>

              {tab === 'bookings' && (
                <>
                  <button
                    type="button"
                    style={dateMode === 'upcoming' ? PRIMARY_BTN : PILL_BTN}
                    onClick={() => setDateMode('upcoming')}
                  >
                    Upcoming (30 Days)
                  </button>
                  <button
                    type="button"
                    style={dateMode === 'single' ? PRIMARY_BTN : PILL_BTN}
                    onClick={() => setDateMode('single')}
                  >
                    Single Date
                  </button>
                  <button
                    type="button"
                    style={dateMode === 'range' ? PRIMARY_BTN : PILL_BTN}
                    onClick={() => setDateMode('range')}
                  >
                    Date Range
                  </button>
                </>
              )}

              {tab === 'capacity' && (
                <>
                  <div style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                    <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(shiftDate(selectedDate, -1)); }}>
                      ← Prev
                    </button>
                    <input
                      type="date"
                      aria-label="Reservation date"
                      value={selectedDate}
                      onChange={(e) => { setDateMode('single'); setSelectedDate(e.target.value); }}
                      style={{ height: '40px', padding: '0 12px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff', fontSize: '14px' }}
                    />
                    <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(shiftDate(selectedDate, 1)); }}>
                      Next →
                    </button>
                  </div>
                  <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(todayIso()); }}>
                    Today
                  </button>
                  <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(shiftDate(todayIso(), 1)); }}>
                    Tomorrow
                  </button>
                </>
              )}

              {tab === 'bookings' && dateMode === 'upcoming' && (
                <>
                  <button
                    type="button"
                    style={PILL_BTN}
                    onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  >
                    Sort: {sortDir === 'asc' ? 'Soonest First ↑' : 'Latest First ↓'}
                  </button>
                  <button type="button" style={PILL_BTN} onClick={() => void loadBoard()} disabled={loadingBoard}>
                    {loadingBoard ? 'Refreshing…' : 'Refresh'}
                  </button>
                </>
              )}

              {tab !== 'bookings' && (
                <button type="button" style={PILL_BTN} onClick={() => void loadBoard()} disabled={loadingBoard}>
                  {loadingBoard ? 'Refreshing…' : 'Refresh'}
                </button>
              )}
            </div>

            {/* Row 2 (Date Range mode): From + To date inputs, Sort, Refresh */}
            {tab === 'bookings' && dateMode === 'range' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '13px', whiteSpace: 'nowrap' }}>
                  From
                  <input
                    type="date"
                    aria-label="Reservation range start date"
                    value={rangeFrom}
                    onChange={(e) => setRangeFrom(e.target.value)}
                    style={{ height: '38px', padding: '0 10px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff', fontSize: '13.5px' }}
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '13px', whiteSpace: 'nowrap' }}>
                  To
                  <input
                    type="date"
                    aria-label="Reservation range end date"
                    value={rangeTo}
                    onChange={(e) => setRangeTo(e.target.value)}
                    style={{ height: '38px', padding: '0 10px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff', fontSize: '13.5px' }}
                  />
                </label>
                <button
                  type="button"
                  style={PILL_BTN}
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                >
                  Sort: {sortDir === 'asc' ? 'Soonest First ↑' : 'Latest First ↓'}
                </button>
                <button type="button" style={PILL_BTN} onClick={() => void loadBoard()} disabled={loadingBoard}>
                  {loadingBoard ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>
            )}

            {/* Row 2 (Single Date mode): ← Prev + Date selector + Next →, Today, Tomorrow, Sort, Refresh */}
            {tab === 'bookings' && dateMode === 'single' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                <div style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                  <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(shiftDate(selectedDate, -1)); }}>
                    ← Prev
                  </button>
                  <input
                    type="date"
                    aria-label="Reservation date"
                    value={selectedDate}
                    onChange={(e) => { setDateMode('single'); setSelectedDate(e.target.value); }}
                    style={{ height: '40px', padding: '0 12px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff', fontSize: '14px' }}
                  />
                  <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(shiftDate(selectedDate, 1)); }}>
                    Next →
                  </button>
                </div>
                <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(todayIso()); }}>
                  Today
                </button>
                <button type="button" style={PILL_BTN} onClick={() => { setDateMode('single'); setSelectedDate(shiftDate(todayIso(), 1)); }}>
                  Tomorrow
                </button>
                <button
                  type="button"
                  style={PILL_BTN}
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                >
                  Sort: {sortDir === 'asc' ? 'Soonest First ↑' : 'Latest First ↓'}
                </button>
                <button type="button" style={PILL_BTN} onClick={() => void loadBoard()} disabled={loadingBoard}>
                  {loadingBoard ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>
            )}
          </div>

          <nav
            aria-label="Dashboard sections"
            style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '6px', flex: '0 1 auto', maxWidth: '100%', marginLeft: 'auto' }}
          >
            {(
              [
                ['bookings', 'Bookings'],
                ['capacity', 'Tables & Hours'],
                ...(actor.permissions.manageBlockedDates ? [['blocked', 'Blocked Dates']] : []),
                ...(actor.permissions.viewAuditLog ? [['audit', 'Audit Log']] : []),
              ] as [StaffTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => handleSelectTab(key)}
                style={{
                  ...PILL_BTN,
                  background: tab === key ? 'var(--aom-matcha)' : '#fff',
                  color: tab === key ? 'var(--aom-cream)' : 'var(--aom-ink)',
                  borderColor: tab === key ? 'var(--aom-matcha)' : 'rgba(48,43,40,0.2)',
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        </section>

        {banner && (
          <p
            role={banner.tone === 'err' ? 'alert' : 'status'}
            style={{
              margin: 0,
              padding: '12px 16px',
              borderRadius: '14px',
              background: banner.tone === 'err' ? '#F5DDDE' : 'var(--aom-sage)',
              color: banner.tone === 'err' ? '#7D2832' : 'var(--aom-ink)',
              fontSize: '14px',
            }}
          >
            {banner.text}
          </p>
        )}

        {/* KPI Summary Strip */}
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
          {[
            ['Upcoming Confirmed', String(confirmedCount)],
            ['Currently Seated', String(seatedCount)],
            ['Active Covers', String(activeCovers)],
            ['Active Capacity', `${activeTablesCount} tables · ${totalSeatsCount} seats`],
          ].map(([label, val]) => (
            <div key={label} style={{ background: '#fff', borderRadius: '18px', padding: '16px 18px', border: '1px solid rgba(48,43,40,0.08)' }}>
              <div style={{ fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase', opacity: 0.7 }}>{label}</div>
              <div style={{ fontFamily: 'var(--aom-font-display)', fontSize: '28px', fontWeight: 500, marginTop: '4px' }}>{val}</div>
            </div>
          ))}
        </section>

        {/* TAB 1: BOOKINGS */}
        {tab === 'bookings' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {['all', 'confirmed', 'seated', 'completed', 'no_show', 'cancelled'].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    style={{
                      height: '32px',
                      padding: '0 12px',
                      borderRadius: '999px',
                      border: '1px solid rgba(48,43,40,0.18)',
                      background: statusFilter === st ? 'var(--aom-ink)' : 'transparent',
                      color: statusFilter === st ? 'var(--aom-cream)' : 'var(--aom-ink)',
                      cursor: 'pointer',
                      fontSize: '12px',
                      textTransform: 'capitalize',
                    }}
                  >
                    {st.replace('_', ' ')}
                  </button>
                ))}
              </div>
              <StaffExportButtons
                canExport={actor.permissions.exportData}
                csvLabel={`Export CSV (${locationId === 'all' ? 'All Locations' : locationDisplayName(locationId)})`}
                csvHref={buildStaffReservationsExportUrl({ ...exportFilterQuery, format: 'csv' })}
                onExportXlsx={() => void handleExportReservationsXlsx()}
                xlsxBusy={exportingXlsx}
                jsonHref={buildStaffReservationsExportUrl({ ...exportFilterQuery, format: 'json' })}
              />
            </div>

            {reservations.length === 0 ? (
              <div style={{ background: '#fff', borderRadius: '20px', padding: '32px', textAlign: 'center', border: '1px solid rgba(48,43,40,0.08)' }}>
                <p style={{ margin: 0, fontSize: '15.5px', opacity: 0.78 }}>
                  {dateMode === 'upcoming' ? (
                    <>
                      No upcoming reservations in the next 30 days
                      {locationId === 'all' ? ' across any café location' : ` at ${locationDisplayName(locationId)}`}
                      {statusFilter !== 'all' ? ` with status "${statusFilter.replace('_', ' ')}"` : ''}.
                    </>
                  ) : (
                    <>
                      No reservations for <strong>{selectedDate}</strong>
                      {locationId === 'all' ? '' : ` at ${locationDisplayName(locationId)}`}
                      {statusFilter !== 'all' ? ` with status "${statusFilter.replace('_', ' ')}"` : ''}.
                    </>
                  )}
                </p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {reservations.map((r) => {
                  const st = STATUS_STYLE[r.status];
                  const showPii = Boolean(revealedContacts[r.reference]);
                  const isBusy = busyRef === r.reference;
                  return (
                    <article
                      key={r.reference}
                      style={{
                        background: '#fff',
                        borderRadius: '20px',
                        padding: '18px 20px',
                        border: '1px solid rgba(48,43,40,0.1)',
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '14px',
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '240px', flex: '1 1 320px' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                          <span style={{ padding: '4px 10px', borderRadius: '999px', background: 'var(--aom-cream)', border: '1px solid rgba(48,43,40,0.12)', fontSize: '12px', fontWeight: 600 }}>
                            {locationDisplayName(r.locationId)}
                          </span>
                          <strong style={{ fontSize: '17px' }}>
                            {formatShortDate(r.date)} · {r.localTime}
                          </strong>
                          <span style={{ padding: '4px 10px', borderRadius: '999px', background: st.bg, color: st.color, fontSize: '12px', fontWeight: 600 }}>
                            {st.label}
                          </span>
                          <span style={{ fontSize: '14px', fontWeight: 500 }}>
                            {r.partySize} {r.partySize === 1 ? 'guest' : 'guests'} · {r.tableLabel}
                          </span>
                          <span style={{ fontFamily: 'var(--aom-font-mono)', fontSize: '11.5px', opacity: 0.65 }}>
                            {r.reference}
                          </span>
                        </div>
                        <div style={{ fontSize: '14.5px' }}>
                          <strong>{r.guestName}</strong>{' '}
                          <span style={{ opacity: 0.78 }}>
                            · {showPii ? r.guestPhone : maskGuestPhone(r.guestPhone)} ·{' '}
                            {showPii ? r.guestEmail : maskGuestEmail(r.guestEmail)}
                          </span>{' '}
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedContacts((prev) => ({ ...prev, [r.reference]: !prev[r.reference] }))
                            }
                            style={{ border: 0, background: 'transparent', color: 'var(--aom-matcha)', cursor: 'pointer', fontSize: '12.5px', textDecoration: 'underline', padding: 0 }}
                          >
                            {showPii ? 'Hide contact' : 'Show contact'}
                          </button>
                        </div>
                        {r.specialRequests && (
                          <div style={{ fontSize: '13.5px', padding: '6px 10px', borderRadius: '10px', background: 'rgba(245,221,222,0.45)' }}>
                            Note: {r.specialRequests}
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        {actor.permissions.updateReservationStatus ? (
                          <>
                            {r.status === 'confirmed' && (
                              <>
                                <button type="button" disabled={isBusy} style={PRIMARY_BTN} onClick={() => void handleStatusChange(r, 'seated')}>
                                  Seat Guest
                                </button>
                                <button type="button" disabled={isBusy} style={PILL_BTN} onClick={() => void handleStatusChange(r, 'no_show')}>
                                  No-Show
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  style={{ ...PILL_BTN, borderColor: '#A3434F', color: '#A3434F' }}
                                  onClick={() => void handleStatusChange(r, 'cancelled')}
                                >
                                  Cancel
                                </button>
                              </>
                            )}
                            {r.status === 'seated' && (
                              <button type="button" disabled={isBusy} style={PRIMARY_BTN} onClick={() => void handleStatusChange(r, 'completed')}>
                                Mark Completed
                              </button>
                            )}
                            {(r.status === 'no_show' || r.status === 'cancelled') && (
                              <button type="button" disabled={isBusy} style={PILL_BTN} onClick={() => void handleStatusChange(r, 'confirmed')}>
                                Restore Confirmed
                              </button>
                            )}
                          </>
                        ) : (
                          <span style={{ fontSize: '12.5px', opacity: 0.7 }}>Read-only schedule ({ROLE_LABELS[actor.role] ?? actor.role})</span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 2: TABLES, CAPACITY & HOURS (shared presentation component) */}
        {tab === 'capacity' && (
          <TablesAndHoursEditor
            locationName={locationDisplayName(effectiveSingleLocationId)}
            canEdit={isOwner}
            readOnlyNotice={`Read-only view for ${ROLE_LABELS[actor.role] ?? actor.role} role. Owner permissions are required to modify table capacity, weekly reservation hours, or last-seating cutoff.`}
            draftTables={draftTables}
            onChangeTables={setDraftTables}
            draftHours={draftHours}
            onChangeHours={setDraftHours}
            businessHours={board?.businessHours}
            draftCutoff={draftCutoff}
            onChangeCutoff={setDraftCutoff}
            settingsDirty={settingsDirty}
            saving={savingSettings}
            onSave={() => void handleSaveSettings()}
            newTableLabel={newTableLabel}
            onChangeNewTableLabel={setNewTableLabel}
            newTableMin={newTableMin}
            onChangeNewTableMin={setNewTableMin}
            newTableMax={newTableMax}
            onChangeNewTableMax={setNewTableMax}
            onAddTable={handleAddTable}
            availability={availability}
            availabilityPartySize={availabilityPartySize}
            onChangeAvailabilityPartySize={setAvailabilityPartySize}
          />
        )}

        {/* TAB 3: BLOCKED DATES (OWNER ONLY) */}
        {tab === 'blocked' && actor.permissions.manageBlockedDates && (
          <section style={{ background: '#fff', borderRadius: '20px', padding: '24px', border: '1px solid rgba(48,43,40,0.08)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '28px', fontWeight: 500 }}>
              Block Unavailable Dates
            </h2>
            <form onSubmit={handleBlockDate} style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
              <input
                type="date"
                required
                value={blockDateInput}
                onChange={(e) => setBlockDateInput(e.target.value)}
                style={{ height: '40px', padding: '0 12px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.22)' }}
              />
              <input
                type="text"
                placeholder="Reason shown to guests (e.g. Private event, Holiday)"
                value={blockReasonInput}
                onChange={(e) => setBlockReasonInput(e.target.value)}
                maxLength={160}
                style={{ flex: '1 1 240px', height: '40px', padding: '0 12px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.22)' }}
              />
              <button type="submit" style={PRIMARY_BTN}>Block Date</button>
            </form>

            {(board?.blockedDates ?? []).length === 0 ? (
              <p style={{ margin: 0, fontSize: '14px', opacity: 0.75 }}>No custom blocked dates configured.</p>
            ) : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(board?.blockedDates ?? []).map((b) => (
                  <li key={b.date} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px', padding: '12px 14px', borderRadius: '12px', background: 'var(--aom-cream)' }}>
                    <div>
                      <strong>{b.date}</strong>
                      {b.reason ? ` — ${b.reason}` : ''}
                    </div>
                    <button type="button" style={PILL_BTN} onClick={() => void handleUnblockDate(b.date)}>
                      Unblock
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* TAB 4: AUDIT LOG (OWNER ONLY) */}
        {tab === 'audit' && actor.permissions.viewAuditLog && (
          <section style={{ background: '#fff', borderRadius: '20px', padding: '24px', border: '1px solid rgba(48,43,40,0.08)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '28px', fontWeight: 500 }}>
              Staff Audit Log
            </h2>
            {auditEntries.length === 0 ? (
              <p style={{ margin: 0, fontSize: '14px', opacity: 0.75 }}>No staff actions recorded yet for this location.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {auditEntries.map((entry) => (
                  <div key={entry.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', padding: '10px 14px', borderRadius: '12px', background: 'var(--aom-cream)', fontSize: '13.5px' }}>
                    <div>
                      <strong>{entry.actorEmail}</strong>{' '}
                      <span style={{ opacity: 0.7 }}>({entry.actorRole})</span> ·{' '}
                      <span>{entry.summary}</span>
                      {entry.targetReference ? (
                        <span style={{ fontFamily: 'var(--aom-font-mono)', fontSize: '11.5px', marginLeft: '8px', opacity: 0.7 }}>
                          {entry.targetReference}
                        </span>
                      ) : null}
                    </div>
                    <span style={{ fontFamily: 'var(--aom-font-mono)', fontSize: '11.5px', opacity: 0.65 }}>
                      {entry.occurredAt.replace('T', ' ').slice(0, 19)} UTC
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
          </>
        )}
      </div>
    </main>
  );
}

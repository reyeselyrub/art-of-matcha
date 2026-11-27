import { useCallback, useEffect, useState } from 'react';
import { formatPrice } from '../../domain/money';
import { downloadCsvFile, downloadXlsxFile } from '../../lib/spreadsheetExport';
import {
  buildMenuExportSheet,
  buildOrderExportSheet,
  buildSalesCsvRows,
  buildSalesExportSheets,
} from '../../lib/staffReportExports';
import {
  fetchStaffCatalog,
  fetchStaffEmailPreviews,
  fetchStaffOrders,
  fetchStaffSalesReport,
  refundStaffOrderApi,
  updateStaffCatalogItemApi,
  updateStaffOrderStatus,
  type SandboxEmailPreview,
  type StaffCatalogItemSummary,
  type StaffOrdersListResponse,
  type StaffOrderTargetStatus,
  type StaffSalesReportResponse,
} from '../../services/staffOpsService';
import { StaffApiError } from '../../services/staffReservationService';
import { StaffExportButtons } from './shared/StaffExportButtons';
import { isoDateInTz, ORDER_STATUS_META } from './shared/staffFormat';

const PILL = {
  height: '36px',
  padding: '0 14px',
  borderRadius: '999px',
  border: '1px solid rgba(48,43,40,0.2)',
  background: '#fff',
  color: 'var(--aom-ink)',
  cursor: 'pointer',
  fontSize: '13px',
  fontWeight: 500,
} as const;

const PRIMARY = {
  height: '38px',
  padding: '0 16px',
  borderRadius: '999px',
  border: 0,
  background: 'var(--aom-matcha)',
  color: 'var(--aom-cream)',
  cursor: 'pointer',
  fontSize: '13px',
  fontWeight: 500,
} as const;

/* ------------------------------------------------------------------ */
/* 1. LIVE SQUARE ORDERS QUEUE PANEL                                  */
/* ------------------------------------------------------------------ */

export function StaffOrdersPanel({
  canUpdateStatus,
  canIssueRefund,
  canExport = false,
}: {
  canUpdateStatus: boolean;
  canIssueRefund: boolean;
  canExport?: boolean;
}) {
  const [data, setData] = useState<StaffOrdersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [orderFeedback, setOrderFeedback] = useState<
    Record<string, { tone: 'ok' | 'err'; text: string }>
  >({});
  const [refundModal, setRefundModal] = useState<{
    orderNo: string;
    customerName: string;
    paymentId: string;
    amountCents: number;
    reason: string;
  } | null>(null);
  const [refundSubmitting, setRefundSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchStaffOrders(30);
      setData(res);
    } catch (e) {
      setBanner({
        tone: 'err',
        text: e instanceof StaffApiError ? e.message : 'Failed to load orders from Square.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleTransition = async (orderNo: string, target: StaffOrderTargetStatus, version: number) => {
    setBusyId(orderNo);
    setBanner(null);
    try {
      const res = await updateStaffOrderStatus(orderNo, target, version);
      const msg = `Order ${res.orderNo} updated to "${ORDER_STATUS_META[res.status].label}" in Square.${
        target === 'ready_for_pickup' ? ' Ready-for-pickup notification triggered (inspect in Email Previews).' : ''
      }`;
      setBanner({ tone: 'ok', text: msg });
      setOrderFeedback((prev) => ({ ...prev, [orderNo]: { tone: 'ok', text: msg } }));
      await load();
    } catch (e) {
      const msg = e instanceof StaffApiError ? e.message : 'Could not update order status.';
      setBanner({ tone: 'err', text: msg });
      setOrderFeedback((prev) => ({ ...prev, [orderNo]: { tone: 'err', text: msg } }));
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const openRefundDialog = (o: StaffOrdersListResponse['orders'][number]) => {
    const remaining = Math.max(0, o.totalCents - o.refundedCents);
    setRefundModal({
      orderNo: o.orderNo,
      customerName: o.customerName,
      paymentId: o.paymentIds[0] ?? '',
      amountCents: remaining > 0 ? remaining : o.totalCents,
      reason: 'Customer requested refund',
    });
  };

  const confirmRefund = async () => {
    if (!refundModal || refundSubmitting) return;
    const targetOrderNo = refundModal.orderNo;
    setRefundSubmitting(true);
    setBusyId(targetOrderNo);
    setBanner(null);
    try {
      const res = await refundStaffOrderApi(
        targetOrderNo,
        refundModal.reason.trim() || 'Owner refund via Art of Matcha Staff Portal',
      );
      const refundStatus = (res.refund.status ?? 'PENDING').toUpperCase();
      const statusExplanation =
        refundStatus === 'PENDING'
          ? 'PENDING (submitted to Square; not a settled bank transfer yet)'
          : refundStatus;
      const msg = `Square refund ${res.refund.id} for ${formatPrice(
        res.refund.amount_money.amount,
      )} created on order ${res.orderNo}. Status: ${statusExplanation}.`;
      setBanner({ tone: 'ok', text: msg });
      setOrderFeedback((prev) => ({ ...prev, [targetOrderNo]: { tone: 'ok', text: msg } }));
      setRefundModal(null);
      await load();
    } catch (e) {
      const msg = e instanceof StaffApiError ? e.message : 'Could not issue Square refund.';
      setBanner({ tone: 'err', text: msg });
      setOrderFeedback((prev) => ({ ...prev, [targetOrderNo]: { tone: 'err', text: msg } }));
      setRefundModal(null);
      await load();
    } finally {
      setRefundSubmitting(false);
      setBusyId(null);
    }
  };

  const orders = data?.orders ?? [];
  const filtered = orders
    .filter((o) => {
      if (filter !== 'all' && o.status !== filter) return false;
      const dStr = isoDateInTz(o.createdAt, o.timezone || 'America/Chicago');
      if (dateFrom && dStr < dateFrom) return false;
      if (dateTo && dStr > dateTo) return false;
      return true;
    })
    .slice()
    .sort((a, b) =>
      sortDir === 'desc'
        ? b.createdAt.localeCompare(a.createdAt)
        : a.createdAt.localeCompare(b.createdAt),
    );

  const exportStamp = new Date().toISOString().slice(0, 10);
  const handleExportOrdersCsv = () => {
    const sheet = buildOrderExportSheet(filtered);
    downloadCsvFile(`orders-${exportStamp}.csv`, sheet.headers, sheet.rows);
    setBanner({ tone: 'ok', text: `Exported ${filtered.length} order${filtered.length === 1 ? '' : 's'} to CSV.` });
  };
  const handleExportOrdersXlsx = () => {
    const sheet = buildOrderExportSheet(filtered);
    downloadXlsxFile(`orders-${exportStamp}.xlsx`, [sheet]);
    setBanner({ tone: 'ok', text: `Exported ${filtered.length} order${filtered.length === 1 ? '' : 's'} to Excel (.xlsx).` });
  };

  return (
    <section style={{ background: '#fff', borderRadius: '22px', padding: '22px', border: '1px solid rgba(48,43,40,0.1)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
            Live Square Pickup Orders
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.72 }}>
            Synced directly with {data ? (data.environment === 'sandbox' ? 'Square Sandbox' : 'Square Production') : 'Square'} ({data?.locationId ?? 'loading…'}). Timestamps come directly from Square in the café&apos;s local timezone. Unpaid orders are blocked from preparation.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <StaffExportButtons
            canExport={canExport}
            disabled={loading}
            onExportCsv={handleExportOrdersCsv}
            onExportXlsx={handleExportOrdersXlsx}
          />
          <button type="button" style={PILL} onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh from Square'}
          </button>
        </div>
      </div>

      {banner && (
        <div role="status" style={{ padding: '12px 16px', borderRadius: '14px', background: banner.tone === 'ok' ? '#DDE5C9' : 'rgba(163,67,79,0.14)', color: banner.tone === 'ok' ? '#27402B' : '#8E2936', fontSize: '13.5px' }}>
          {banner.text}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {(['all', 'paid', 'preparing', 'ready_for_pickup', 'completed', 'awaiting_payment', 'canceled'] as const).map((k) => {
            const count = k === 'all' ? orders.length : (data?.counts[k] ?? 0);
            return (
              <button key={k} type="button" style={filter === k ? PRIMARY : PILL} onClick={() => setFilter(k)}>
                {k === 'all' ? 'All Orders' : ORDER_STATUS_META[k].label} ({count})
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', fontSize: '12.5px' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            From
            <input
              type="date"
              aria-label="Filter orders from date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              style={{ height: '34px', padding: '0 8px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.2)', background: '#fff' }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            To
            <input
              type="date"
              aria-label="Filter orders to date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              style={{ height: '34px', padding: '0 8px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.2)', background: '#fff' }}
            />
          </label>
          {(dateFrom || dateTo) && (
            <button type="button" style={PILL} onClick={() => { setDateFrom(''); setDateTo(''); }}>
              Clear Dates
            </button>
          )}
          <button
            type="button"
            style={PILL}
            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
          >
            Sort: {sortDir === 'desc' ? 'Newest First ↓' : 'Oldest First ↑'}
          </button>
        </div>
      </div>

      {loading && !data ? (
        <p style={{ opacity: 0.7 }}>Loading real orders from Square…</p>
      ) : filtered.length === 0 ? (
        <p style={{ opacity: 0.7 }}>No orders match this status filter yet.</p>
      ) : (
        <div style={{ display: 'grid', gap: '12px' }}>
          {filtered.map((o) => {
            const st = ORDER_STATUS_META[o.status];
            const busy = busyId === o.orderNo;
            const localMsg = orderFeedback[o.orderNo];
            const isPendingRefund = o.latestRefundStatus === 'PENDING';
            const refundBadgeLabel =
              o.refundStatus === 'none'
                ? null
                : isPendingRefund
                  ? `Square Refund Pending (${formatPrice(o.refundedCents)})`
                  : o.refundStatus === 'full'
                    ? `Square Refund Completed (${formatPrice(o.refundedCents)})`
                    : `Partial Refund (${formatPrice(o.refundedCents)})`;

            return (
              <article key={o.squareOrderId} style={{ border: '1px solid rgba(48,43,40,0.12)', borderRadius: '18px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                      <strong style={{ fontSize: '16px' }}>{o.orderNo}</strong>
                      <span style={{ padding: '3px 10px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: st.bg, color: st.color }}>
                        {st.label}
                      </span>
                      <span style={{ padding: '3px 10px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: o.paymentVerified ? 'rgba(58,90,64,0.12)' : 'rgba(163,67,79,0.14)', color: o.paymentVerified ? '#27402B' : '#8E2936' }}>
                        {o.paymentVerified ? 'Payment Verified' : 'Unpaid'}
                      </span>
                      {refundBadgeLabel && (
                        <span style={{ padding: '3px 10px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: isPendingRefund ? '#FCE3CC' : '#DDE5C9', color: isPendingRefund ? '#7A3E0A' : '#27402B' }}>
                          {refundBadgeLabel}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
                        gap: '6px 14px',
                        marginTop: '8px',
                        padding: '8px 12px',
                        borderRadius: '12px',
                        background: 'rgba(48,43,40,0.035)',
                        fontSize: '13px',
                      }}
                    >
                      <div>
                        <span style={{ opacity: 0.65, fontSize: '11.5px', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'block' }}>
                          Placed ({o.timezone || 'America/Chicago'})
                        </span>
                        <strong>{o.placedDate}</strong> · {o.placedTime}
                      </div>
                      <div>
                        <span style={{ opacity: 0.65, fontSize: '11.5px', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'block' }}>
                          Pickup Scheduled
                        </span>
                        <strong>{o.pickupDateTime || o.pickupDisplayTime}</strong>
                      </div>
                      <div>
                        <span style={{ opacity: 0.65, fontSize: '11.5px', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'block' }}>
                          Customer &amp; Café
                        </span>
                        <strong>{o.customerName}</strong> · {o.pickupLocation}
                      </div>
                    </div>
                    <p style={{ margin: '5px 0 0', fontSize: '12px', opacity: 0.65 }}>
                      Square Order: <code>{o.squareOrderId}</code> (v{o.version})
                      {o.paymentIds.length > 0 ? <> · Payment: <code>{o.paymentIds[0]}</code></> : null}
                    </p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '18px', fontWeight: 600 }}>{formatPrice(o.totalCents)}</div>
                    <div style={{ fontSize: '12px', opacity: 0.7 }}>
                      Sub {formatPrice(o.subtotalCents)} · Tax {formatPrice(o.taxCents)}
                      {o.discountCents > 0 ? ` · Disc -${formatPrice(o.discountCents)}` : ''}
                    </div>
                  </div>
                </div>

                <ul style={{ margin: 0, padding: '10px 14px', listStyle: 'none', borderRadius: '12px', background: 'var(--aom-cream)', display: 'grid', gap: '6px' }}>
                  {o.lines.map((li, idx) => (
                    <li key={idx} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13.5px' }}>
                      <span>
                        <strong>{li.quantity} × {li.name}</strong>
                        {li.modifiers.length > 0 && <span style={{ opacity: 0.75 }}> — {li.modifiers.join(' · ')}</span>}
                      </span>
                      <span>{formatPrice(li.totalCents)}</span>
                    </li>
                  ))}
                </ul>

                {o.baristaNotes && (
                  <p style={{ margin: 0, fontSize: '13px', padding: '8px 12px', borderRadius: '10px', background: 'var(--aom-pink)' }}>
                    <strong>Barista Note:</strong> {o.baristaNotes}
                  </p>
                )}

                {o.refunds && o.refunds.length > 0 && (
                  <div style={{ padding: '10px 12px', borderRadius: '12px', background: isPendingRefund ? '#FFF4E5' : '#EEF2E2', fontSize: '12.5px', display: 'grid', gap: '4px' }}>
                    {o.refunds.map((rf) => (
                      <div key={rf.id}>
                        <strong>
                          {rf.status === 'PENDING'
                            ? 'Square Refund Pending (not yet bank-settled)'
                            : `Square Refund ${rf.status}`}
                          :
                        </strong>{' '}
                        {formatPrice(rf.amountCents)} · Refund ID <code>{rf.id}</code>
                      </div>
                    ))}
                  </div>
                )}

                {localMsg && (
                  <div
                    role="status"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      background: localMsg.tone === 'ok' ? '#DDE5C9' : 'rgba(163,67,79,0.14)',
                      color: localMsg.tone === 'ok' ? '#27402B' : '#8E2936',
                      fontSize: '13px',
                    }}
                  >
                    {localMsg.text}
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', paddingTop: '4px' }}>
                  {canUpdateStatus && o.paymentVerified && o.status === 'paid' && (
                    <button type="button" style={PRIMARY} disabled={busy} onClick={() => void handleTransition(o.orderNo, 'preparing', o.version)}>
                      {busy ? 'Updating…' : 'Start Preparing'}
                    </button>
                  )}
                  {canUpdateStatus && o.paymentVerified && (o.status === 'paid' || o.status === 'preparing') && (
                    <button type="button" style={PRIMARY} disabled={busy} onClick={() => void handleTransition(o.orderNo, 'ready_for_pickup', o.version)}>
                      {busy ? 'Updating…' : 'Mark Ready for Pickup'}
                    </button>
                  )}
                  {canUpdateStatus && o.paymentVerified && (o.status === 'preparing' || o.status === 'ready_for_pickup') && (
                    <button type="button" style={PILL} disabled={busy} onClick={() => void handleTransition(o.orderNo, 'completed', o.version)}>
                      {busy ? 'Updating…' : 'Complete Order'}
                    </button>
                  )}
                  {canUpdateStatus && o.status !== 'completed' && o.status !== 'canceled' && (
                    <button type="button" style={PILL} disabled={busy} onClick={() => void handleTransition(o.orderNo, 'canceled', o.version)}>
                      Cancel Order
                    </button>
                  )}
                  {canIssueRefund && o.paymentVerified && o.paymentIds.length > 0 && o.refundStatus !== 'full' && (
                    <button
                      type="button"
                      style={{ ...PILL, borderColor: '#A3434F', color: '#8E2936' }}
                      disabled={busy}
                      onClick={() => openRefundDialog(o)}
                    >
                      {busy ? 'Refunding…' : 'Issue Square Refund'}
                    </button>
                  )}
                  {!o.paymentVerified && o.status !== 'canceled' && (
                    <span style={{ fontSize: '12.5px', color: '#8E2936' }}>
                      Blocked from kitchen queue until Square payment is verified.
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {refundModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="refund-dialog-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !refundSubmitting) setRefundModal(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 90,
            background: 'rgba(48,43,40,0.52)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            padding: '16px',
          }}
        >
          <div style={{ width: '100%', maxWidth: '460px', background: '#fff', borderRadius: '22px', padding: '24px', border: '1px solid rgba(48,43,40,0.14)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h3 id="refund-dialog-title" style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '28px', fontWeight: 500 }}>
              Confirm Square Refund
            </h3>
            <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.55 }}>
              Issue a full refund of <strong>{formatPrice(refundModal.amountCents)}</strong> for order{' '}
              <strong>{refundModal.orderNo}</strong> ({refundModal.customerName}) on Square Payment{' '}
              <code>{refundModal.paymentId}</code>?
            </p>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Refund reason
              <input
                type="text"
                value={refundModal.reason}
                onChange={(e) => setRefundModal((prev) => (prev ? { ...prev, reason: e.target.value } : null))}
                maxLength={160}
                style={{ height: '38px', padding: '0 10px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.22)', fontSize: '14px' }}
              />
            </label>
            <p style={{ margin: 0, fontSize: '12.5px', padding: '10px 12px', borderRadius: '10px', background: '#FFF4E5', color: '#7A3E0A', lineHeight: 1.45 }}>
              Square initially records refunds as <strong>PENDING</strong> until processed. In Square Sandbox, this creates a genuine Sandbox refund record without moving real bank funds. Duplicate refunds are automatically blocked.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                style={PILL}
                disabled={refundSubmitting}
                onClick={() => setRefundModal(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={refundSubmitting}
                onClick={() => void confirmRefund()}
                style={{
                  ...PRIMARY,
                  background: '#8E2936',
                  color: '#FFF9F1',
                }}
              >
                {refundSubmitting
                  ? 'Issuing Refund…'
                  : `Confirm Refund · ${formatPrice(refundModal.amountCents)}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 2. LIVE SQUARE CATALOG & SOLD-OUT PANEL                            */
/* ------------------------------------------------------------------ */

export function StaffCatalogPanel({ canExport = false }: { canExport?: boolean }) {
  const [items, setItems] = useState<StaffCatalogItemSummary[]>([]);
  const [draftPrices, setDraftPrices] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyPid, setBusyPid] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchStaffCatalog();
      setItems(res.items);
      const nextDraft: Record<string, string> = {};
      for (const it of res.items) nextDraft[it.pid] = (it.priceCents / 100).toFixed(2);
      setDraftPrices(nextDraft);
    } catch (e) {
      setBanner({ tone: 'err', text: e instanceof StaffApiError ? e.message : 'Failed to load Square Catalog.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSavePrice = async (item: StaffCatalogItemSummary) => {
    const parsed = Math.round(Number(draftPrices[item.pid]) * 100);
    if (!Number.isFinite(parsed) || parsed < 50 || parsed > 25_000) {
      setBanner({ tone: 'err', text: 'Enter a valid dollar price between $0.50 and $250.00.' });
      return;
    }
    setBusyPid(item.pid);
    setBanner(null);
    try {
      const res = await updateStaffCatalogItemApi(item.pid, { priceCents: parsed });
      setBanner({
        tone: 'ok',
        text: `Updated "${res.item.name}" to ${formatPrice(res.item.priceCents)} in Square Catalog and refreshed website menu cache.`,
      });
      await load();
    } catch (e) {
      setBanner({ tone: 'err', text: e instanceof StaffApiError ? e.message : 'Price update failed.' });
    } finally {
      setBusyPid(null);
    }
  };

  const handleToggleAvailability = async (item: StaffCatalogItemSummary) => {
    const nextAvail = !item.available;
    setBusyPid(item.pid);
    setBanner(null);
    try {
      const res = await updateStaffCatalogItemApi(item.pid, { available: nextAvail });
      setBanner({
        tone: 'ok',
        text: `"${res.item.name}" is now ${res.item.available ? 'Available' : 'Sold Out'} in Square Catalog and on the customer menu.`,
      });
      await load();
    } catch (e) {
      setBanner({ tone: 'err', text: e instanceof StaffApiError ? e.message : 'Availability update failed.' });
    } finally {
      setBusyPid(null);
    }
  };

  return (
    <section style={{ background: '#fff', borderRadius: '22px', padding: '22px', border: '1px solid rgba(48,43,40,0.1)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
            Menu Pricing &amp; Sold-Out Control (Square Catalog)
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.72 }}>
            Updates write directly to Square Catalog with version checks and immediately refresh the customer website menu.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <StaffExportButtons
            canExport={canExport && items.length > 0}
            onExportCsv={() => {
              const stamp = new Date().toISOString().slice(0, 10);
              const sheet = buildMenuExportSheet(
                items.map((it) => ({
                  id: it.pid,
                  name: it.name,
                  available: it.available,
                  priceCents: it.priceCents,
                  note: `${it.squareVariationId} (v${it.variationVersion})${it.unavailableReason ? ` · ${it.unavailableReason}` : ''}`,
                })),
              );
              downloadCsvFile(`menu-catalog-${stamp}.csv`, sheet.headers, sheet.rows);
              setBanner({ tone: 'ok', text: `Exported ${items.length} menu items to CSV.` });
            }}
            onExportXlsx={() => {
              const stamp = new Date().toISOString().slice(0, 10);
              const sheet = buildMenuExportSheet(
                items.map((it) => ({
                  id: it.pid,
                  name: it.name,
                  available: it.available,
                  priceCents: it.priceCents,
                  note: `${it.squareVariationId} (v${it.variationVersion})${it.unavailableReason ? ` · ${it.unavailableReason}` : ''}`,
                })),
              );
              downloadXlsxFile(`menu-catalog-${stamp}.xlsx`, [sheet]);
              setBanner({ tone: 'ok', text: `Exported ${items.length} menu items to Excel (.xlsx).` });
            }}
          />
          <button type="button" style={PILL} onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : 'Reload from Square'}
          </button>
        </div>
      </div>

      {banner && (
        <div role="status" style={{ padding: '12px 16px', borderRadius: '14px', background: banner.tone === 'ok' ? '#DDE5C9' : 'rgba(163,67,79,0.14)', fontSize: '13.5px' }}>
          {banner.text}
        </div>
      )}

      <div style={{ display: 'grid', gap: '10px' }}>
        {items.map((it) => {
          const busy = busyPid === it.pid;
          return (
            <div key={it.pid} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '14px 16px', borderRadius: '14px', border: '1px solid rgba(48,43,40,0.1)', background: 'var(--aom-cream)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <strong>{it.name}</strong>
                  <span style={{ padding: '2px 10px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: it.available ? '#DDE5C9' : 'rgba(163,67,79,0.16)', color: it.available ? '#27402B' : '#8E2936' }}>
                    {it.available ? 'Available' : `Sold Out (${it.unavailableReason ?? 'unavailable'})`}
                  </span>
                </div>
                <div style={{ fontSize: '12px', opacity: 0.65, marginTop: '3px' }}>
                  <code>{it.pid}</code> · Square var <code>{it.squareVariationId}</code> (v{it.variationVersion})
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '13.5px' }}>
                  $
                  <input
                    type="number"
                    step="0.05"
                    min="0.50"
                    max="250"
                    value={draftPrices[it.pid] ?? ''}
                    onChange={(e) => setDraftPrices((prev) => ({ ...prev, [it.pid]: e.target.value }))}
                    style={{ width: '82px', height: '36px', padding: '0 8px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.22)', background: '#fff' }}
                  />
                </label>
                <button type="button" style={PRIMARY} disabled={busy} onClick={() => void handleSavePrice(it)}>
                  Save Price
                </button>
                <button type="button" style={PILL} disabled={busy} onClick={() => void handleToggleAvailability(it)}>
                  {it.available ? 'Mark Sold Out' : 'Restore Available'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 3. REAL SQUARE SALES & PAYMENTS REPORT PANEL                       */
/* ------------------------------------------------------------------ */

export function StaffSalesPanel({ canExport = false }: { canExport?: boolean }) {
  const [report, setReport] = useState<StaffSalesReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportNotice, setExportNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setReport(await fetchStaffSalesReport());
    } catch (e) {
      setError(e instanceof StaffApiError ? e.message : 'Failed to load Square sales report.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section style={{ background: '#fff', borderRadius: '22px', padding: '22px', border: '1px solid rgba(48,43,40,0.1)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
            Reports &amp; Sales (Square API)
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.72 }}>
            {report?.note ?? 'Live payment and refund totals fetched directly from Square.'}
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <StaffExportButtons
            canExport={canExport && Boolean(report)}
            onExportCsv={() => {
              if (!report) return;
              const stamp = new Date().toISOString().slice(0, 10);
              const csv = buildSalesCsvRows({
                environmentLabel: report.environment === 'sandbox' ? 'Square Sandbox' : 'Square Production',
                generatedAt: new Date().toISOString(),
                grossCollectedCents: report.totals.grossCollectedCents,
                refundsTotalCents: report.totals.refundsTotalCents,
                netCollectedCents: report.totals.netCollectedCents,
                taxCollectedCents: report.totals.taxCollectedCents,
                tipsCollectedCents: report.totals.tipsCollectedCents,
                discountsTotalCents: report.totals.discountsTotalCents,
                paidOrderCount: report.totals.paidOrderCount,
                unpaidOrderCount: report.totals.unpaidOrderCount,
                itemSales: report.itemSales,
                recentRefunds: report.recentRefunds,
                recentPayments: report.recentPayments,
              });
              downloadCsvFile(`sales-report-${stamp}.csv`, csv.headers, csv.rows);
              setExportNotice('Exported sales report to CSV.');
            }}
            onExportXlsx={() => {
              if (!report) return;
              const stamp = new Date().toISOString().slice(0, 10);
              const sheets = buildSalesExportSheets({
                environmentLabel: report.environment === 'sandbox' ? 'Square Sandbox' : 'Square Production',
                generatedAt: new Date().toISOString(),
                grossCollectedCents: report.totals.grossCollectedCents,
                refundsTotalCents: report.totals.refundsTotalCents,
                netCollectedCents: report.totals.netCollectedCents,
                taxCollectedCents: report.totals.taxCollectedCents,
                tipsCollectedCents: report.totals.tipsCollectedCents,
                discountsTotalCents: report.totals.discountsTotalCents,
                paidOrderCount: report.totals.paidOrderCount,
                unpaidOrderCount: report.totals.unpaidOrderCount,
                itemSales: report.itemSales,
                recentRefunds: report.recentRefunds,
                recentPayments: report.recentPayments,
              });
              downloadXlsxFile(`sales-report-${stamp}.xlsx`, sheets);
              setExportNotice('Exported multi-sheet sales workbook to Excel (.xlsx).');
            }}
          />
          <button type="button" style={PILL} onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh Report'}
          </button>
        </div>
      </div>

      {exportNotice && (
        <div role="status" style={{ padding: '10px 14px', borderRadius: '12px', background: '#DDE5C9', color: '#27402B', fontSize: '13px' }}>
          {exportNotice}
        </div>
      )}

      {error && <p role="alert" style={{ color: '#8E2936', margin: 0 }}>{error}</p>}

      {report && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
            {[
              ['Gross Payments', formatPrice(report.totals.grossCollectedCents)],
              ['Refunds Issued', formatPrice(report.totals.refundsTotalCents)],
              ['Net Collected', formatPrice(report.totals.netCollectedCents)],
              ['Sales Tax', formatPrice(report.totals.taxCollectedCents)],
              ['Tips / Discounts', `${formatPrice(report.totals.tipsCollectedCents)} / -${formatPrice(report.totals.discountsTotalCents)}`],
              ['Paid / Unpaid Orders', `${report.totals.paidOrderCount} / ${report.totals.unpaidOrderCount}`],
            ].map(([label, val]) => (
              <div key={label} style={{ padding: '14px', borderRadius: '14px', background: 'var(--aom-cream)', border: '1px solid rgba(48,43,40,0.08)' }}>
                <div style={{ fontSize: '11.5px', textTransform: 'uppercase', letterSpacing: '0.12em', opacity: 0.7 }}>{label}</div>
                <div style={{ fontSize: '22px', fontWeight: 600, marginTop: '4px' }}>{val}</div>
              </div>
            ))}
          </div>

          <div>
            <h3 style={{ margin: '6px 0 8px', fontSize: '15px' }}>Item Sales Breakdown (Paid Orders)</h3>
            {report.itemSales.length === 0 ? (
              <p style={{ margin: 0, fontSize: '13.5px', opacity: 0.7 }}>No paid item sales recorded yet.</p>
            ) : (
              <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '6px' }}>
                {report.itemSales.map((row) => (
                  <li key={row.name} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 14px', borderRadius: '10px', background: 'var(--aom-cream)', fontSize: '13.5px' }}>
                    <span><strong>{row.name}</strong> ({row.quantitySold} sold)</span>
                    <span>{formatPrice(row.grossCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 style={{ margin: '6px 0 8px', fontSize: '15px' }}>Recent Square Payments ({report.recentPayments.length})</h3>
            <div style={{ display: 'grid', gap: '6px' }}>
              {report.recentPayments.slice(0, 10).map((p) => (
                <div key={p.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', padding: '10px 14px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.09)', fontSize: '13px' }}>
                  <span>
                    <strong>{formatPrice(p.amountCents)}</strong> · {p.status} · {p.cardSummary ?? 'Card'} · Payment <code>{p.id}</code>
                    {p.referenceId ? <> · Order <code>{p.referenceId}</code></> : null}
                  </span>
                  {p.refundedCents > 0 && <span style={{ color: '#8E2936' }}>Refunded {formatPrice(p.refundedCents)}</span>}
                </div>
              ))}
            </div>
          </div>

          {report.recentRefunds.length > 0 && (
            <div>
              <h3 style={{ margin: '6px 0 8px', fontSize: '15px' }}>Recent Square Refunds ({report.recentRefunds.length})</h3>
              <div style={{ display: 'grid', gap: '6px' }}>
                {report.recentRefunds.slice(0, 10).map((r) => (
                  <div key={r.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', padding: '10px 14px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.09)', background: r.status === 'PENDING' ? '#FFF4E5' : 'var(--aom-cream)', fontSize: '13px' }}>
                    <span>
                      <strong>{formatPrice(r.amountCents)}</strong> ·{' '}
                      <span style={{ fontWeight: 600, color: r.status === 'PENDING' ? '#7A3E0A' : '#27402B' }}>
                        {r.status === 'PENDING' ? 'PENDING (not bank-settled yet)' : r.status}
                      </span>{' '}
                      · Refund <code>{r.id}</code>
                    </span>
                    {r.reason ? <span style={{ opacity: 0.72 }}>{r.reason}</span> : null}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 4. SANDBOX EMAIL PREVIEW INSPECTOR PANEL                           */
/* ------------------------------------------------------------------ */

function emailDeliveryStatusBadge(provider: string): { label: string; bg: string; color: string } {
  const p = provider.toLowerCase();
  if (p === 'sandbox_sink') {
    return { label: 'Email preview generated (Sandbox Sink)', bg: '#FCE3CC', color: '#7A3E0A' };
  }
  if (p === 'delivered') {
    return { label: 'Email delivered (confirmed)', bg: '#DDE5C9', color: '#27402B' };
  }
  if (p === 'failed') {
    return { label: 'Email failed', bg: 'rgba(163,67,79,0.14)', color: '#8E2936' };
  }
  return { label: `Email accepted by provider (${provider})`, bg: '#E3E9D2', color: '#27402B' };
}

export function StaffEmailsPanel() {
  const [previews, setPreviews] = useState<SandboxEmailPreview[]>([]);
  const [emailMode, setEmailMode] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchStaffEmailPreviews();
      setPreviews(res.previews);
      setEmailMode(res.emailMode);
      if (!selectedId && res.previews[0]) setSelectedId(res.previews[0].id);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void load();
  }, [load]);

  const active = previews.find((p) => p.id === selectedId) ?? previews[0] ?? null;

  return (
    <section style={{ background: '#fff', borderRadius: '22px', padding: '22px', border: '1px solid rgba(48,43,40,0.1)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
            Customer Emails &amp; Notification Previews
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.78 }}>
            Active delivery mode: <strong>{emailMode || 'sandbox_sink'}</strong>.{' '}
            {(emailMode || 'sandbox_sink') === 'sandbox_sink'
              ? 'Emails are rendered and captured locally below as previews — no external inbox messages are sent in sandbox_sink mode.'
              : 'Live provider mode is active; provider acceptance is logged per message.'}
          </p>
        </div>
        <button type="button" style={PILL} onClick={() => void load()} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh Outbox'}
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '12px', padding: '10px 14px', borderRadius: '14px', background: 'var(--aom-cream)' }}>
        <strong>Status legend:</strong>
        <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#FCE3CC', color: '#7A3E0A' }}>Email preview generated (Sandbox Sink)</span>
        <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#E3E9D2', color: '#27402B' }}>Email accepted by provider</span>
        <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#DDE5C9', color: '#27402B' }}>Email delivered (confirmed)</span>
        <span style={{ padding: '2px 8px', borderRadius: '999px', background: 'rgba(163,67,79,0.14)', color: '#8E2936' }}>Email failed</span>
      </div>

      {previews.length === 0 ? (
        <p style={{ opacity: 0.7, margin: 0 }}>No email previews captured yet. Complete a Sandbox order, mark an order Ready for Pickup, book a reservation, or join The Matcha Club to inspect rendered emails here.</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px', alignItems: 'start' }}>
          <div style={{ display: 'grid', gap: '8px' }}>
            {previews.map((p) => {
              const badge = emailDeliveryStatusBadge(p.provider);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  style={{
                    textAlign: 'left',
                    padding: '12px',
                    borderRadius: '14px',
                    border: `1px solid ${active?.id === p.id ? 'var(--aom-matcha)' : 'rgba(48,43,40,0.12)'}`,
                    background: active?.id === p.id ? '#EEF2E2' : 'var(--aom-cream)',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '6px', alignItems: 'center' }}>
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--aom-matcha)', fontWeight: 600 }}>
                      {p.category.replace(/_/g, ' ')}
                    </span>
                    <span style={{ padding: '2px 7px', borderRadius: '999px', fontSize: '10.5px', fontWeight: 600, background: badge.bg, color: badge.color }}>
                      {badge.label}
                    </span>
                  </div>
                  <div style={{ fontSize: '13.5px', fontWeight: 600, marginTop: '4px' }}>{p.subject}</div>
                  <div style={{ fontSize: '12px', opacity: 0.65, marginTop: '2px' }}>To: {p.toMasked} · {p.reference}</div>
                </button>
              );
            })}
          </div>

          {active && (
            <div style={{ border: '1px solid rgba(48,43,40,0.12)', borderRadius: '16px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <div>
                  <strong style={{ fontSize: '15px' }}>{active.subject}</strong>
                  <div style={{ fontSize: '12px', opacity: 0.7 }}>
                    From: {active.from} · To: {active.toMasked} · Generated: {new Date(active.sentAt).toLocaleString()}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button type="button" style={viewMode === 'html' ? PRIMARY : PILL} onClick={() => setViewMode('html')}>HTML Preview</button>
                  <button type="button" style={viewMode === 'text' ? PRIMARY : PILL} onClick={() => setViewMode('text')}>Plain Text</button>
                </div>
              </div>
              {viewMode === 'html' ? (
                <iframe
                  title={active.subject}
                  sandbox=""
                  srcDoc={active.html}
                  style={{ width: '100%', height: '480px', border: '1px solid rgba(48,43,40,0.1)', borderRadius: '12px', background: '#fff' }}
                />
              ) : (
                <pre style={{ margin: 0, padding: '14px', borderRadius: '12px', background: 'var(--aom-cream)', whiteSpace: 'pre-wrap', fontSize: '13px', maxHeight: '480px', overflowY: 'auto' }}>
                  {active.text}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

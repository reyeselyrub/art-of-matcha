import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearch } from '../../router/Router';
import { paths } from '../../router/routes';
import {
  loadSessionDemoReservation,
  updateSessionDemoReservation,
  usePublicDemoMode,
} from '../../store/demoMode';
import {
  cancelReservationApi,
  fetchReservation,
  fetchReservationAvailability,
  modifyReservationApi,
  ReservationApiError,
  type GetReservationResponse,
  type ReservationAvailabilityResponse,
} from '../../services/reservationService';

interface Props {
  reference: string;
}

function formatCutoffDeadline(startsAtIso: string, cutoffMinutes: number, timeZone: string): string {
  const startMs = Date.parse(startsAtIso);
  if (!Number.isFinite(startMs)) return '';
  const cutoffDate = new Date(startMs - cutoffMinutes * 60_000);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(cutoffDate);
  } catch {
    return cutoffDate.toLocaleString();
  }
}

export function ReservationPage({ reference }: Props) {
  const navigate = useNavigate();
  const search = useSearch();
  const token = useMemo(() => {
    const q = new URLSearchParams(search || window.location.search);
    return q.get('token')?.trim() ?? '';
  }, [search]);

  const [data, setData] = useState<GetReservationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Modification & cancellation confirmation state
  const [editing, setEditing] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [editDate, setEditDate] = useState('');
  const [editPartySize, setEditPartySize] = useState(2);
  const [editStartsAt, setEditStartsAt] = useState('');
  const [editRequests, setEditRequests] = useState('');
  const [editAvail, setEditAvail] = useState<ReservationAvailabilityResponse | null>(null);
  const [loadingEditSlots, setLoadingEditSlots] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const publicDemoMode = usePublicDemoMode();
  const isDemoReservation = publicDemoMode && reference.startsWith('RES-DEMO-');

  const load = async () => {
    if (isDemoReservation) {
      const localRec = loadSessionDemoReservation(reference);
      if (!localRec) {
        setError('This demo reservation only exists in the browser tab where it was created.');
        setLoading(false);
        return;
      }
      setData({
        ok: true,
        reservation: localRec,
        canModifyOrCancel: localRec.status === 'confirmed',
        cancellationCutoffMinutes: 120,
      });
      setEditDate(localRec.date);
      setEditPartySize(localRec.partySize);
      setEditStartsAt(localRec.startsAt);
      setEditRequests(localRec.specialRequests ?? '');
      setLoading(false);
      return;
    }
    if (!token) {
      setError('A valid reservation link token is required to view or manage this reservation.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetchReservation(reference, token);
      setData(res);
      setEditDate(res.reservation.date);
      setEditPartySize(res.reservation.partySize);
      setEditStartsAt(res.reservation.startsAt);
      setEditRequests(res.reservation.specialRequests ?? '');
    } catch (err) {
      setError(
        err instanceof ReservationApiError
          ? err.message
          : 'Could not load reservation details.',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference, token]);

  useEffect(() => {
    if (!editing || !data) return;
    let cancelled = false;
    setLoadingEditSlots(true);
    fetchReservationAvailability(data.reservation.locationId, editDate, editPartySize)
      .then((res) => {
        if (cancelled) return;
        setEditAvail(res);
        // Ensure editStartsAt belongs to the currently selected editDate & is usable
        const matchingSlot = (res.slots ?? []).find((sl) => {
          const isSelfCurrent = sl.startsAt === data.reservation.startsAt && editDate === data.reservation.date;
          return sl.startsAt === editStartsAt && (sl.available || isSelfCurrent);
        });
        if (!matchingSlot) {
          const selfOnSameDay = (res.slots ?? []).find(
            (sl) => sl.startsAt === data.reservation.startsAt && editDate === data.reservation.date,
          );
          setEditStartsAt(selfOnSameDay ? selfOnSameDay.startsAt : '');
        }
      })
      .catch(() => {
        if (!cancelled) setEditAvail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingEditSlots(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, data, editDate, editPartySize]);

  const handleSaveModify = async (e: FormEvent) => {
    e.preventDefault();
    if (!data || saving) return;
    if (!editStartsAt) {
      setError('Please select an available time slot for your chosen date.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (isDemoReservation) {
        const slot = editAvail?.slots.find((sl) => sl.startsAt === editStartsAt);
        updateSessionDemoReservation(reference, {
          date: editDate,
          startsAt: editStartsAt,
          ...(slot ? { endsAt: slot.endsAt } : {}),
          partySize: editPartySize,
          durationMinutes: editPartySize >= 3 ? 90 : 60,
          specialRequests: editRequests.trim() || undefined,
        });
        setEditing(false);
        setNotice('Demo reservation updated locally in your browser session (no real table modified).');
        await load();
        return;
      }
      await modifyReservationApi(reference, token, {
        date: editDate,
        startsAt: editStartsAt,
        partySize: editPartySize,
        specialRequests: editRequests.trim(),
      });
      setEditing(false);
      setNotice('Your reservation has been updated and your table allocation has been refreshed.');
      await load();
    } catch (err) {
      setError(
        err instanceof ReservationApiError
          ? err.message
          : 'Could not update your reservation.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = async () => {
    if (!data || cancelling) return;
    setCancelling(true);
    setError('');
    setNotice('');
    try {
      if (isDemoReservation) {
        updateSessionDemoReservation(reference, { status: 'cancelled' });
        setEditing(false);
        setConfirmingCancel(false);
        setNotice('Demo reservation cancelled locally in your browser session.');
        await load();
        return;
      }
      await cancelReservationApi(reference, token, 'Cancelled by guest online');
      setEditing(false);
      setConfirmingCancel(false);
      setNotice('Your reservation has been cancelled and your table has been released immediately.');
      await load();
    } catch (err) {
      setError(
        err instanceof ReservationApiError
          ? err.message
          : 'Could not cancel your reservation.',
      );
    } finally {
      setCancelling(false);
    }
  };

  const res = data?.reservation;

  return (
    <main style={{ padding: 'clamp(120px,14vw,170px) 0 clamp(80px,10vw,130px)' }}>
      <div style={{ maxWidth: '720px', margin: '0 auto', padding: '0 clamp(20px,4vw,40px)' }}>
        <p style={{ margin: '0 0 14px', fontSize: '12px', letterSpacing: '0.22em', textTransform: 'uppercase', color: 'var(--aom-matcha)', fontWeight: 500 }}>
          Table Reservation
        </p>
        <h1 style={{ margin: '0 0 24px', fontFamily: 'var(--aom-font-display)', fontWeight: 500, fontSize: 'clamp(44px, 6vw, 76px)', lineHeight: 0.94, letterSpacing: '-0.025em' }}>
          {res?.status === 'cancelled' ? 'Reservation Cancelled.' : 'Your Table Details.'}
        </h1>

        {loading && <p style={{ fontSize: '16px' }}>Loading reservation…</p>}
        {error && (
          <p role="alert" style={{ padding: '14px 16px', borderRadius: '14px', background: '#F5DDDE', color: '#7D2832', fontSize: '14.5px' }}>
            {error}
          </p>
        )}
        {notice && (
          <p role="status" style={{ padding: '14px 16px', borderRadius: '14px', background: 'var(--aom-sage)', color: 'var(--aom-ink)', fontSize: '14.5px' }}>
            {notice}
          </p>
        )}

        {res && (
          <section
            style={{
              background: '#fff',
              borderRadius: '26px',
              padding: 'clamp(22px, 4vw, 34px)',
              border: '1px solid rgba(48,43,40,0.1)',
              display: 'flex',
              flexDirection: 'column',
              gap: '18px',
            }}
          >
            {res.isPlaceholderConfig && (
              <p style={{ margin: 0, padding: '10px 14px', borderRadius: '12px', background: 'var(--aom-pink)', fontSize: '12.5px' }}>
                <strong>Sandbox Preview:</strong> Created with development placeholder inventory.
              </p>
            )}

            <dl style={{ margin: 0, display: 'grid', gap: '12px', fontSize: '15px' }}>
              {[
                ['Reference', res.reference],
                ['Status', res.status],
                ['Location', res.locationName],
                ['Date & Time', `${res.date} · ${res.localTime} (${res.timezone})`],
                ['Party Size', `${res.partySize} ${res.partySize === 1 ? 'guest' : 'guests'}`],
                ['Assigned Table', res.tableLabel],
                ['Guest', res.guestName],
                ...(res.specialRequests ? [['Special Requests', res.specialRequests]] : []),
              ].map(([k, v]) => (
                <div
                  key={k}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '16px',
                    paddingBottom: '10px',
                    borderBottom: '1px solid rgba(48,43,40,0.1)',
                  }}
                >
                  <dt style={{ opacity: 0.72 }}>{k}</dt>
                  <dd style={{ margin: 0, fontWeight: 500, textAlign: 'right', textTransform: k === 'Status' ? 'capitalize' : undefined }}>
                    {v}
                  </dd>
                </div>
              ))}
            </dl>

            {editing && data?.canModifyOrCancel && (
              <form onSubmit={handleSaveModify} style={{ display: 'flex', flexDirection: 'column', gap: '14px', paddingTop: '8px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                    New date
                    <input
                      type="date"
                      value={editDate}
                      onChange={(e) => setEditDate(e.target.value)}
                      style={{ height: '42px', padding: '0 10px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.24)' }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                    Party size
                    <select
                      value={editPartySize}
                      onChange={(e) => setEditPartySize(Number(e.target.value))}
                      style={{ height: '42px', padding: '0 10px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.24)' }}
                    >
                      {[1, 2, 3, 4, 5, 6].map((n) => (
                        <option key={n} value={n}>{n} {n === 1 ? 'guest' : 'guests'}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div>
                  <p style={{ margin: '0 0 8px', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                    Choose available time
                  </p>
                  {loadingEditSlots ? (
                    <p style={{ margin: 0, fontSize: '14px', opacity: 0.7 }}>Checking availability…</p>
                  ) : editAvail?.closed ? (
                    <p style={{ margin: 0, fontSize: '14px' }}>{editAvail.closedReason}</p>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {(editAvail?.slots ?? []).map((sl) => {
                        const isSelfCurrent = sl.startsAt === res.startsAt && editDate === res.date;
                        const usable = sl.available || isSelfCurrent;
                        const active = editStartsAt === sl.startsAt;
                        return (
                          <button
                            key={sl.startsAt}
                            type="button"
                            disabled={!usable}
                            title={usable ? `${sl.durationMinutes}-minute table` : sl.unavailableReason || 'All suitable tables are booked at this time.'}
                            onClick={() => setEditStartsAt(sl.startsAt)}
                            style={{
                              height: '36px',
                              padding: '0 12px',
                              borderRadius: '999px',
                              border: active ? '1.5px solid var(--aom-matcha)' : '1px solid rgba(48,43,40,0.2)',
                              background: active ? 'var(--aom-matcha)' : '#fff',
                              color: active ? 'var(--aom-cream)' : usable ? 'var(--aom-ink)' : 'rgba(48,43,40,0.4)',
                              cursor: usable ? 'pointer' : 'not-allowed',
                              fontSize: '13px',
                            }}
                          >
                            {sl.localTime}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                  Special requests
                  <input
                    type="text"
                    value={editRequests}
                    onChange={(e) => setEditRequests(e.target.value)}
                    maxLength={240}
                    style={{ height: '42px', padding: '0 10px', borderRadius: '10px', border: '1px solid rgba(48,43,40,0.24)' }}
                  />
                </label>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
                  <button
                    type="submit"
                    disabled={saving || !editStartsAt}
                    style={{
                      height: '44px',
                      padding: '0 22px',
                      borderRadius: '999px',
                      border: 0,
                      background: 'var(--aom-matcha)',
                      color: 'var(--aom-cream)',
                      cursor: saving || !editStartsAt ? 'not-allowed' : 'pointer',
                      opacity: saving || !editStartsAt ? 0.55 : 1,
                      fontSize: '14px',
                      fontWeight: 500,
                    }}
                  >
                    {saving ? 'Saving…' : !editStartsAt ? 'Select a Time Slot' : 'Save Changes'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    style={{ height: '44px', padding: '0 20px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.25)', background: 'transparent', cursor: 'pointer', fontSize: '14px' }}
                  >
                    Cancel Edit
                  </button>
                </div>
              </form>
            )}

            {res.status === 'confirmed' && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '14px',
                  background: data?.canModifyOrCancel ? 'rgba(58,90,64,0.08)' : '#FFF4E5',
                  color: data?.canModifyOrCancel ? 'var(--aom-ink)' : '#7A3E0A',
                  fontSize: '13.5px',
                  lineHeight: 1.5,
                }}
              >
                <strong>Modification &amp; Cancellation Policy:</strong>{' '}
                {data?.canModifyOrCancel ? (
                  <>
                    You can change your date, time, party size, or cancel online up to{' '}
                    <strong>{Math.round((data?.cancellationCutoffMinutes ?? 120) / 60)} hours</strong> before seating
                    {formatCutoffDeadline(res.startsAt, data?.cancellationCutoffMinutes ?? 120, res.timezone)
                      ? ` (until ${formatCutoffDeadline(res.startsAt, data?.cancellationCutoffMinutes ?? 120, res.timezone)}).`
                      : '.'}
                  </>
                ) : (
                  <>
                    Online modifications and cancellations closed{' '}
                    <strong>{Math.round((data?.cancellationCutoffMinutes ?? 120) / 60)} hours</strong> before seating
                    {formatCutoffDeadline(res.startsAt, data?.cancellationCutoffMinutes ?? 120, res.timezone)
                      ? ` (${formatCutoffDeadline(res.startsAt, data?.cancellationCutoffMinutes ?? 120, res.timezone)})`
                      : ''}
                    . Please contact the café directly for last-minute changes.
                  </>
                )}
              </div>
            )}

            {confirmingCancel && data?.canModifyOrCancel && (
              <div
                role="alertdialog"
                aria-label="Confirm reservation cancellation"
                style={{
                  padding: '14px 16px',
                  borderRadius: '14px',
                  background: '#F5DDDE',
                  color: '#6E2630',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.5 }}>
                  Cancel reservation <strong>{res.reference}</strong> ({res.date} at {res.localTime}) and immediately release <strong>{res.tableLabel}</strong>?
                </p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => void handleCancel()}
                    style={{ height: '40px', padding: '0 18px', borderRadius: '999px', border: 0, background: '#8E2936', color: '#FFF9F1', cursor: 'pointer', fontSize: '13.5px', fontWeight: 500 }}
                  >
                    {cancelling ? 'Cancelling…' : 'Yes, Cancel Reservation'}
                  </button>
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => setConfirmingCancel(false)}
                    style={{ height: '40px', padding: '0 16px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.28)', background: '#fff', color: 'var(--aom-ink)', cursor: 'pointer', fontSize: '13.5px' }}
                  >
                    Keep Reservation
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', paddingTop: '6px' }}>
              {res.status === 'confirmed' && !editing && (
                <>
                  <button
                    type="button"
                    disabled={!data?.canModifyOrCancel}
                    aria-disabled={!data?.canModifyOrCancel}
                    onClick={() => {
                      if (!data?.canModifyOrCancel) return;
                      setConfirmingCancel(false);
                      setEditing(true);
                    }}
                    style={{
                      height: '46px',
                      padding: '0 22px',
                      borderRadius: '999px',
                      border: 0,
                      background: 'var(--aom-matcha)',
                      color: 'var(--aom-cream)',
                      cursor: data?.canModifyOrCancel ? 'pointer' : 'not-allowed',
                      opacity: data?.canModifyOrCancel ? 1 : 0.45,
                      fontSize: '14px',
                      fontWeight: 500,
                    }}
                  >
                    Modify Reservation
                  </button>
                  <button
                    type="button"
                    disabled={!data?.canModifyOrCancel || cancelling}
                    aria-disabled={!data?.canModifyOrCancel}
                    onClick={() => {
                      if (!data?.canModifyOrCancel) return;
                      setConfirmingCancel(true);
                    }}
                    style={{
                      height: '46px',
                      padding: '0 22px',
                      borderRadius: '999px',
                      border: '1px solid #A3434F',
                      background: 'transparent',
                      color: '#A3434F',
                      cursor: data?.canModifyOrCancel ? 'pointer' : 'not-allowed',
                      opacity: data?.canModifyOrCancel ? 1 : 0.45,
                      fontSize: '14px',
                      fontWeight: 500,
                    }}
                  >
                    Cancel Reservation
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => navigate(paths.locations())}
                style={{ height: '46px', padding: '0 22px', borderRadius: '999px', border: '1px solid rgba(48,43,40,0.25)', background: 'transparent', cursor: 'pointer', fontSize: '14px' }}
              >
                Back to Locations
              </button>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

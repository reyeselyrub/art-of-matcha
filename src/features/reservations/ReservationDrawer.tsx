import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { isEmail, PHONE_RE } from '../../domain/validation';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import {
  createSessionDemoReservation,
  usePublicDemoMode,
} from '../../store/demoMode';
import { computeDemoReservationAvailability } from '../../store/demoStaffSandbox';
import {
  createReservationApi,
  fetchReservationAvailability,
  ReservationApiError,
  type CreateReservationResponse,
  type PublicReservationLocationSummary,
  type ReservationAvailabilityResponse,
} from '../../services/reservationService';

interface Props {
  locations: PublicReservationLocationSummary[];
  initialLocationId: string;
  onClose: () => void;
}

function localTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysIso(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const HONEYPOT_STYLE = {
  position: 'absolute',
  left: '-9999px',
  width: '1px',
  height: '1px',
  opacity: 0,
  pointerEvents: 'none',
} as const;

export function ReservationDrawer({ locations, initialLocationId, onClose }: Props) {
  const navigate = useNavigate();
  const publicDemoMode = usePublicDemoMode();
  const operationalLocations = locations.filter((l) => l.operational && l.mode === 'custom_do');
  const [locationId, setLocationId] = useState(
    operationalLocations.some((l) => l.locationId === initialLocationId)
      ? initialLocationId
      : (operationalLocations[0]?.locationId ?? initialLocationId),
  );
  const activeLocation =
    operationalLocations.find((l) => l.locationId === locationId) ?? operationalLocations[0];

  const [date, setDate] = useState(addDaysIso(1));
  const [partySize, setPartySize] = useState(2);
  const [availability, setAvailability] = useState<ReservationAvailabilityResponse | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotError, setSlotError] = useState('');
  const [selectedStart, setSelectedStart] = useState('');

  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [specialRequests, setSpecialRequests] = useState('');
  const [website, setWebsite] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirmed, setConfirmed] = useState<CreateReservationResponse | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const idempotencyKeyRef = useRef<string>(
    `res-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  );

  // Trap keyboard focus inside dialog and restore focus to trigger on close
  useFocusTrap(dialogRef, true, closeBtnRef);

  // Lock background page scroll while modal is open & close on Escape
  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // Fetch genuine real-time availability whenever location, date, or party size changes
  useEffect(() => {
    if (!activeLocation || confirmed) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setAvailability(null);
      setSelectedStart('');
      return;
    }
    let cancelled = false;
    setLoadingSlots(true);
    setSlotError('');
    setSelectedStart('');

    if (publicDemoMode) {
      const localDemoAvail = computeDemoReservationAvailability(
        activeLocation.locationId,
        date,
        partySize,
      );
      if (localDemoAvail) {
        setAvailability(localDemoAvail);
        setLoadingSlots(false);
        return;
      }
    }

    fetchReservationAvailability(activeLocation.locationId, date, partySize)
      .then((res) => {
        if (cancelled) return;
        setAvailability(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setAvailability(null);
        setSlotError(
          err instanceof ReservationApiError
            ? err.message
            : 'Unable to load live table availability right now.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeLocation, date, partySize, confirmed, publicDemoMode]);

  // Reset idempotency key when selection changes so deliberate new attempts get a fresh key
  useEffect(() => {
    idempotencyKeyRef.current = `res-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }, [locationId, date, selectedStart, partySize]);

  if (!activeLocation) return null;

  const availableSlots = (availability?.slots ?? []).filter((sl) => sl.available);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');

    if (!selectedStart) return setFormError('Please select an available time slot.');
    if (guestName.trim().length < 2) return setFormError('Please enter your full name.');
    if (!isEmail(guestEmail.trim())) return setFormError('Please enter a valid email address.');
    if (!PHONE_RE.test(guestPhone.trim())) return setFormError('Please enter a valid phone number.');

    setSubmitting(true);
    try {
      // Public Portfolio Demo Mode: isolated browser-session reservation — zero writes to shared
      // Durable Objects, zero capacity exhaustion, zero emails sent.
      if (publicDemoMode) {
        const chosenSlot = availableSlots.find((sl) => sl.startsAt === selectedStart);
        const demoRes = createSessionDemoReservation({
          locationId: activeLocation.locationId,
          locationName: activeLocation.displayName,
          date,
          startsAt: selectedStart,
          endsAt: chosenSlot?.endsAt ?? selectedStart,
          localTime: chosenSlot?.localTime,
          durationMinutes: chosenSlot?.durationMinutes ?? (partySize >= 3 ? 90 : 60),
          timezone: availability?.timezone ?? activeLocation.timezone,
          partySize,
          guestName: guestName.trim(),
          guestEmail: guestEmail.trim(),
          guestPhone: guestPhone.trim(),
          ...(specialRequests.trim() ? { specialRequests: specialRequests.trim() } : {}),
        });
        setConfirmed(demoRes);
        return;
      }

      const res = await createReservationApi(
        {
          locationId: activeLocation.locationId,
          date,
          startsAt: selectedStart,
          partySize,
          guestName: guestName.trim(),
          guestEmail: guestEmail.trim(),
          guestPhone: guestPhone.trim(),
          ...(specialRequests.trim() ? { specialRequests: specialRequests.trim() } : {}),
          ...(website ? { website } : {}),
        },
        idempotencyKeyRef.current,
      );
      setConfirmed(res);
    } catch (err) {
      setFormError(
        err instanceof ReservationApiError
          ? err.message
          : 'Could not complete your reservation. Please try again.',
      );
      // If slot just filled (409), refresh live availability
      if (err instanceof ReservationApiError && err.status === 409) {
        fetchReservationAvailability(activeLocation.locationId, date, partySize)
          .then((fresh) => {
            setAvailability(fresh);
            setSelectedStart('');
          })
          .catch(() => {});
      }
    } finally {
      setSubmitting(false);
    }
  };

  const modalNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="res-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 300,
        background: 'rgba(48,43,40,0.56)',
        backdropFilter: 'blur(5px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom))',
        overscrollBehavior: 'contain',
      }}
    >
      <div
        ref={dialogRef}
        style={{
          width: '100%',
          maxWidth: '620px',
          maxHeight: 'min(90dvh, 860px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: 'var(--aom-cream)',
          color: 'var(--aom-ink)',
          borderRadius: '28px',
          boxShadow: '0 24px 64px rgba(48,43,40,0.34)',
          position: 'relative',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '16px',
            padding: 'clamp(20px, 3vw, 28px) clamp(22px, 4vw, 36px) 16px',
            borderBottom: '1px solid rgba(48,43,40,0.08)',
            flexShrink: 0,
          }}
        >
          <div>
            <p style={{ margin: '0 0 6px', fontSize: '11px', letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--aom-matcha)', fontWeight: 600 }}>
              Reserve a Table
            </p>
            <h2 id="res-drawer-title" style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: 'clamp(28px, 4vw, 40px)', fontWeight: 500, lineHeight: 1 }}>
              {confirmed ? 'Table Confirmed.' : activeLocation.displayName}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close reservation dialog"
            style={{
              width: '40px',
              height: '40px',
              borderRadius: '999px',
              border: '1px solid rgba(48,43,40,0.18)',
              background: 'transparent',
              color: 'var(--aom-ink)',
              cursor: 'pointer',
              fontSize: '20px',
              lineHeight: 1,
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>

        <div
          style={{
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            WebkitOverflowScrolling: 'touch',
            padding: '18px clamp(22px, 4vw, 36px) clamp(22px, 4vw, 32px)',
          }}
        >
        {activeLocation.isPlaceholderConfig && (
          <p
            style={{
              margin: '0 0 18px',
              padding: '10px 14px',
              borderRadius: '14px',
              background: 'var(--aom-pink)',
              fontSize: '12.5px',
              lineHeight: 1.5,
            }}
          >
            <strong>Sandbox Preview:</strong> Showing development placeholder hours &amp; table capacity. Live bookings require business-owner location approval.
          </p>
        )}

        {confirmed ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <p style={{ margin: 0, fontSize: '15.5px', lineHeight: 1.6 }}>
              We&apos;ve reserved <strong>{confirmed.reservation.tableLabel}</strong> at{' '}
              <strong>{confirmed.reservation.locationName}</strong> for{' '}
              <strong>{confirmed.reservation.partySize}</strong> on{' '}
              <strong>{confirmed.reservation.date}</strong> at{' '}
              <strong>{confirmed.reservation.localTime}</strong>.
            </p>
            <dl
              style={{
                margin: 0,
                padding: '14px 16px',
                borderRadius: '16px',
                background: 'rgba(58,90,64,0.08)',
                display: 'grid',
                gap: '8px',
                fontSize: '14px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
                <dt style={{ opacity: 0.75 }}>Reference</dt>
                <dd style={{ margin: 0, fontFamily: 'var(--aom-font-mono)', fontWeight: 600 }}>{confirmed.reservation.reference}</dd>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
                <dt style={{ opacity: 0.75 }}>Guest</dt>
                <dd style={{ margin: 0 }}>{confirmed.reservation.guestName}</dd>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
                <dt style={{ opacity: 0.75 }}>Confirmation email</dt>
                <dd style={{ margin: 0 }}>
                  {confirmed.emailStatus === 'sent' && confirmed.emailProvider === 'sandbox_sink'
                    ? 'Preview generated (Sandbox Sink — inspect in /staff → Email Previews)'
                    : confirmed.emailStatus === 'sent'
                      ? 'Accepted by email provider'
                      : confirmed.emailStatus === 'failed'
                        ? 'Delivery failed (reservation is still confirmed)'
                        : 'Not sent (email disabled)'}
                </dd>
              </div>
            </dl>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '6px' }}>
              {confirmed.accessToken && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate(paths.reservation(confirmed.reservation.reference, confirmed.accessToken));
                  }}
                  style={{
                    height: '46px',
                    padding: '0 22px',
                    borderRadius: '999px',
                    border: 0,
                    background: 'var(--aom-matcha)',
                    color: 'var(--aom-cream)',
                    cursor: 'pointer',
                    fontSize: '14px',
                    fontWeight: 500,
                  }}
                >
                  View, Modify or Cancel
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                style={{
                  height: '46px',
                  padding: '0 22px',
                  borderRadius: '999px',
                  border: '1px solid rgba(48,43,40,0.25)',
                  background: 'transparent',
                  color: 'var(--aom-ink)',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* Step 1: Location, Date, Party Size */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Location
                <select
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px', color: 'var(--aom-ink)' }}
                >
                  {operationalLocations.map((l) => (
                    <option key={l.locationId} value={l.locationId}>
                      {l.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Date
                <input
                  type="date"
                  value={date}
                  min={localTodayIso()}
                  max={addDaysIso(activeLocation.maxAdvanceDays)}
                  onChange={(e) => setDate(e.target.value)}
                  style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px', color: 'var(--aom-ink)' }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Party size
                <select
                  value={partySize}
                  onChange={(e) => setPartySize(Number(e.target.value))}
                  style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px', color: 'var(--aom-ink)' }}
                >
                  {Array.from(
                    { length: activeLocation.maxPartySize - activeLocation.minPartySize + 1 },
                    (_, idx) => activeLocation.minPartySize + idx,
                  ).map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? 'guest' : 'guests'}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Step 2: Real-Time Available Time Slots */}
            <div>
              <p style={{ margin: '0 0 8px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Available times ({activeLocation.timezone})
              </p>
              {loadingSlots ? (
                <p style={{ margin: 0, fontSize: '14px', opacity: 0.75 }}>Checking live table availability…</p>
              ) : slotError ? (
                <p role="alert" style={{ margin: 0, fontSize: '14px', color: '#A3434F' }}>{slotError}</p>
              ) : availability?.closed ? (
                <p style={{ margin: 0, fontSize: '14px', padding: '12px 14px', borderRadius: '12px', background: 'rgba(48,43,40,0.06)' }}>
                  {availability.closedReason || 'No reservations available on this date.'}
                </p>
              ) : availableSlots.length === 0 ? (
                <p style={{ margin: 0, fontSize: '14px', padding: '12px 14px', borderRadius: '12px', background: 'rgba(48,43,40,0.06)', lineHeight: 1.5 }}>
                  {availability && availability.slots.length === 0 && availability.schedule?.lastSeatingTime
                    ? `No remaining reservation times on ${date}. Last allowed start for ${partySize} ${partySize === 1 ? 'guest' : 'guests'} (${availability.schedule.durationMinutes}-min seating) was ${availability.schedule.lastSeatingTime}.`
                    : `All suitable tables for ${partySize} ${partySize === 1 ? 'guest' : 'guests'} are booked on ${date}. Please try another date or party size.`}
                </p>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {availability!.slots.map((sl) => {
                    const isSelected = selectedStart === sl.startsAt;
                    return (
                      <button
                        key={sl.startsAt}
                        type="button"
                        disabled={!sl.available}
                        aria-pressed={isSelected}
                        title={sl.available ? `${sl.durationMinutes}-minute table` : sl.unavailableReason || 'All suitable tables are booked at this time.'}
                        onClick={() => setSelectedStart(sl.startsAt)}
                        style={{
                          height: '38px',
                          padding: '0 14px',
                          borderRadius: '999px',
                          border: isSelected
                            ? '1.5px solid var(--aom-matcha)'
                            : '1px solid rgba(48,43,40,0.22)',
                          background: isSelected
                            ? 'var(--aom-matcha)'
                            : sl.available
                              ? '#fff'
                              : 'rgba(48,43,40,0.06)',
                          color: isSelected
                            ? 'var(--aom-cream)'
                            : sl.available
                              ? 'var(--aom-ink)'
                              : 'rgba(48,43,40,0.42)',
                          cursor: sl.available ? 'pointer' : 'not-allowed',
                          fontSize: '13.5px',
                          fontWeight: isSelected ? 600 : 400,
                          textDecoration: sl.available ? 'none' : 'line-through',
                        }}
                      >
                        {sl.localTime}
                      </button>
                    );
                  })}
                </div>
              )}
              {!loadingSlots && !slotError && !availability?.closed && availability?.schedule?.policyNote && (
                <p style={{ margin: '10px 0 0', fontSize: '12.5px', lineHeight: 1.5, color: 'rgba(48,43,40,0.78)' }}>
                  {availability.schedule.policyNote}
                  {availability.slots.some((sl) => !sl.available)
                    ? ' Crossed-out times mean all suitable tables are already booked.'
                    : ''}
                </p>
              )}
            </div>

            {/* Step 3: Guest Details */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Full name
                <input
                  type="text"
                  required
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  autoComplete="name"
                  maxLength={80}
                  style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px' }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Email
                <input
                  type="email"
                  required
                  value={guestEmail}
                  onChange={(e) => setGuestEmail(e.target.value)}
                  autoComplete="email"
                  maxLength={120}
                  style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px' }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                Phone
                <input
                  type="tel"
                  required
                  value={guestPhone}
                  onChange={(e) => setGuestPhone(e.target.value)}
                  autoComplete="tel"
                  maxLength={32}
                  style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px' }}
                />
              </label>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11.5px', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
              Special requests (optional)
              <input
                type="text"
                value={specialRequests}
                onChange={(e) => setSpecialRequests(e.target.value)}
                placeholder="High chair, window seat preference, allergies…"
                maxLength={240}
                style={{ height: '44px', padding: '0 12px', borderRadius: '12px', border: '1px solid rgba(48,43,40,0.24)', background: '#fff', fontSize: '14.5px' }}
              />
            </label>

            <input
              type="text"
              name="aom_res_hp_note"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              readOnly
              onFocus={(e) => {
                e.currentTarget.readOnly = false;
              }}
              tabIndex={-1}
              autoComplete="nope"
              data-1p-ignore="true"
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              aria-hidden="true"
              style={HONEYPOT_STYLE}
            />

            {formError && (
              <p role="alert" style={{ margin: 0, fontSize: '14px', color: '#A3434F' }}>
                {formError}
              </p>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginTop: '4px' }}>
              <span style={{ fontSize: '12.5px', opacity: 0.78 }}>
                No deposit · {activeLocation.lateArrivalGraceMinutes ?? 15}m arrival grace · free online cancellation up to {Math.round(activeLocation.cancellationCutoffMinutes / 60)}h before seating.
              </span>
              <button
                type="submit"
                disabled={submitting || !selectedStart}
                style={{
                  height: '48px',
                  padding: '0 26px',
                  borderRadius: '999px',
                  border: 0,
                  background: submitting || !selectedStart ? 'rgba(58,90,64,0.45)' : 'var(--aom-matcha)',
                  color: 'var(--aom-cream)',
                  cursor: submitting || !selectedStart ? 'not-allowed' : 'pointer',
                  fontSize: '14.5px',
                  fontWeight: 500,
                }}
              >
                {submitting ? 'Confirming…' : 'Confirm Reservation'}
              </button>
            </div>
          </form>
        )}
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return modalNode;
  return createPortal(modalNode, document.body);
}

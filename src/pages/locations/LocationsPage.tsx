import { lazy, Suspense, useEffect, useState } from 'react';
import { assets } from '../../assets';
import { LOCATIONS } from '../../data/content';
import { fetchCafeLocations, type CafeLocationConfig } from '../../services/locationService';
import {
  fetchReservationLocations,
  type PublicReservationLocationSummary,
} from '../../services/reservationService';
import s from './LocationsPage.module.css';

const ReservationDrawer = lazy(() =>
  import('../../features/reservations/ReservationDrawer').then((m) => ({
    default: m.ReservationDrawer,
  })),
);

const RESERVE_BTN_STYLE = {
  height: '48px',
  padding: '0 22px',
  borderRadius: '999px',
  border: 0,
  background: 'var(--aom-matcha)',
  color: 'var(--aom-cream)',
  cursor: 'pointer',
  fontSize: '14px',
  fontWeight: 500,
  display: 'inline-flex',
  alignItems: 'center',
  textDecoration: 'none',
} as const;

const DIRECTIONS_BTN_STYLE = {
  height: '48px',
  padding: '0 22px',
  borderRadius: '999px',
  border: '1px solid var(--aom-ink)',
  background: 'transparent',
  color: 'var(--aom-ink)',
  cursor: 'pointer',
  fontSize: '14px',
  fontWeight: 500,
  display: 'inline-flex',
  alignItems: 'center',
  textDecoration: 'none',
} as const;

export function LocationsPage() {
  const [cafeLocations, setCafeLocations] = useState<CafeLocationConfig[]>([]);
  const [resLocations, setResLocations] = useState<PublicReservationLocationSummary[]>([]);
  const [drawerLocationId, setDrawerLocationId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchCafeLocations()
      .then((locs) => {
        if (!cancelled && locs.length > 0) setCafeLocations(locs);
      })
      .catch(() => {});

    fetchReservationLocations()
      .then((res) => {
        if (!cancelled && Array.isArray(res.locations)) {
          setResLocations(res.locations);
        }
      })
      .catch(() => {
        /* If backend API is unavailable, keep reserve buttons honestly disabled (no fictional slots). */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const lookupSummary = (id: string) =>
    resLocations.find((r) => r.locationId === id);

  const lookupCafe = (id: string) =>
    cafeLocations.find((c) => c.id === id);

  const anyOperational = cafeLocations.some((c) => c.operational && c.addressApproved);

  return (
    <main className={s.main}>
      <div className={s.inner}>
        <p className={s.eyebrow}>Locations</p>
        <h1 className={s.title}>Find Your Little <em className={s.accent}>Matcha Corner.</em></h1>
        <div className={s.intro}>
          <p className={s.lede}>A cozy place, a beautiful cup, and a little moment just for you.</p>
          <p className={s.script}>
            {anyOperational ? 'whisked fresh for you' : 'two cozy corners, both make-believe'}
          </p>
        </div>
        {LOCATIONS.map((l, i) => {
          const photo = assets.locationPhoto(l.id);
          const hid = `loc-${l.id}`;
          const cafe = lookupCafe(l.id);
          const summary = lookupSummary(l.id);

          const displayName = cafe?.name || l.name;
          const displayArea = cafe?.area || l.area;
          const displayKind = cafe?.kind || l.kind;
          const displayHours = cafe?.hours?.length ? cafe.hours : l.hours;
          const directionsUrl = cafe?.addressApproved ? cafe.directionsUrl : null;
          const isRealOperational = Boolean(cafe?.operational && cafe?.addressApproved);

          const canBookCustom = Boolean(summary?.operational && summary.mode === 'custom_do');
          const externalUrl =
            summary?.operational &&
            summary.mode === 'external_provider' &&
            summary.externalProvider?.bookingUrl
              ? summary.externalProvider.bookingUrl
              : null;

          return (
            <article key={l.id} id={l.id} className={s.location} aria-labelledby={hid}>
              <div className={s.imageCol}>
                <div className={s.image} style={{ borderRadius: i % 2 ? '32px 32px 320px 320px' : '320px 320px 32px 32px', backgroundColor: l.tint }}>
                  {photo && (
                    <img
                      className={s.photo}
                      src={photo}
                      alt=""
                      aria-hidden="true"
                      loading={i === 0 ? 'eager' : 'lazy'}
                      decoding="async"
                      style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: assets.locationPosition(l.id), display: 'block' }}
                    />
                  )}
                  {!photo && <span className={s.imgLabel}>{l.label}</span>}
                </div>
                <div className={s.circle} aria-hidden="true" style={{ backgroundColor: l.tint2 }} />
                <p className={s.note} aria-hidden="true">{l.note}</p>
              </div>
              <div className={s.details}>
                <div className={s.meta}>
                  <span className={s.no}>{l.no}</span>
                  <span className={s.tag}>
                    {isRealOperational ? 'Open' : 'Demo location'}
                  </span>
                </div>
                <h2 className={s.name} id={hid}>{displayName}</h2>
                <p className={s.kind}>{displayKind} · {displayArea}</p>
                <p className={s.desc}>{l.desc}</p>
                {cafe?.addressApproved && cafe.address && (
                  <p style={{ margin: 0, fontSize: '15px', lineHeight: 1.55 }}>
                    <strong>{cafe.address}</strong>
                    {cafe.contactPhone ? ` · ${cafe.contactPhone}` : ''}
                    {cafe.contactEmail ? ` · ${cafe.contactEmail}` : ''}
                  </p>
                )}
                <dl className={s.hours}>
                  {displayHours.map((h) => (
                    <div key={h.d} className={s.hoursRow}>
                      <dt>{h.d}</dt>
                      <dd className={s.hoursTime}>{h.t}</dd>
                    </div>
                  ))}
                </dl>
                <div className={s.actions}>
                  {directionsUrl ? (
                    <a
                      href={directionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={DIRECTIONS_BTN_STYLE}
                    >
                      Get Directions
                    </a>
                  ) : (
                    <a
                      href="https://www.google.com/maps/dir/?api=1&destination=Klyde+Warren+Park%2C+Dallas%2C+TX"
                      target="_blank"
                      rel="noopener noreferrer"
                      style={DIRECTIONS_BTN_STYLE}
                      title="Portfolio demo only — opens Google Maps to Klyde Warren Park, a public Dallas landmark (not a real Art of Matcha address)"
                    >
                      Directions Demo (Public Landmark)
                    </a>
                  )}
                  {canBookCustom ? (
                    <button
                      type="button"
                      style={RESERVE_BTN_STYLE}
                      onClick={() => setDrawerLocationId(l.id)}
                    >
                      Reserve a table
                    </button>
                  ) : externalUrl ? (
                    <a
                      href={externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={RESERVE_BTN_STYLE}
                    >
                      Reserve a table
                    </a>
                  ) : (
                    <button className={s.disabledBtn} disabled aria-disabled="true">
                      Reserve a table
                    </button>
                  )}
                  <span className={s.demoNote}>
                    {directionsUrl && !summary?.isPlaceholderConfig
                      ? 'opens Google Maps'
                      : canBookCustom && summary?.isPlaceholderConfig
                        ? 'Fictional café · Directions Demo routes to Klyde Warren Park (Dallas public landmark, not a café address)'
                        : summary?.unavailableReason
                          ? summary.unavailableReason
                          : externalUrl && summary?.externalProvider?.providerName
                            ? `powered by ${summary.externalProvider.providerName}`
                            : 'Fictional café · Directions Demo routes to Klyde Warren Park (Dallas public landmark, not a café address)'}
                  </span>
                </div>
              </div>
            </article>
          );
        })}
        <p className={s.footnote}>
          {anyOperational
            ? 'Opening hours and reservation availability reflect owner-configured café settings.'
            : 'Both cafés are fictional and exist only in this portfolio concept. Live addresses, Google Maps directions, opening hours, and table inventory require business-owner confirmation before production activation.'}
        </p>
      </div>
      {drawerLocationId && (
        <Suspense fallback={null}>
          <ReservationDrawer
            locations={resLocations}
            initialLocationId={drawerLocationId}
            onClose={() => setDrawerLocationId(null)}
          />
        </Suspense>
      )}
    </main>
  );
}

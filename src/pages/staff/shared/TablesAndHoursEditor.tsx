import type { FormEvent } from 'react';
import type {
  ReservationAvailabilityResponse,
  TableInventoryItem,
  WeeklyReservationHours,
} from '../../../../worker/reservations/types';
import {
  CUTOFF_OPTIONS,
  DAY_LABELS,
  formatHm12,
  STAFF_DANGER_BTN,
  STAFF_INPUT_STYLE,
  STAFF_PILL_BTN,
  STAFF_PRIMARY_BTN,
  subtractMinutesHm,
} from './staffFormat';

export interface TablesAndHoursEditorProps {
  locationName: string;
  canEdit: boolean;
  readOnlyNotice: string;
  draftTables: TableInventoryItem[];
  onChangeTables: (updater: (prev: TableInventoryItem[]) => TableInventoryItem[]) => void;
  draftHours: WeeklyReservationHours;
  onChangeHours: (updater: (prev: WeeklyReservationHours) => WeeklyReservationHours) => void;
  businessHours?: WeeklyReservationHours;
  draftCutoff: number;
  onChangeCutoff: (minutes: number) => void;
  settingsDirty: boolean;
  saving?: boolean;
  onSave: () => void;
  newTableLabel: string;
  onChangeNewTableLabel: (val: string) => void;
  newTableMin: number;
  onChangeNewTableMin: (val: number) => void;
  newTableMax: number;
  onChangeNewTableMax: (val: number) => void;
  onAddTable: (e: FormEvent) => void;
  availability: ReservationAvailabilityResponse | null;
  availabilityPartySize: number;
  onChangeAvailabilityPartySize: (size: number) => void;
  previewDate?: string;
  onChangePreviewDate?: (date: string) => void;
  tablePlaceholder?: string;
}

/**
 * Shared 2-column Tables & Weekly Reservation Hours editor used identically by both
 * Private Development (`StaffPage`) and the isolated Public Owner Demo (`StaffShowcase`).
 *
 * Strictly presentation + controlled callbacks — zero API calls or storage writes inside.
 * Guarantees tables, weekly hours, unavailable days, café walk-in hours distinction,
 * last-seating cutoff, and live customer slot preview never drift between environments.
 */
export function TablesAndHoursEditor({
  locationName,
  canEdit,
  readOnlyNotice,
  draftTables,
  onChangeTables,
  draftHours,
  onChangeHours,
  businessHours,
  draftCutoff,
  onChangeCutoff,
  settingsDirty,
  saving = false,
  onSave,
  newTableLabel,
  onChangeNewTableLabel,
  newTableMin,
  onChangeNewTableMin,
  newTableMax,
  onChangeNewTableMax,
  onAddTable,
  availability,
  availabilityPartySize,
  onChangeAvailabilityPartySize,
  previewDate,
  onChangePreviewDate,
  tablePlaceholder = 'New table name (e.g. Sunroom Table 8)',
}: TablesAndHoursEditorProps) {
  const activeCount = draftTables.filter((t) => t.active).length;
  const totalSeats = draftTables.filter((t) => t.active).reduce((s, t) => s + t.maxSeats, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {settingsDirty && canEdit && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: '12px',
            background: '#FCE3CC',
            color: '#6E3806',
            fontSize: '13px',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>
            Unsaved table/hour changes ({activeCount} {activeCount === 1 ? 'table' : 'tables'} · {totalSeats} seats · cutoff {draftCutoff}m).
          </span>
          <button type="button" style={STAFF_PRIMARY_BTN} disabled={saving} onClick={onSave}>
            {saving ? 'Saving…' : 'Save Tables & Hours'}
          </button>
        </div>
      )}

      {!canEdit && (
        <p style={{ margin: 0, fontSize: '13px', padding: '10px 14px', borderRadius: '12px', background: 'rgba(58,90,64,0.08)' }}>
          {readOnlyNotice}
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '16px', alignItems: 'start' }}>
        {/* Left: Table Inventory */}
        <div style={{ background: '#fff', borderRadius: '20px', padding: '18px', border: '1px solid rgba(48,43,40,0.09)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
            <h3 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '26px', fontWeight: 500 }}>
              Table Inventory · {locationName}
            </h3>
            <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--aom-matcha)' }}>
              {activeCount} active {activeCount === 1 ? 'table' : 'tables'} · {totalSeats} seats
            </span>
          </div>

          {!canEdit ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '8px' }}>
              {draftTables.map((t) => (
                <div key={t.id} style={{ padding: '12px', borderRadius: '12px', background: 'var(--aom-cream)' }}>
                  <strong>{t.label}</strong>
                  <div style={{ fontSize: '12.5px', opacity: 0.75, marginTop: '3px' }}>
                    {t.minSeats}–{t.maxSeats} guests · {t.active ? 'Active' : 'Paused'}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gap: '8px' }}>
                {draftTables.map((t, idx) => (
                  <div
                    key={t.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      background: t.active ? 'var(--aom-cream)' : 'rgba(48,43,40,0.06)',
                      opacity: t.active ? 1 : 0.74,
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    <input
                      type="text"
                      aria-label={`Table ${idx + 1} name`}
                      value={t.label}
                      onChange={(e) =>
                        onChangeTables((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row)),
                        )
                      }
                      style={{ ...STAFF_INPUT_STYLE, flex: '1 1 150px', height: '34px' }}
                    />
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px' }}>
                      Min
                      <input
                        type="number"
                        min={1}
                        max={12}
                        aria-label={`${t.label} min seats`}
                        value={t.minSeats}
                        onChange={(e) => {
                          const min = Math.max(1, Math.min(12, Number(e.target.value) || 1));
                          onChangeTables((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, minSeats: min, maxSeats: Math.max(min, row.maxSeats) } : row,
                            ),
                          );
                        }}
                        style={{ ...STAFF_INPUT_STYLE, width: '56px', height: '34px', padding: '0 6px' }}
                      />
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px' }}>
                      Max
                      <input
                        type="number"
                        min={1}
                        max={12}
                        aria-label={`${t.label} max seats`}
                        value={t.maxSeats}
                        onChange={(e) => {
                          const max = Math.max(1, Math.min(12, Number(e.target.value) || 1));
                          onChangeTables((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, maxSeats: Math.max(row.minSeats, max) } : row,
                            ),
                          );
                        }}
                        style={{ ...STAFF_INPUT_STYLE, width: '56px', height: '34px', padding: '0 6px' }}
                      />
                    </label>
                    <button
                      type="button"
                      style={STAFF_PILL_BTN}
                      onClick={() =>
                        onChangeTables((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, active: !row.active } : row)),
                        )
                      }
                    >
                      {t.active ? 'Active' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      style={STAFF_DANGER_BTN}
                      disabled={draftTables.length <= 1}
                      onClick={() =>
                        onChangeTables((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)))
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>

              <form
                onSubmit={onAddTable}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '8px',
                  alignItems: 'center',
                  paddingTop: '8px',
                  borderTop: '1px solid rgba(48,43,40,0.08)',
                }}
              >
                <input
                  type="text"
                  aria-label="New table label"
                  value={newTableLabel}
                  onChange={(e) => onChangeNewTableLabel(e.target.value)}
                  placeholder={tablePlaceholder}
                  style={{ ...STAFF_INPUT_STYLE, flex: '1 1 170px' }}
                />
                <input
                  type="number"
                  min={1}
                  max={12}
                  aria-label="New table minimum seats"
                  value={newTableMin}
                  onChange={(e) => onChangeNewTableMin(Number(e.target.value) || 1)}
                  style={{ ...STAFF_INPUT_STYLE, width: '60px', padding: '0 8px' }}
                />
                <input
                  type="number"
                  min={1}
                  max={12}
                  aria-label="New table maximum seats"
                  value={newTableMax}
                  onChange={(e) => onChangeNewTableMax(Number(e.target.value) || 2)}
                  style={{ ...STAFF_INPUT_STYLE, width: '60px', padding: '0 8px' }}
                />
                <button type="submit" style={STAFF_PILL_BTN}>+ Add Table</button>
              </form>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" style={STAFF_PRIMARY_BTN} disabled={saving} onClick={onSave}>
                  {saving ? 'Saving…' : 'Save Tables & Hours'}
                </button>
              </div>
            </>
          )}
        </div>

        {/* Right: Weekly Reservation Hours + Last-Seating Cutoff + Live Slot Preview */}
        <div style={{ background: '#fff', borderRadius: '20px', padding: '18px', border: '1px solid rgba(48,43,40,0.09)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <h3 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: '26px', fontWeight: 500 }}>
              Weekly Reservation Hours
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: '12.5px', opacity: 0.78, lineHeight: 1.5 }}>
              <strong>Reservation Hours vs. Café Business Hours:</strong> Reservation hours control online table bookings and are separate from café walk-in opening hours (for example, the café may stay open until 6:00 PM for walk-ins while stopping online reservations earlier).
            </p>
          </div>

          <div style={{ padding: '10px 12px', borderRadius: '12px', background: '#F4F7EE', border: '1px solid rgba(58,90,64,0.2)', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div style={{ flex: '1 1 190px' }}>
              <strong style={{ fontSize: '13px', color: '#27402B' }}>
                Stop Accepting Reservations (Last-Seating Cutoff)
              </strong>
              <div style={{ fontSize: '12px', opacity: 0.78, marginTop: '2px' }}>
                Minimum cutoff before reservation closing (alongside 60m / 90m seating duration).
              </div>
            </div>
            {canEdit ? (
              <select
                aria-label="Stop accepting reservations cutoff before reservation close"
                value={draftCutoff}
                onChange={(e) => onChangeCutoff(Number(e.target.value))}
                style={{ ...STAFF_INPUT_STYLE, height: '34px', fontSize: '12.5px' }}
              >
                {CUTOFF_OPTIONS.map((mins) => (
                  <option key={mins} value={mins}>
                    {mins === 0 ? 'Seating duration only (0m extra)' : `${mins} min before reservation close`}
                  </option>
                ))}
              </select>
            ) : (
              <span style={{ fontSize: '12.5px', fontWeight: 600 }}>{draftCutoff} min before close</span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
            {DAY_LABELS.map((dayName, dow) => {
              const win = draftHours[dow];
              const bizWin = businessHours?.[dow];
              const last1to2 = win ? subtractMinutesHm(win.close, Math.max(draftCutoff, 60)) : null;
              const last3to6 = win ? subtractMinutesHm(win.close, Math.max(draftCutoff, 90)) : null;
              return (
                <div key={dayName} style={{ padding: '8px 10px', borderRadius: '10px', background: 'var(--aom-cream)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <strong style={{ width: '90px', fontSize: '13px' }}>{dayName}</strong>
                    {canEdit ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <label style={{ fontSize: '12.5px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <input
                            type="checkbox"
                            checked={Boolean(win)}
                            onChange={(e) =>
                              onChangeHours((prev) => ({
                                ...prev,
                                [dow]: e.target.checked ? { open: '09:00', close: '17:00' } : null,
                              }))
                            }
                          />
                          {win ? 'Accepting' : 'Unavailable'}
                        </label>
                        {win && (
                          <>
                            <input
                              type="time"
                              aria-label={`${dayName} reservation open time`}
                              value={win.open}
                              onChange={(e) =>
                                onChangeHours((prev) => ({ ...prev, [dow]: { ...win, open: e.target.value } }))
                              }
                              style={{ ...STAFF_INPUT_STYLE, height: '32px', padding: '0 8px' }}
                            />
                            <span>–</span>
                            <input
                              type="time"
                              aria-label={`${dayName} reservation close time`}
                              value={win.close}
                              onChange={(e) =>
                                onChangeHours((prev) => ({ ...prev, [dow]: { ...win, close: e.target.value } }))
                              }
                              style={{ ...STAFF_INPUT_STYLE, height: '32px', padding: '0 8px' }}
                            />
                          </>
                        )}
                      </div>
                    ) : (
                      <span style={{ fontSize: '13px' }}>
                        {win ? `${formatHm12(win.open)} – ${formatHm12(win.close)}` : 'Reservations unavailable'}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '11.5px', opacity: 0.7, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '6px' }}>
                    <span>
                      Café walk-in hours: {bizWin ? `${formatHm12(bizWin.open)} – ${formatHm12(bizWin.close)}` : 'Same as reservation hours'}
                    </span>
                    {win && last1to2 && last3to6 ? (
                      <span>Last start: {last1to2} (1–2p) · {last3to6} (3–6p)</span>
                    ) : (
                      <span>No online reservations accepted</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {canEdit && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" style={STAFF_PRIMARY_BTN} disabled={saving} onClick={onSave}>
                {saving ? 'Saving…' : 'Save Tables & Hours'}
              </button>
            </div>
          )}

          {availability && (
            <div style={{ paddingTop: '10px', borderTop: '1px solid rgba(48,43,40,0.1)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <strong style={{ fontSize: '12px', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--aom-matcha)' }}>
                  Live Customer Booking Slots ({availabilityPartySize}p · {availability.date})
                </strong>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                  {previewDate && onChangePreviewDate && (
                    <input
                      type="date"
                      aria-label="Preview availability date"
                      value={previewDate}
                      onChange={(e) => onChangePreviewDate(e.target.value)}
                      style={{ ...STAFF_INPUT_STYLE, height: '30px', fontSize: '12px' }}
                    />
                  )}
                  {[2, 4, 6].map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => onChangeAvailabilityPartySize(sz)}
                      style={{
                        height: '28px',
                        padding: '0 10px',
                        borderRadius: '999px',
                        border: '1px solid rgba(48,43,40,0.2)',
                        background: availabilityPartySize === sz ? 'var(--aom-matcha)' : '#fff',
                        color: availabilityPartySize === sz ? 'var(--aom-cream)' : 'var(--aom-ink)',
                        cursor: 'pointer',
                        fontSize: '11.5px',
                        fontWeight: 500,
                      }}
                    >
                      {sz}p
                    </button>
                  ))}
                </div>
              </div>
              {availability.schedule?.policyNote && (
                <p style={{ margin: 0, fontSize: '12px', opacity: 0.76, lineHeight: 1.45 }}>
                  {availability.schedule.policyNote}
                </p>
              )}
              {availability.closed ? (
                <p style={{ margin: 0, fontSize: '13px', color: '#8E2936', fontWeight: 500 }}>
                  {availability.closedReason ?? 'Reservations unavailable on this date.'}
                </p>
              ) : availability.slots.length === 0 ? (
                <p style={{ margin: 0, fontSize: '13px', opacity: 0.72 }}>
                  No bookable slots remain for this date/party size under the saved hours &amp; cutoff.
                </p>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {availability.slots.map((sl) => (
                    <span
                      key={sl.startsAt}
                      style={{
                        padding: '4px 9px',
                        borderRadius: '999px',
                        fontSize: '12px',
                        background: sl.available ? '#DDE5C9' : 'rgba(48,43,40,0.08)',
                        color: sl.available ? '#27402B' : 'var(--aom-ink)',
                        opacity: sl.available ? 1 : 0.55,
                      }}
                    >
                      {sl.localTime} ({sl.remainingTables})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

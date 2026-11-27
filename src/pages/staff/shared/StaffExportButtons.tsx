import { STAFF_PILL_BTN } from './staffFormat';

interface StaffExportButtonsProps {
  canExport: boolean;
  csvLabel?: string;
  xlsxLabel?: string;
  jsonLabel?: string;
  csvHref?: string;
  jsonHref?: string;
  onExportCsv?: () => void;
  onExportXlsx?: () => void;
  onExportJson?: () => void;
  disabled?: boolean;
  xlsxBusy?: boolean;
}

/**
 * Shared Owner-only (`exportData`) CSV / Excel (.xlsx) / JSON export button bar.
 * Renders nothing for unauthorized roles so Private Dev and Public Demo share exact gating.
 */
export function StaffExportButtons({
  canExport,
  csvLabel = 'Export CSV',
  xlsxLabel = 'Export Excel (.xlsx)',
  jsonLabel = 'Export JSON',
  csvHref,
  jsonHref,
  onExportCsv,
  onExportXlsx,
  onExportJson,
  disabled = false,
  xlsxBusy = false,
}: StaffExportButtonsProps) {
  if (!canExport) return null;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
      {csvHref ? (
        <a
          href={csvHref}
          style={{ ...STAFF_PILL_BTN, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
        >
          {csvLabel}
        </a>
      ) : onExportCsv ? (
        <button type="button" style={STAFF_PILL_BTN} disabled={disabled} onClick={onExportCsv}>
          {csvLabel}
        </button>
      ) : null}

      {onExportXlsx && (
        <button
          type="button"
          style={STAFF_PILL_BTN}
          disabled={disabled || xlsxBusy}
          onClick={onExportXlsx}
        >
          {xlsxBusy ? 'Preparing Excel…' : xlsxLabel}
        </button>
      )}

      {jsonHref ? (
        <a
          href={jsonHref}
          style={{ ...STAFF_PILL_BTN, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
        >
          {jsonLabel}
        </a>
      ) : onExportJson ? (
        <button type="button" style={STAFF_PILL_BTN} disabled={disabled} onClick={onExportJson}>
          {jsonLabel}
        </button>
      ) : null}
    </div>
  );
}

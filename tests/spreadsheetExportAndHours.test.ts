import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCsvContent,
  buildXlsxBytes,
  sanitizeSpreadsheetString,
} from '../src/lib/spreadsheetExport';
import {
  buildMenuExportSheet,
  buildOrderExportSheet,
  buildReservationExportSheet,
  buildSalesExportSheets,
} from '../src/lib/staffReportExports';
import { resetDemoModeForTest, setPublicDemoMode } from '../src/store/demoMode';
import {
  computeDemoReservationAvailability,
  demoStaffSandboxStore,
  enterOwnerDemo,
  recordDemoExportAudit,
  resetDemoStaffSandbox,
  saveDemoLocationSettings,
  switchDemoRole,
} from '../src/store/demoStaffSandbox';
import { buildShowcaseReservations } from '../src/data/demoStaffData';
import { createWorker } from '../worker';
import { createSqliteDurableObjectNamespace, devEnv } from './worker/helpers';

/** Minimal ZIP reader to assert buildXlsxBytes produces a standards-compliant OOXML ZIP archive. */
function parseStoredZipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map<string, string>();
  let pos = 0;
  while (pos + 30 <= bytes.length) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const compMethod = view.getUint16(pos + 8, true);
    expect(compMethod).toBe(0);
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = decoder.decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    const content = decoder.decode(bytes.subarray(dataStart, dataStart + compSize));
    files.set(name, content);
    pos = dataStart + compSize;
  }
  return files;
}

function createMemoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear() {
      m.clear();
    },
    getItem(k: string) {
      return m.has(k) ? m.get(k)! : null;
    },
    key(i: number) {
      return [...m.keys()][i] ?? null;
    },
    removeItem(k: string) {
      m.delete(k);
    },
    setItem(k: string, v: string) {
      m.set(k, String(v));
    },
  };
}

describe('CSV & Real OOXML Excel (.xlsx) Export + Formula Injection Protection', () => {
  it('neutralizes spreadsheet formula injection in CSV and XLSX outputs', () => {
    expect(sanitizeSpreadsheetString('=CMD()')).toBe("'=CMD()");
    expect(sanitizeSpreadsheetString('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(sanitizeSpreadsheetString('-1+1')).toBe("'-1+1");
    expect(sanitizeSpreadsheetString('@HYPERLINK("http://evil")')).toBe('\'@HYPERLINK("http://evil")');
    expect(sanitizeSpreadsheetString('Normal Guest')).toBe('Normal Guest');

    const csv = buildCsvContent(
      ['Guest', 'Party Size', 'Notes'],
      [['=1+1', 4, '+Alert("xss"), "quoted"']],
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"\'=1+1",4,"\'\+Alert(""xss""), ""quoted"""'.replace('\\+', '+'));

    const xlsx = buildXlsxBytes([
      {
        name: 'Reservations',
        headers: ['Reference', 'Guest', 'Party Size'],
        rows: [['RES-1', '=HYPERLINK("https://evil.example")', 4]],
      },
    ]);
    // Verify PKZIP local header signature & EOCD signature
    expect(xlsx[0]).toBe(0x50); // P
    expect(xlsx[1]).toBe(0x4b); // K
    expect(xlsx[2]).toBe(0x03);
    expect(xlsx[3]).toBe(0x04);

    const entries = parseStoredZipEntries(xlsx);
    expect(entries.has('[Content_Types].xml')).toBe(true);
    expect(entries.has('_rels/.rels')).toBe(true);
    expect(entries.has('xl/workbook.xml')).toBe(true);
    expect(entries.has('xl/_rels/workbook.xml.rels')).toBe(true);
    expect(entries.has('xl/styles.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);

    const sheetXml = entries.get('xl/worksheets/sheet1.xml')!;
    expect(sheetXml).toContain('&apos;=HYPERLINK');
    expect(sheetXml).toContain('<v>4</v>');
  });

  it('generates structured multi-sheet Excel workbooks for Reservations, Orders, Menu, and Sales', () => {
    const bookings = buildShowcaseReservations('2026-11-26');
    const resSheet = buildReservationExportSheet([...bookings.blush, ...bookings.greenhouse]);
    expect(resSheet.headers).toContain('Reference');
    expect(resSheet.headers).toContain('Location');
    expect(resSheet.rows.length).toBeGreaterThanOrEqual(8);

    const salesSheets = buildSalesExportSheets({
      environmentLabel: 'Portfolio Demo',
      generatedAt: '2026-11-26T15:00:00.000Z',
      grossCollectedCents: 6224,
      refundsTotalCents: 1488,
      netCollectedCents: 4736,
      taxCollectedCents: 474,
      paidOrderCount: 4,
      unpaidOrderCount: 1,
      itemSales: [{ name: 'Strawberry Cloud Matcha', quantitySold: 2, grossCents: 1400 }],
      recentRefunds: [{ id: 'DEMO_REF_1', orderNo: 'AOM-DEMO-101', amountCents: 1488, status: 'DEMO_COMPLETED' }],
    });
    expect(salesSheets.map((s) => s.name)).toEqual(['Sales Summary', 'Item Sales', 'Refunds']);
    const entries = parseStoredZipEntries(buildXlsxBytes(salesSheets));
    expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet2.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet3.xml')).toBe(true);

    const menuSheet = buildMenuExportSheet([
      { id: 'strawberry-cloud', name: 'Strawberry Cloud Matcha', category: 'Drinks', available: false, priceCents: 750, defaultPriceCents: 700 },
    ]);
    expect(menuSheet.rows[0][3]).toBe('Sold Out');

    const orderSheet = buildOrderExportSheet([]);
    expect(orderSheet.headers).toContain('Order No');
    expect(orderSheet.headers).toContain('Payment Verified');
  });
});

describe('Owner Demo Reservation Hours, Cutoff, Export RBAC & Live Demo Availability', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { sessionStorage: createMemoryStorage() });
    resetDemoModeForTest();
    resetDemoStaffSandbox(false);
  });

  afterEach(() => {
    resetDemoModeForTest();
    vi.unstubAllGlobals();
  });

  it('persists reservation hours + last-seating cutoff in demo mode and updates live customer slots', () => {
    setPublicDemoMode(true);
    // Use a fixed future Monday (2026-11-30 is Monday, dow = 1) with simulated "now" on Sunday 2026-11-29
    const now = new Date('2026-11-29T16:00:00.000Z');
    const nowMs = now.getTime();
    resetDemoStaffSandbox(true, nowMs);
    enterOwnerDemo('owner', nowMs);
    const monday = '2026-11-30';

    const before = computeDemoReservationAvailability('blush', monday, 2, now)!;
    expect(before.closed).toBe(false);
    // Default Blush Monday reservation hours 09:00–17:00, cutoff 60m -> last start 4:00 PM
    expect(before.slots[before.slots.length - 1].localTime).toBe('4:00 PM');

    // Update Monday reservation hours to 10:00–15:00 and cutoff to 120m -> last start 1:00 PM
    const st = demoStaffSandboxStore.get();
    const updatedHours = { ...st.hoursByLoc.blush, 1: { open: '10:00', close: '15:00' } };
    const saved = saveDemoLocationSettings('blush', st.tablesByLoc.blush, updatedHours, 120, nowMs);
    expect(saved.ok).toBe(true);

    const after = computeDemoReservationAvailability('blush', monday, 2, now)!;
    expect(after.closed).toBe(false);
    expect(after.slots[0].localTime).toBe('10:00 AM');
    expect(after.slots[after.slots.length - 1].localTime).toBe('1:00 PM');

    // Mark Monday unavailable (null) -> customer availability reports closed!
    const closedHours = { ...updatedHours, 1: null };
    expect(saveDemoLocationSettings('blush', st.tablesByLoc.blush, closedHours, 120, nowMs).ok).toBe(true);
    const closedAvail = computeDemoReservationAvailability('blush', monday, 2, now)!;
    expect(closedAvail.closed).toBe(true);

    // When PUBLIC_DEMO_MODE is false, demo availability MUST return null
    setPublicDemoMode(false);
    expect(computeDemoReservationAvailability('blush', monday, 2, now)).toBeNull();
  });

  it('restricts demo export audit to Owner only (blocks Manager, Shift Lead, Host, Barista)', () => {
    enterOwnerDemo('owner');
    expect(recordDemoExportAudit('reservations', 'xlsx', 6).ok).toBe(true);

    for (const r of ['manager', 'shift_lead', 'host', 'barista'] as const) {
      switchDemoRole(r);
      expect(recordDemoExportAudit('reservations', 'csv', 6).ok).toBe(false);
    }
  });
});

describe('Private Dev Backend: Last-Seating Cutoff Persistence & Filtered Export', () => {
  it('persists lastSeatingMinutesBeforeClose in SQLite DO, updates /availability, and filters /export', async () => {
    const ledger = await createSqliteDurableObjectNamespace();
    const env = devEnv({
      EMAIL_MODE: 'sandbox_sink',
      STAFF_API_TOKEN: 'test-staff-owner-token',
      RESERVATION_LEDGER: ledger,
    });
    const worker = createWorker();
    const authHeaders = { Authorization: 'Bearer test-staff-owner-token' };
    const nowHeader = { 'X-Debug-Now': '2026-11-29T16:00:00.000Z' };

    // 1. Update Blush Monday hours to 10:00–16:00 and cutoff to 120 min (last start 2:00 PM)
    const patchRes = await worker.fetch(
      new Request('http://127.0.0.1:8787/api/staff/reservations/blush/settings', {
        method: 'PATCH',
        headers: { ...authHeaders, ...nowHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weeklyHours: {
            0: { open: '09:00', close: '18:00' },
            1: { open: '10:00', close: '16:00' },
            2: { open: '09:00', close: '17:00' },
            3: { open: '09:00', close: '17:00' },
            4: { open: '09:00', close: '17:00' },
            5: { open: '09:00', close: '17:00' },
            6: { open: '09:00', close: '18:00' },
          },
          lastSeatingMinutesBeforeClose: 120,
        }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as any;
    expect(patchJson.lastSeatingMinutesBeforeClose).toBe(120);
    expect(patchJson.businessHours['1']).toEqual({ open: '07:00', close: '18:00' });

    // 2. Verify customer availability reflects new hours & 120m cutoff (10:00 AM .. 2:00 PM)
    const availRes = await worker.fetch(
      new Request(
        'http://127.0.0.1:8787/api/reservations/availability?locationId=blush&date=2026-11-30&partySize=2',
        { headers: nowHeader },
      ),
      env,
    );
    expect(availRes.status).toBe(200);
    const availJson = (await availRes.json()) as any;
    expect(availJson.closed).toBe(false);
    expect(availJson.slots[0].localTime).toBe('10:00 AM');
    expect(availJson.slots[availJson.slots.length - 1].localTime).toBe('2:00 PM');

    // 3. Book a reservation on Monday & verify filtered export CSV + JSON + locationId=all
    const bookRes = await worker.fetch(
      new Request('http://127.0.0.1:8787/api/reservations', {
        method: 'POST',
        headers: { ...nowHeader, 'Content-Type': 'application/json', 'Idempotency-Key': 'exp-test-1' },
        body: JSON.stringify({
          locationId: 'blush',
          date: '2026-11-30',
          startsAt: availJson.slots[0].startsAt,
          partySize: 2,
          guestName: '=Formula Guest',
          guestEmail: 'guest@example.invalid',
          guestPhone: '4695550199',
        }),
      }),
      env,
    );
    expect(bookRes.status).toBe(201);

    const exportCsv = await worker.fetch(
      new Request(
        'http://127.0.0.1:8787/api/staff/reservations/export?locationId=all&date=2026-11-30&status=confirmed&format=csv',
        { headers: { ...authHeaders, ...nowHeader } },
      ),
      env,
    );
    expect(exportCsv.status).toBe(200);
    const csvText = await exportCsv.text();
    expect(csvText).toContain('"\'=Formula Guest"');
    expect(csvText).toContain('The Blush House');

    // Filtered out when querying a different status
    const exportEmpty = await worker.fetch(
      new Request(
        'http://127.0.0.1:8787/api/staff/reservations/export?locationId=blush&date=2026-11-30&status=cancelled&format=json',
        { headers: { ...authHeaders, ...nowHeader } },
      ),
      env,
    );
    expect(exportEmpty.status).toBe(200);
    const emptyJson = (await exportEmpty.json()) as any;
    expect(emptyJson.reservationCount).toBe(0);
  });
});

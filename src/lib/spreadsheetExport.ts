/**
 * Structured CSV & Real OOXML Excel (.xlsx) Export Utility with Formula Injection Protection.
 *
 * Security & Compatibility:
 *   - Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) on every string cell
 *     in BOTH CSV and XLSX outputs so untrusted guest names/notes can never execute Excel formulas.
 *   - Generates a genuine ECMA-376 OOXML `.xlsx` ZIP workbook (multiple worksheets, bold header row,
 *     auto-sized column widths, proper numeric vs inline-string cells, valid CRC-32 ZIP headers)
 *     that opens cleanly in Microsoft Excel, LibreOffice Calc, Google Sheets, and Apple Numbers.
 *   - Zero third-party runtime dependencies; works identically in browser and Node/Vitest.
 */

export type ExportCellValue = string | number | boolean | null | undefined;

export interface ExportSheet {
  /** Worksheet tab name (sanitized to <= 31 chars, Excel-safe). */
  name: string;
  headers: readonly string[];
  rows: readonly (readonly ExportCellValue[])[];
}

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

/**
 * Neutralizes potential spreadsheet formula injection while preserving plain numeric values.
 */
export function sanitizeSpreadsheetString(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  return FORMULA_TRIGGER_RE.test(raw) ? `'${raw}` : raw;
}

/** Formats a single cell safely for RFC-4180 CSV output. */
export function csvEscapeCell(value: ExportCellValue): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '""';
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  const safe = sanitizeSpreadsheetString(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Builds a UTF-8 BOM-prefixed RFC-4180 CSV string with formula-injection protection. */
export function buildCsvContent(
  headers: readonly string[],
  rows: readonly (readonly ExportCellValue[])[],
): string {
  const headerLine = headers.map((h) => csvEscapeCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => csvEscapeCell(cell)).join(','));
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

/* ------------------------------------------------------------------ */
/* Minimal Standards-Compliant ZIP + OOXML (.xlsx) Builder            */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const utf8Encoder = new TextEncoder();

function encodeUtf8(str: string): Uint8Array {
  return utf8Encoder.encode(str);
}

interface ZipEntry {
  path: string;
  data: Uint8Array;
}

function createZipBytes(entries: readonly ZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encodeUtf8(entry.path);
    const data = entry.data;
    const crc = crc32(data);
    const size = data.length;

    // Local File Header (30 bytes + filename)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose flag: UTF-8 filename
    lv.setUint16(8, 0, true); // Compression method: 0 (store)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x5421, true); // Mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    // Central Directory Header (46 bytes + filename)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Store
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true); // Relative offset of local header
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + size;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // Strip illegal XML 1.0 control chars except \t, \n, \r
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function colIndexToLetter(zeroBased: number): string {
  let n = zeroBased + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function sanitizeSheetName(raw: string, fallbackIndex: number): string {
  const cleaned = raw.replace(/[\\/*?:[\]]/g, ' ').trim().slice(0, 31);
  return cleaned || `Sheet${fallbackIndex}`;
}

function buildWorksheetXml(sheet: ExportSheet): string {
  const colWidths = sheet.headers.map((h) => Math.max(10, h.length + 3));
  for (const row of sheet.rows) {
    row.forEach((cell, idx) => {
      if (idx < colWidths.length && cell !== null && cell !== undefined) {
        const len = String(cell).length + 2;
        if (len > colWidths[idx]) colWidths[idx] = Math.min(48, len);
      }
    });
  }

  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const headerCells = sheet.headers
    .map((h, i) => {
      const ref = `${colIndexToLetter(i)}1`;
      const safe = xmlEscape(sanitizeSpreadsheetString(h));
      return `<c r="${ref}" t="inlineStr" s="1"><is><t>${safe}</t></is></c>`;
    })
    .join('');

  const bodyRows = sheet.rows
    .map((row, rowIdx) => {
      const excelRow = rowIdx + 2;
      const cells = row
        .map((cell, colIdx) => {
          const ref = `${colIndexToLetter(colIdx)}${excelRow}`;
          if (cell === null || cell === undefined || cell === '') {
            return `<c r="${ref}" t="inlineStr"><is><t></t></is></c>`;
          }
          if (typeof cell === 'number' && Number.isFinite(cell)) {
            return `<c r="${ref}" t="n"><v>${cell}</v></c>`;
          }
          const strVal = typeof cell === 'boolean' ? (cell ? 'Yes' : 'No') : sanitizeSpreadsheetString(cell);
          const escaped = xmlEscape(strVal);
          const preserve = /^\s|\s$/.test(strVal) ? ' xml:space="preserve"' : '';
          return `<c r="${ref}" t="inlineStr"><is><t${preserve}>${escaped}</t></is></c>`;
        })
        .join('');
      return `<row r="${excelRow}">${cells}</row>`;
    })
    .join('');

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<cols>${colsXml}</cols>` +
    `<sheetData><row r="1">${headerCells}</row>${bodyRows}</sheetData>` +
    `</worksheet>`
  );
}

/**
 * Generates a genuine OOXML `.xlsx` Excel workbook (`Uint8Array`) containing one or more worksheets.
 */
export function buildXlsxBytes(sheets: readonly ExportSheet[]): Uint8Array {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Sheet1', headers: [], rows: [] }];
  const usedNames = new Set<string>();
  const normalized = safeSheets.map((s, idx) => {
    let base = sanitizeSheetName(s.name, idx + 1);
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${base.slice(0, 28)} ${suffix++}`;
    }
    usedNames.add(candidate.toLowerCase());
    return { ...s, name: candidate };
  });

  const sheetOverrides = normalized
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    sheetOverrides +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookSheetsXml = normalized
    .map(
      (s, i) =>
        `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join('');

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${workbookSheetsXml}</sheets>` +
    `</workbook>`;

  const wbRelsEntries = normalized
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join('');

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    wbRelsEntries +
    `<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  // Minimal clean styles: style 0 = default body, style 1 = bold matcha-tinted header
  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FF27402B"/><name val="Calibri"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFDDE5C9"/><bgColor indexed="64"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
    `</cellXfs>` +
    `</styleSheet>`;

  const entries: ZipEntry[] = [
    { path: '[Content_Types].xml', data: encodeUtf8(contentTypesXml) },
    { path: '_rels/.rels', data: encodeUtf8(rootRelsXml) },
    { path: 'xl/workbook.xml', data: encodeUtf8(workbookXml) },
    { path: 'xl/_rels/workbook.xml.rels', data: encodeUtf8(workbookRelsXml) },
    { path: 'xl/styles.xml', data: encodeUtf8(stylesXml) },
    ...normalized.map((s, i) => ({
      path: `xl/worksheets/sheet${i + 1}.xml`,
      data: encodeUtf8(buildWorksheetXml(s)),
    })),
  ];

  return createZipBytes(entries);
}

/* ------------------------------------------------------------------ */
/* Browser Download Helpers                                           */
/* ------------------------------------------------------------------ */

function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsvFile(
  filename: string,
  headers: readonly string[],
  rows: readonly (readonly ExportCellValue[])[],
): void {
  const safeName = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  const csv = buildCsvContent(headers, rows);
  triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), safeName);
}

export function downloadXlsxFile(filename: string, sheets: readonly ExportSheet[]): void {
  const safeName = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  const bytes = buildXlsxBytes(sheets);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  triggerBlobDownload(
    new Blob([copy.buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    safeName,
  );
}

export function downloadJsonFile(filename: string, payload: unknown): void {
  const safeName = filename.endsWith('.json') ? filename : `${filename}.json`;
  const text = JSON.stringify(payload, null, 2);
  triggerBlobDownload(new Blob([text], { type: 'application/json;charset=utf-8' }), safeName);
}

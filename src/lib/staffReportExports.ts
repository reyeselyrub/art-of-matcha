/**
 * Shared structured dataset formatters for Art of Matcha Owner Dashboard reports.
 *
 * Used identically by:
 *   - Protected Private Development / Production Dashboard (authorized real Square / SQLite DO data)
 *   - Isolated Public Owner Demo (fictional sample data only)
 *
 * Keeps CSV and Excel (.xlsx) column schemas organized, human-readable, and consistent.
 */

import type { ReservationRecord } from '../../worker/reservations/types';
import type { StaffOrderSummary } from '../../worker/staff/operationsService';
import type { ExportCellValue, ExportSheet } from './spreadsheetExport';

function dollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function buildReservationExportSheet(
  reservations: readonly ReservationRecord[],
  sheetName = 'Reservations',
): ExportSheet {
  const headers = [
    'Reference',
    'Date',
    'Time',
    'Timezone',
    'Location',
    'Table',
    'Party Size',
    'Duration (min)',
    'Status',
    'Guest Name',
    'Guest Email',
    'Guest Phone',
    'Special Requests',
    'Created At',
    'Cancelled At',
  ];
  const rows: ExportCellValue[][] = reservations.map((r) => [
    r.reference,
    r.date,
    r.localTime,
    r.timezone,
    r.locationName || r.locationId,
    r.tableLabel,
    r.partySize,
    r.durationMinutes,
    r.status,
    r.guestName,
    r.guestEmail,
    r.guestPhone,
    r.specialRequests ?? '',
    r.createdAt,
    r.cancelledAt ?? '',
  ]);
  return { name: sheetName, headers, rows };
}

export function buildOrderExportSheet(
  orders: readonly StaffOrderSummary[],
  sheetName = 'Pickup Orders',
): ExportSheet {
  const headers = [
    'Order No',
    'Date Placed',
    'Time Placed',
    'Timezone',
    'Pickup Date & Time',
    'Location',
    'Customer Name',
    'Status',
    'Payment Verified',
    'Items',
    'Subtotal (USD)',
    'Tax (USD)',
    'Total (USD)',
    'Refunded (USD)',
    'Refund Status',
  ];
  const rows: ExportCellValue[][] = orders.map((o) => {
    const itemsText = o.lines
      .map((l) => {
        const mods = l.modifiers.length > 0 ? ` (${l.modifiers.join(', ')})` : '';
        const note = l.note ? ` [Note: ${l.note}]` : '';
        return `${l.quantity}x ${l.name}${mods}${note}`;
      })
      .join('; ');
    return [
      o.orderNo,
      o.placedDate,
      o.placedTime,
      o.timezone,
      o.pickupDateTime,
      o.pickupLocation,
      o.customerName,
      o.status,
      o.paymentVerified ? 'Verified' : 'Unpaid',
      itemsText,
      Number(dollars(o.subtotalCents)),
      Number(dollars(o.taxCents)),
      Number(dollars(o.totalCents)),
      Number(dollars(o.refundedCents)),
      o.refundStatus,
    ];
  });
  return { name: sheetName, headers, rows };
}

export interface ExportableMenuRow {
  id: string;
  name: string;
  category?: string;
  available: boolean;
  priceCents: number;
  defaultPriceCents?: number;
  note?: string;
}

export function buildMenuExportSheet(
  items: readonly ExportableMenuRow[],
  sheetName = 'Menu & Availability',
): ExportSheet {
  const headers = [
    'Product ID',
    'Name',
    'Category',
    'Availability',
    'Current Price (USD)',
    'Default Price (USD)',
    'Notes / Catalog Ref',
  ];
  const rows: ExportCellValue[][] = items.map((it) => [
    it.id,
    it.name,
    it.category ?? '',
    it.available ? 'Available' : 'Sold Out',
    Number(dollars(it.priceCents)),
    it.defaultPriceCents !== undefined ? Number(dollars(it.defaultPriceCents)) : '',
    it.note ?? '',
  ]);
  return { name: sheetName, headers, rows };
}

export interface ExportableSalesDataset {
  environmentLabel: string;
  generatedAt: string;
  grossCollectedCents: number;
  refundsTotalCents: number;
  netCollectedCents: number;
  taxCollectedCents: number;
  tipsCollectedCents?: number;
  discountsTotalCents?: number;
  paidOrderCount: number;
  unpaidOrderCount: number;
  canceledOrderCount?: number;
  itemSales: readonly { name: string; quantitySold: number; grossCents: number }[];
  recentRefunds: readonly {
    id: string;
    orderNo?: string;
    customerName?: string;
    amountCents: number;
    status: string;
    reason?: string;
    createdAt?: string;
  }[];
  recentPayments?: readonly {
    id: string;
    amountCents: number;
    refundedCents: number;
    status: string;
    cardSummary?: string;
    referenceId?: string;
    createdAt?: string;
  }[];
}

export function buildSalesExportSheets(data: ExportableSalesDataset): ExportSheet[] {
  const summarySheet: ExportSheet = {
    name: 'Sales Summary',
    headers: ['Metric', 'Value'],
    rows: [
      ['Environment', data.environmentLabel],
      ['Generated At', data.generatedAt],
      ['Gross Collected (USD)', Number(dollars(data.grossCollectedCents))],
      ['Refunds Issued (USD)', Number(dollars(data.refundsTotalCents))],
      ['Net Collected (USD)', Number(dollars(data.netCollectedCents))],
      ['Sales Tax Collected (USD)', Number(dollars(data.taxCollectedCents))],
      ...(data.tipsCollectedCents !== undefined
        ? [['Tips Collected (USD)', Number(dollars(data.tipsCollectedCents))] as ExportCellValue[]]
        : []),
      ...(data.discountsTotalCents !== undefined
        ? [['Discounts Total (USD)', Number(dollars(data.discountsTotalCents))] as ExportCellValue[]]
        : []),
      ['Paid Orders', data.paidOrderCount],
      ['Unpaid Orders', data.unpaidOrderCount],
      ...(data.canceledOrderCount !== undefined
        ? [['Canceled Orders', data.canceledOrderCount] as ExportCellValue[]]
        : []),
    ],
  };

  const itemsSheet: ExportSheet = {
    name: 'Item Sales',
    headers: ['Item Name', 'Quantity Sold', 'Gross Sales (USD)'],
    rows: data.itemSales.map((it) => [it.name, it.quantitySold, Number(dollars(it.grossCents))]),
  };

  const refundsSheet: ExportSheet = {
    name: 'Refunds',
    headers: ['Refund ID', 'Order No', 'Customer', 'Amount (USD)', 'Status', 'Reason', 'Created At'],
    rows: data.recentRefunds.map((r) => [
      r.id,
      r.orderNo ?? '',
      r.customerName ?? '',
      Number(dollars(r.amountCents)),
      r.status,
      r.reason ?? '',
      r.createdAt ?? '',
    ]),
  };

  const sheets: ExportSheet[] = [summarySheet, itemsSheet, refundsSheet];

  if (data.recentPayments && data.recentPayments.length > 0) {
    sheets.push({
      name: 'Payments',
      headers: ['Payment ID', 'Order Ref', 'Amount (USD)', 'Refunded (USD)', 'Status', 'Card', 'Created At'],
      rows: data.recentPayments.map((p) => [
        p.id,
        p.referenceId ?? '',
        Number(dollars(p.amountCents)),
        Number(dollars(p.refundedCents)),
        p.status,
        p.cardSummary ?? '',
        p.createdAt ?? '',
      ]),
    });
  }

  return sheets;
}

export function buildSalesCsvRows(data: ExportableSalesDataset): {
  headers: string[];
  rows: ExportCellValue[][];
} {
  const headers = ['Section', 'Item / Metric', 'Count / Qty', 'Amount (USD)', 'Status / Notes'];
  const rows: ExportCellValue[][] = [
    ['Summary', 'Environment', '', '', data.environmentLabel],
    ['Summary', 'Gross Collected', data.paidOrderCount, Number(dollars(data.grossCollectedCents)), 'Paid orders'],
    ['Summary', 'Refunds Issued', data.recentRefunds.length, Number(dollars(data.refundsTotalCents)), 'Refund total'],
    ['Summary', 'Net Collected', '', Number(dollars(data.netCollectedCents)), 'Gross minus refunds'],
    ['Summary', 'Sales Tax', '', Number(dollars(data.taxCollectedCents)), ''],
  ];
  for (const it of data.itemSales) {
    rows.push(['Item Sales', it.name, it.quantitySold, Number(dollars(it.grossCents)), '']);
  }
  for (const r of data.recentRefunds) {
    rows.push([
      'Refund',
      r.orderNo ? `${r.orderNo} (${r.id})` : r.id,
      1,
      Number(dollars(r.amountCents)),
      `${r.status}${r.reason ? ` — ${r.reason}` : ''}`,
    ]);
  }
  return { headers, rows };
}

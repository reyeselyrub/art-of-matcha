import type { SandboxEmailPreview } from '../../worker/notifications/sandboxEmailLog';
import type {
  StaffCatalogItemSummary,
  StaffOrderAppStatus,
  StaffOrdersListResponse,
  StaffOrderSummary,
  StaffOrderTargetStatus,
  StaffSalesReportResponse,
} from '../../worker/staff/operationsService';
import { StaffApiError } from './staffReservationService';

export type {
  SandboxEmailPreview,
  StaffCatalogItemSummary,
  StaffOrderAppStatus,
  StaffOrdersListResponse,
  StaffOrderSummary,
  StaffOrderTargetStatus,
  StaffSalesReportResponse,
};

async function staffOpsCall<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { code?: string; message?: string; devPreviewAvailable?: boolean } })
    | null;
  if (!res.ok || !body) {
    throw new StaffApiError(
      res.status,
      body?.error?.code ?? 'staff_ops_error',
      body?.error?.message ?? `Request failed (HTTP ${res.status}).`,
      Boolean(body?.error?.devPreviewAvailable),
    );
  }
  return body;
}

export const fetchStaffOrders = (limit = 30) =>
  staffOpsCall<StaffOrdersListResponse>(`/api/staff/orders?limit=${limit}`);

export const updateStaffOrderStatus = (
  orderNo: string,
  status: StaffOrderTargetStatus,
  expectedVersion?: number,
) =>
  staffOpsCall<{
    ok: true;
    orderNo: string;
    squareOrderId: string;
    status: StaffOrderAppStatus;
    version: number;
    replayed: boolean;
  }>(`/api/staff/orders/${encodeURIComponent(orderNo)}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(expectedVersion !== undefined ? { expectedVersion } : {}) }),
  });

export const refundStaffOrderApi = (orderNo: string, reason?: string) =>
  staffOpsCall<{
    ok: true;
    orderNo: string;
    squareOrderId: string;
    paymentId: string;
    refund: { id: string; status?: string; amount_money: { amount: number; currency: string } };
  }>(`/api/staff/orders/${encodeURIComponent(orderNo)}/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(reason ? { reason } : {}) }),
  });

export const fetchStaffSalesReport = () =>
  staffOpsCall<StaffSalesReportResponse>('/api/staff/sales');

export const fetchStaffCatalog = () =>
  staffOpsCall<{
    ok: true;
    environment: 'sandbox' | 'production';
    locationId: string;
    items: StaffCatalogItemSummary[];
  }>('/api/staff/catalog');

export const updateStaffCatalogItemApi = (
  pid: string,
  patch: { priceCents?: number; available?: boolean },
) =>
  staffOpsCall<{ ok: true; item: StaffCatalogItemSummary }>(
    `/api/staff/catalog/${encodeURIComponent(pid)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );

export const fetchStaffEmailPreviews = () =>
  staffOpsCall<{
    ok: true;
    emailMode: string;
    environment: string;
    previews: SandboxEmailPreview[];
  }>('/api/staff/emails');

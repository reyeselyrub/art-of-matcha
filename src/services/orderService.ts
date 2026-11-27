import type { QuoteLineRequest } from '../../worker/catalog/types';
import type {
  CheckoutSessionResponse,
  CreateCheckoutRequest,
  CustomerOrderConfirmation,
  PaymentAttemptStatus,
} from '../../worker/checkout/types';
import type { OrderNotificationSummary } from '../../worker/notifications/types';
import type {
  CreatedOrder,
  CreateOrderRequest,
  OrderLifecycleState,
  PickupAvailability,
  PickupInput,
} from '../../worker/orders/types';
import type { PublicOrderStatus } from '../../worker/orders/service';
import { STORAGE_KEYS } from '../config/site';
import { formatPrice, type Totals } from '../domain/money';
import { readJSON, removeKey, session, writeJSON } from '../lib/storage';
import type { CartLine, ResolvedLine } from '../store/cart';
import { toQuoteLines } from './menuService';

export type {
  CheckoutSessionResponse,
  CreateCheckoutRequest,
  CreatedOrder,
  CreateOrderRequest,
  CustomerOrderConfirmation,
  OrderLifecycleState,
  PaymentAttemptStatus,
  PickupAvailability,
  PickupInput,
  PublicOrderStatus,
};

/**
 * Order submission boundary. The UI only talks to `OrderService`, so the real backend /
 * Square-hosted payment page (Phase 3) can replace the mock once the business owner approves
 * live pricing and pickup hours without touching components. No payment data is ever collected here.
 */

export interface CustomerDetails {
  name: string;
  email: string;
  phone: string;
  time: string;
  notes: string;
}

export interface OrderItem {
  qty: number;
  name: string;
  opts: string;
  lineStr: string;
}

export interface Order {
  no: string;
  /** first name, for the thank-you line */
  name: string;
  /** pickup time as shown in the confirmation sentence */
  time: string;
  items: OrderItem[];
  totalStr: string;
  createdAt: string;
  /** Phase 3 Square-hosted checkout & verification fields (optional for demo orders) */
  squareOrderId?: string;
  status?: OrderLifecycleState;
  statusLabel?: string;
  paymentVerified?: boolean;
  lastPaymentStatus?: PaymentAttemptStatus;
  lastFailureReason?: string;
  locationName?: string;
  locationArea?: string;
  addressApproved?: boolean;
  locationAddress?: string | null;
  directionsUrl?: string | null;
  contactEmail?: string;
  contactPhone?: string | null;
  pickupAt?: string;
  subtotalStr?: string;
  taxStr?: string;
  discountStr?: string;
  checkoutUrl?: string;
  accessToken?: string;
  notifications?: OrderNotificationSummary;
  isDemo?: boolean;
}

export interface OrderDraft {
  customer: CustomerDetails;
  lines: ResolvedLine[];
  totals: Totals;
}

export interface OrderService {
  submit(draft: OrderDraft, idempotencyKey: string): Promise<Order>;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Simulated service: waits like a network call, then returns a demo order. */
export class MockOrderService implements OrderService {
  private inFlight = new Map<string, Promise<Order>>();

  constructor(private delayMs = 1400) {}

  submit(draft: OrderDraft, idempotencyKey: string): Promise<Order> {
    const existing = this.inFlight.get(idempotencyKey);
    if (existing) return existing; // double-click / retry safe
    const p = new Promise<Order>((resolve) => {
      setTimeout(() => {
        resolve({
          no: 'AOM-DEMO-' + Math.floor(1000 + Math.random() * 9000),
          name: draft.customer.name.trim().split(/\s+/)[0],
          time: lowerFirst(draft.customer.time),
          items: draft.lines.map((l) => ({ qty: l.qty, name: l.name, opts: l.opts || 'As made', lineStr: formatPrice(l.lineTotal) })),
          totalStr: formatPrice(draft.totals.total),
          createdAt: new Date().toISOString(),
        });
      }, this.delayMs);
    });
    this.inFlight.set(idempotencyKey, p);
    return p;
  }
}

export const orderService: OrderService = new MockOrderService();

/* ------------------------------------------------------------------ */
/* Worker Order & Pickup API Client (Phase 2B)                        */
/* ------------------------------------------------------------------ */

export class OrderApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'OrderApiError';
  }
}

async function callOrderApi<T>(
  path: string,
  init: RequestInit | undefined,
  fetchFn: typeof fetch,
  okStatuses: number[] = [200, 201],
): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(path, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new OrderApiError(0, 'network_error', 'Could not reach the order service. Please check your connection and try again.');
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!okStatuses.includes(res.status) || !body) {
    const errObj = body?.error;
    throw new OrderApiError(
      res.status,
      errObj?.code ?? 'bad_response',
      errObj?.message ?? 'Unexpected response from the order service.',
      errObj as Record<string, unknown> | undefined,
    );
  }
  return body;
}

/**
 * Converts basket lines into the server order payload — only product IDs, option IDs, and
 * quantities are sent (never browser-calculated prices).
 */
export function toOrderLines(lines: Pick<CartLine, 'pid' | 'qty' | 'config'>[]): QuoteLineRequest[] {
  return toQuoteLines(lines);
}

/** GET /api/pickup/config — fetches pickup configuration and valid ASAP/scheduled slots. */
export function fetchPickupConfig(
  opts: { locationId?: string; itemCount?: number } = {},
  fetchFn: typeof fetch = fetch,
): Promise<PickupAvailability> {
  const qs = new URLSearchParams();
  if (opts.locationId) qs.set('locationId', opts.locationId);
  if (opts.itemCount) qs.set('itemCount', String(opts.itemCount));
  const query = qs.toString();
  return callOrderApi<PickupAvailability>(`/api/pickup/config${query ? `?${query}` : ''}`, undefined, fetchFn, [200]);
}

/** POST /api/orders — creates a Square pickup order with server-side idempotency. */
export function submitPickupOrder(
  request: CreateOrderRequest,
  idempotencyKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<CreatedOrder> {
  return callOrderApi<CreatedOrder>(
    '/api/orders',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        lines: request.lines,
        customer: request.customer,
        pickup: request.pickup,
        ...(request.expectedSubtotal !== undefined ? { expectedSubtotal: request.expectedSubtotal } : {}),
        idempotencyKey,
      }),
    },
    fetchFn,
    [200, 201],
  );
}

/** GET /api/orders/:orderId — retrieves current lifecycle status of an order. */
export function fetchOrderStatus(
  squareOrderId: string,
  orderNo?: string,
  fetchFn: typeof fetch = fetch,
): Promise<PublicOrderStatus> {
  const qs = orderNo ? `?ref=${encodeURIComponent(orderNo)}` : '';
  return callOrderApi<PublicOrderStatus>(
    `/api/orders/${encodeURIComponent(squareOrderId)}${qs}`,
    undefined,
    fetchFn,
    [200],
  );
}

/**
 * Real API-backed `OrderService` implementation (connects the basket draft to `POST /api/orders`).
 * Kept disconnected from `CheckoutPage` until Phase 3 Square-hosted checkout is activated.
 */
export class ApiOrderService implements OrderService {
  private inFlight = new Map<string, Promise<Order>>();

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly locationId?: string,
  ) {}

  submit(draft: OrderDraft, idempotencyKey: string): Promise<Order> {
    const existing = this.inFlight.get(idempotencyKey);
    if (existing) return existing;

    const rawTime = draft.customer.time.trim();
    const isIso = /(Z|[+-]\d{2}:\d{2})$/i.test(rawTime) && Number.isFinite(Date.parse(rawTime));
    const pickup: PickupInput = isIso
      ? { mode: 'scheduled', pickupAt: rawTime, ...(this.locationId ? { locationId: this.locationId } : {}) }
      : { mode: 'asap', ...(this.locationId ? { locationId: this.locationId } : {}) };

    const promise = (async (): Promise<Order> => {
      try {
        const created = await submitPickupOrder(
          {
            lines: toOrderLines(draft.lines),
            customer: {
              name: draft.customer.name,
              email: draft.customer.email,
              ...(draft.customer.phone ? { phone: draft.customer.phone } : {}),
              ...(draft.customer.notes ? { notes: draft.customer.notes } : {}),
            },
            pickup,
          },
          idempotencyKey,
          this.fetchFn,
        );
        return {
          no: created.orderNo,
          name: created.pickup.recipientName,
          time: lowerFirst(created.pickup.displayTime),
          items: created.lines.map((l) => ({
            qty: l.qty,
            name: l.name,
            opts: l.optionsSummary,
            lineStr: formatPrice(l.lineTotal),
          })),
          totalStr: formatPrice(created.total),
          createdAt: created.createdAt,
        };
      } finally {
        this.inFlight.delete(idempotencyKey);
      }
    })();

    this.inFlight.set(idempotencyKey, promise);
    return promise;
  }
}

/** The confirmation page survives a refresh by reading the last order from this tab's session. */
export const saveLastOrder = (order: Order) => writeJSON(session(), STORAGE_KEYS.lastOrder, order);
export const loadLastOrder = (orderNo: string): Order | null => {
  const o = readJSON<Order>(session(), STORAGE_KEYS.lastOrder);
  return o && o.no === orderNo ? o : null;
};

/* ------------------------------------------------------------------ */
/* Phase 3: Square-Hosted Checkout & Payment Verification Client      */
/* ------------------------------------------------------------------ */

export interface PendingCheckoutSession {
  orderNo: string;
  squareOrderId: string;
  paymentLinkId: string;
  checkoutUrl: string;
  accessToken: string;
  createdAt: string;
}

export const savePendingCheckoutSession = (s: PendingCheckoutSession) =>
  writeJSON(session(), STORAGE_KEYS.checkoutSession, s);

export const loadPendingCheckoutSession = (orderNo?: string): PendingCheckoutSession | null => {
  const s = readJSON<PendingCheckoutSession>(session(), STORAGE_KEYS.checkoutSession);
  if (!s || !s.orderNo || !s.accessToken) return null;
  if (orderNo && s.orderNo !== orderNo) return null;
  return s;
};

export const clearPendingCheckoutSession = () => removeKey(session(), STORAGE_KEYS.checkoutSession);

/**
 * POST /api/checkout — creates an idempotent Square-hosted Payment Link and single canonical Square Order.
 */
export function createSquareCheckout(
  request: CreateCheckoutRequest,
  idempotencyKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<CheckoutSessionResponse> {
  return callOrderApi<CheckoutSessionResponse>(
    '/api/checkout',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        lines: request.lines,
        customer: request.customer,
        pickup: request.pickup,
        ...(request.expectedSubtotal !== undefined ? { expectedSubtotal: request.expectedSubtotal } : {}),
        idempotencyKey,
      }),
    },
    fetchFn,
    [200, 201],
  );
}

/**
 * GET /api/checkout/:orderNo — verifies customer order access token and returns order confirmation
 * (with server-side Square payment reconciliation when `opts.reconcile` is true).
 */
export function fetchOrderConfirmation(
  orderNo: string,
  accessToken: string,
  opts: { reconcile?: boolean } = {},
  fetchFn: typeof fetch = fetch,
): Promise<CustomerOrderConfirmation> {
  const qs = new URLSearchParams({ token: accessToken });
  if (opts.reconcile) qs.set('reconcile', '1');
  return callOrderApi<CustomerOrderConfirmation>(
    `/api/checkout/${encodeURIComponent(orderNo)}?${qs.toString()}`,
    {
      headers: { 'X-Order-Token': accessToken },
    },
    fetchFn,
    [200],
  );
}

/**
 * POST /api/checkout/:orderNo/reconcile — forces active server-side payment reconciliation with Square.
 */
export function reconcileOrderPayment(
  orderNo: string,
  accessToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<CustomerOrderConfirmation> {
  return callOrderApi<CustomerOrderConfirmation>(
    `/api/checkout/${encodeURIComponent(orderNo)}/reconcile`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Order-Token': accessToken,
      },
      body: JSON.stringify({ token: accessToken }),
    },
    fetchFn,
    [200],
  );
}

/** Converts a backend `CustomerOrderConfirmation` into the UI `Order` view model. */
export function confirmationToOrder(c: CustomerOrderConfirmation, accessToken?: string): Order {
  return {
    no: c.orderNo,
    squareOrderId: c.squareOrderId,
    name: c.pickup.recipientName,
    time: lowerFirst(c.pickup.displayTime),
    items: c.lines.map((l) => ({
      qty: l.qty,
      name: l.name,
      opts: l.optionsSummary,
      lineStr: formatPrice(l.lineTotal),
    })),
    subtotalStr: formatPrice(c.subtotal),
    taxStr: formatPrice(c.tax),
    ...(c.discount > 0 ? { discountStr: '-' + formatPrice(c.discount) } : {}),
    totalStr: formatPrice(c.total),
    createdAt: c.createdAt,
    status: c.status,
    statusLabel: c.lifecycle.label,
    paymentVerified: c.paymentVerified,
    lastPaymentStatus: c.lastPaymentStatus,
    ...(c.lastFailureReason ? { lastFailureReason: c.lastFailureReason } : {}),
    locationName: c.pickup.locationName,
    locationArea: c.pickup.areaName,
    addressApproved: c.pickup.addressApproved,
    locationAddress: c.pickup.locationAddress,
    directionsUrl: c.pickup.directionsUrl,
    contactEmail: c.pickup.contactEmail,
    contactPhone: c.pickup.contactPhone,
    pickupAt: c.pickup.pickupAt,
    ...(c.checkoutUrl ? { checkoutUrl: c.checkoutUrl } : {}),
    ...(accessToken ? { accessToken } : {}),
    ...(c.notifications ? { notifications: c.notifications } : {}),
    isDemo: false,
  };
}

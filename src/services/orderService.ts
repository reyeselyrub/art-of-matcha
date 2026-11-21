import { STORAGE_KEYS } from '../config/site';
import { formatPrice, type Totals } from '../domain/money';
import { readJSON, session, writeJSON } from '../lib/storage';
import type { ResolvedLine } from '../store/cart';

/**
 * Order submission boundary. The UI only talks to `OrderService`, so a real backend /
 * hosted payment page (e.g. Stripe Checkout created server-side) can replace the mock
 * later without touching components. No payment data is ever collected here.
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

/** The confirmation page survives a refresh by reading the last order from this tab's session. */
export const saveLastOrder = (order: Order) => writeJSON(session(), STORAGE_KEYS.lastOrder, order);
export const loadLastOrder = (orderNo: string): Order | null => {
  const o = readJSON<Order>(session(), STORAGE_KEYS.lastOrder);
  return o && o.no === orderNo ? o : null;
};

/**
 * Orders — PLANNED (Phase 2: Menu and Order Management). Interface only; no endpoint exists.
 *
 * The browser basket stores only `{ pid, config, qty }` per line (src/store/cart.ts). The server
 * will rebuild every line from the catalogue, compute prices itself and create a Square order
 * (Orders API: POST /v2/orders) at SQUARE_LOCATION_ID with pickup fulfillment details.
 *
 * Pricing already exists: worker/catalog/pricing.ts (quoteCart) validates lines and prices them
 * from Square — reuse it, then create the Square order with the mapped catalog object ids.
 *
 * Planned endpoint: POST /api/orders  (body: OrderRequest, header: Idempotency-Key)
 */

/** One basket line as sent by the browser — identities only, never prices. */
export interface OrderLineRequest {
  pid: string;
  /** Drink customization (milk, sweetness, extras…); validated against the catalogue server-side. */
  config: Record<string, unknown> | null;
  qty: number;
}

export interface PickupDetails {
  /** ISO timestamp chosen from the café's opening hours. */
  pickupAt: string;
  customerName: string;
  email: string;
  phone?: string;
  notes?: string;
}

export interface OrderRequest {
  lines: OrderLineRequest[];
  pickup: PickupDetails;
  /** Promotional code — validated server-side (Phase: discounts). */
  promoCode?: string;
}

export interface PricedOrder {
  squareOrderId: string;
  /** Amounts in the smallest currency unit (cents), as computed by the server / Square. */
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  currency: string;
}

export interface OrdersService {
  /** Validates lines against the catalogue, prices them and creates the Square order. */
  createOrder(request: OrderRequest, idempotencyKey: string): Promise<PricedOrder>;
}

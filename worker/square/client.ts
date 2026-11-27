/**
 * Minimal server-side Square API client (REST over fetch — no SDK, no Node built-ins, so it runs
 * natively in Workers and in tests).
 *
 * - Base URLs and versioning: https://developer.squareup.com/docs/devtools/sandbox/overview
 *   and https://developer.squareup.com/docs/build-basics/versioning-overview
 * - The access token is held privately and only ever placed in the Authorization header of
 *   requests to Square. It is never logged or included in errors.
 *
 * Add endpoint methods here as features land (Catalog, Orders, Checkout/Payment Links, …).
 */

import type { SquareEnvironment } from '../env';

export const SQUARE_BASE_URLS: Record<SquareEnvironment, string> = {
  sandbox: 'https://connect.squareupsandbox.com',
  production: 'https://connect.squareup.com',
};

/** Pinned API version (Square-Version header). Upgrade deliberately after reading the changelog. */
export const SQUARE_API_VERSION = '2026-11-18';

const DEFAULT_TIMEOUT_MS = 10_000;

export interface SquareErrorDetail {
  category?: string;
  code?: string;
  detail?: string;
  field?: string;
}

/** Square answered with a non-2xx status. */
export class SquareApiError extends Error {
  constructor(
    readonly status: number,
    readonly errors: SquareErrorDetail[],
  ) {
    super(`Square API responded ${status}${errors[0]?.code ? ` (${errors[0].code})` : ''}`);
    this.name = 'SquareApiError';
  }
  get code(): string | undefined {
    return this.errors[0]?.code;
  }
  get isAuthError(): boolean {
    return this.status === 401 || this.errors.some((e) => e.category === 'AUTHENTICATION_ERROR');
  }
}

/** Square could not be reached (DNS, TLS, timeout, connection reset). */
export class SquareNetworkError extends Error {
  constructor(readonly reason: 'timeout' | 'network') {
    super(reason === 'timeout' ? 'Square API request timed out' : 'Could not reach the Square API');
    this.name = 'SquareNetworkError';
  }
}

export interface SquareLocation {
  id: string;
  name?: string;
  status?: 'ACTIVE' | 'INACTIVE' | string;
  country?: string;
  currency?: string;
  timezone?: string;
  capabilities?: string[];
  business_hours?: {
    periods?: {
      day_of_week?: string;
      start_local_time?: string;
      end_local_time?: string;
    }[];
  };
}

export interface SquareMoney {
  amount: number;
  currency: string;
}

export interface SquareOrderLineItemModifier {
  uid?: string;
  catalog_object_id?: string;
  catalog_version?: number;
  name?: string;
  quantity?: string;
  base_price_money?: SquareMoney;
  total_price_money?: SquareMoney;
}

export interface SquareOrderLineItem {
  uid?: string;
  name?: string;
  quantity: string;
  catalog_object_id?: string;
  catalog_version?: number;
  variation_name?: string;
  item_type?: string;
  note?: string;
  modifiers?: SquareOrderLineItemModifier[];
  base_price_money?: SquareMoney;
  variation_total_price_money?: SquareMoney;
  gross_sales_money?: SquareMoney;
  total_tax_money?: SquareMoney;
  total_discount_money?: SquareMoney;
  total_money?: SquareMoney;
}

export interface SquareOrderPickupRecipient {
  display_name?: string;
  email_address?: string;
  phone_number?: string;
}

export interface SquareOrderPickupDetails {
  recipient?: SquareOrderPickupRecipient;
  schedule_type?: 'SCHEDULED' | 'ASAP';
  pickup_at?: string;
  prep_time_duration?: string;
  auto_complete_duration?: string;
  note?: string;
  placed_at?: string;
  accepted_at?: string;
  ready_at?: string;
  picked_up_at?: string;
  canceled_at?: string;
  cancel_reason?: string;
}

export type SquareFulfillmentState =
  | 'PROPOSED'
  | 'RESERVED'
  | 'PREPARED'
  | 'COMPLETED'
  | 'CANCELED'
  | 'FAILED';

export interface SquareOrderFulfillment {
  uid?: string;
  type: 'PICKUP' | 'SHIPMENT' | 'DELIVERY' | string;
  state?: SquareFulfillmentState;
  pickup_details?: SquareOrderPickupDetails;
  metadata?: Record<string, string>;
}

export interface SquareOrderTax {
  uid?: string;
  catalog_object_id?: string;
  name?: string;
  type?: 'UNKNOWN_TAX' | 'ADDITIVE' | 'INCLUSIVE' | string;
  percentage?: string;
  applied_money?: SquareMoney;
  scope?: 'OTHER_TAX_SCOPE' | 'LINE_ITEM' | 'ORDER' | string;
}

export interface SquareOrderDiscount {
  uid?: string;
  catalog_object_id?: string;
  name?: string;
  type?: 'UNKNOWN_DISCOUNT' | 'FIXED_PERCENTAGE' | 'FIXED_AMOUNT' | 'VARIABLE_PERCENTAGE' | 'VARIABLE_AMOUNT' | string;
  percentage?: string;
  amount_money?: SquareMoney;
  applied_money?: SquareMoney;
  scope?: 'OTHER_DISCOUNT_SCOPE' | 'LINE_ITEM' | 'ORDER' | string;
}

export interface SquareOrderTender {
  id?: string;
  location_id?: string;
  transaction_id?: string;
  created_at?: string;
  amount_money?: SquareMoney;
  type?: string;
  payment_id?: string;
}

export type SquareOrderState = 'OPEN' | 'COMPLETED' | 'CANCELED' | 'DRAFT';

export interface SquareOrderInput {
  location_id: string;
  reference_id?: string;
  source?: { name?: string };
  customer_id?: string;
  state?: SquareOrderState;
  line_items?: SquareOrderLineItem[];
  taxes?: SquareOrderTax[];
  discounts?: SquareOrderDiscount[];
  fulfillments?: SquareOrderFulfillment[];
  pricing_options?: {
    auto_apply_discounts?: boolean;
    auto_apply_taxes?: boolean;
  };
  metadata?: Record<string, string>;
  version?: number;
}

export interface SquareOrder extends SquareOrderInput {
  id: string;
  version?: number;
  created_at?: string;
  updated_at?: string;
  closed_at?: string;
  state: SquareOrderState;
  total_money?: SquareMoney;
  total_tax_money?: SquareMoney;
  total_discount_money?: SquareMoney;
  total_tip_money?: SquareMoney;
  total_service_charge_money?: SquareMoney;
  net_amounts?: {
    total_money?: SquareMoney;
    tax_money?: SquareMoney;
    discount_money?: SquareMoney;
    tip_money?: SquareMoney;
    service_charge_money?: SquareMoney;
  };
  net_amount_due_money?: SquareMoney;
  tenders?: SquareOrderTender[];
}

export interface SquareCheckoutOptions {
  redirect_url?: string;
  merchant_support_email?: string;
  ask_for_shipping_address?: boolean;
  enable_coupon?: boolean;
  enable_loyalty?: boolean;
  accepted_payment_methods?: {
    apple_pay?: boolean;
    google_pay?: boolean;
    cash_app_pay?: boolean;
    afterpay_clearpay?: boolean;
  };
}

export interface SquarePrePopulatedData {
  buyer_email?: string;
  buyer_phone_number?: string;
}

export interface SquareCreatePaymentLinkInput {
  idempotency_key: string;
  description?: string;
  order: SquareOrderInput;
  checkout_options?: SquareCheckoutOptions;
  pre_populated_data?: SquarePrePopulatedData;
  payment_note?: string;
}

export interface SquarePaymentLink {
  id: string;
  version: number;
  description?: string;
  order_id: string;
  checkout_options?: SquareCheckoutOptions;
  pre_populated_data?: SquarePrePopulatedData;
  url: string;
  long_url?: string;
  created_at?: string;
  updated_at?: string;
  payment_note?: string;
}

export interface SquareCreatePaymentLinkResponse {
  payment_link: SquarePaymentLink;
  related_resources?: {
    orders?: SquareOrder[];
  };
}

export type SquarePaymentStatus = 'APPROVED' | 'PENDING' | 'COMPLETED' | 'CANCELED' | 'FAILED' | string;

export interface SquarePayment {
  id: string;
  created_at?: string;
  updated_at?: string;
  amount_money?: SquareMoney;
  tip_money?: SquareMoney;
  total_money?: SquareMoney;
  approved_money?: SquareMoney;
  refunded_money?: SquareMoney;
  refund_ids?: string[];
  status?: SquarePaymentStatus;
  source_type?: string;
  location_id?: string;
  order_id?: string;
  reference_id?: string;
  receipt_number?: string;
  receipt_url?: string;
  card_details?: {
    status?: string;
    card?: {
      card_brand?: string;
      last_4?: string;
    };
    errors?: SquareErrorDetail[];
  };
}

export interface SquareCreatePaymentInput {
  source_id: string;
  idempotency_key: string;
  amount_money: SquareMoney;
  order_id?: string;
  location_id?: string;
  autocomplete?: boolean;
  reference_id?: string;
  note?: string;
}

export interface SquarePaymentRefund {
  id: string;
  status?: 'PENDING' | 'COMPLETED' | 'REJECTED' | 'FAILED' | string;
  location_id?: string;
  amount_money: SquareMoney;
  payment_id?: string;
  order_id?: string;
  reason?: string;
  created_at?: string;
  updated_at?: string;
}

export interface SquareRefundPaymentInput {
  idempotency_key: string;
  amount_money: SquareMoney;
  payment_id: string;
  reason?: string;
}

export interface SquareCustomer {
  id: string;
  created_at?: string;
  updated_at?: string;
  given_name?: string;
  family_name?: string;
  email_address?: string;
  reference_id?: string;
  note?: string;
  preferences?: {
    email_unsubscribed?: boolean;
  };
  group_ids?: string[];
  version?: number;
}

export interface SquareCustomerGroup {
  id: string;
  name: string;
  created_at?: string;
  updated_at?: string;
}

export interface SquareCreateCustomerInput {
  idempotency_key: string;
  given_name?: string;
  email_address: string;
  reference_id?: string;
  note?: string;
}

export interface SquareUpdateCustomerInput {
  given_name?: string;
  email_address?: string;
  reference_id?: string;
  note?: string;
  version?: number;
}

export interface SquareClientOptions {
  environment: SquareEnvironment;
  accessToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiVersion?: string;
}

export class SquareClient {
  readonly environment: SquareEnvironment;
  readonly baseUrl: string;
  readonly apiVersion: string;
  readonly #accessToken: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(opts: SquareClientOptions) {
    this.environment = opts.environment;
    this.baseUrl = SQUARE_BASE_URLS[opts.environment];
    this.apiVersion = opts.apiVersion ?? SQUARE_API_VERSION;
    this.#accessToken = opts.accessToken;
    this.#fetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Low-level request. `path` must start with "/v2/". */
  async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    if (!path.startsWith('/v2/')) throw new Error('Square path must start with /v2/');
    let res: Response;
    try {
      res = await this.#fetch(this.baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.#accessToken}`,
          'Square-Version': this.apiVersion,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (e) {
      const name = (e as { name?: string } | null)?.name;
      throw new SquareNetworkError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
    }
    let data: unknown = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      const errors = Array.isArray((data as { errors?: unknown })?.errors) ? ((data as { errors: SquareErrorDetail[] }).errors) : [];
      throw new SquareApiError(res.status, errors);
    }
    return (data ?? {}) as T;
  }

  /** ListLocations — GET /v2/locations (needs MERCHANT_PROFILE_READ). */
  async listLocations(): Promise<SquareLocation[]> {
    const data = await this.request<{ locations?: SquareLocation[] }>('GET', '/v2/locations');
    return Array.isArray(data.locations) ? data.locations : [];
  }

  /**
   * ListCatalog — GET /v2/catalog/list, following every page (100 objects per page).
   * Items include their variations; modifier lists include their modifiers.
   */
  async listCatalog<T = unknown>(types: string[], maxPages = 50): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const qs = new URLSearchParams({ types: types.join(',') });
      if (cursor) qs.set('cursor', cursor);
      const data = await this.request<{ objects?: T[]; cursor?: string }>('GET', `/v2/catalog/list?${qs}`);
      if (Array.isArray(data.objects)) out.push(...data.objects);
      cursor = data.cursor;
      if (!cursor) return out;
    }
    throw new Error('Square catalog has more pages than expected');
  }

  /** BatchUpsertCatalogObjects — POST /v2/catalog/batch-upsert. Each batch is all-or-nothing. */
  async batchUpsertCatalog<T = unknown>(
    idempotencyKey: string,
    batches: { objects: unknown[] }[],
  ): Promise<{ objects: T[]; idMappings: { client_object_id: string; object_id: string }[] }> {
    const data = await this.request<{ objects?: T[]; id_mappings?: { client_object_id: string; object_id: string }[] }>('POST', '/v2/catalog/batch-upsert', {
      idempotency_key: idempotencyKey,
      batches,
    });
    return { objects: data.objects ?? [], idMappings: data.id_mappings ?? [] };
  }

  /** RetrieveLocation — GET /v2/locations/{id}. */
  async retrieveLocation(id: string): Promise<SquareLocation> {
    const data = await this.request<{ location: SquareLocation }>('GET', `/v2/locations/${encodeURIComponent(id)}`);
    return data.location;
  }

  /** CreateOrder — POST /v2/orders. */
  async createOrder(idempotencyKey: string, order: SquareOrderInput): Promise<SquareOrder> {
    const data = await this.request<{ order: SquareOrder }>('POST', '/v2/orders', {
      idempotency_key: idempotencyKey,
      order,
    });
    return data.order;
  }

  /** RetrieveOrder — GET /v2/orders/{id}. */
  async retrieveOrder(orderId: string): Promise<SquareOrder> {
    const data = await this.request<{ order: SquareOrder }>('GET', `/v2/orders/${encodeURIComponent(orderId)}`);
    return data.order;
  }

  /** UpdateOrder — PUT /v2/orders/{id}. */
  async updateOrder(
    orderId: string,
    idempotencyKey: string,
    order: Partial<SquareOrderInput> & { location_id: string; version: number },
    fieldsToClear?: string[],
  ): Promise<SquareOrder> {
    const data = await this.request<{ order: SquareOrder }>('PUT', `/v2/orders/${encodeURIComponent(orderId)}`, {
      idempotency_key: idempotencyKey,
      order,
      ...(fieldsToClear?.length ? { fields_to_clear: fieldsToClear } : {}),
    });
    return data.order;
  }

  /** SearchOrders — POST /v2/orders/search. */
  async searchOrders(locationIds: string[], query?: Record<string, unknown>, limit = 20): Promise<SquareOrder[]> {
    const data = await this.request<{ orders?: SquareOrder[] }>('POST', '/v2/orders/search', {
      location_ids: locationIds,
      ...(query ? { query } : {}),
      limit,
    });
    return Array.isArray(data.orders) ? data.orders : [];
  }

  /** CreatePaymentLink — POST /v2/online-checkout/payment-links. Creates the Payment Link AND its canonical Square Order. */
  async createPaymentLink(input: SquareCreatePaymentLinkInput): Promise<SquareCreatePaymentLinkResponse> {
    return this.request<SquareCreatePaymentLinkResponse>('POST', '/v2/online-checkout/payment-links', input);
  }

  /** RetrievePaymentLink — GET /v2/online-checkout/payment-links/{id}. */
  async retrievePaymentLink(id: string): Promise<SquarePaymentLink> {
    const data = await this.request<{ payment_link: SquarePaymentLink }>(
      'GET',
      `/v2/online-checkout/payment-links/${encodeURIComponent(id)}`,
    );
    return data.payment_link;
  }

  /** DeletePaymentLink — DELETE /v2/online-checkout/payment-links/{id}. */
  async deletePaymentLink(id: string): Promise<void> {
    await this.request('DELETE', `/v2/online-checkout/payment-links/${encodeURIComponent(id)}`);
  }

  /** GetPayment — GET /v2/payments/{id}. */
  async retrievePayment(paymentId: string): Promise<SquarePayment> {
    const data = await this.request<{ payment: SquarePayment }>(
      'GET',
      `/v2/payments/${encodeURIComponent(paymentId)}`,
    );
    return data.payment;
  }

  /** CreatePayment — POST /v2/payments (used for Sandbox payment simulation/verification). */
  async createPayment(input: SquareCreatePaymentInput): Promise<SquarePayment> {
    const data = await this.request<{ payment: SquarePayment }>('POST', '/v2/payments', input);
    return data.payment;
  }

  /** ListPayments — GET /v2/payments (needs PAYMENTS_READ). */
  async listPayments(opts: { locationId?: string; beginTime?: string; endTime?: string; limit?: number } = {}): Promise<SquarePayment[]> {
    const qs = new URLSearchParams();
    if (opts.locationId) qs.set('location_id', opts.locationId);
    if (opts.beginTime) qs.set('begin_time', opts.beginTime);
    if (opts.endTime) qs.set('end_time', opts.endTime);
    qs.set('limit', String(opts.limit ?? 50));
    qs.set('sort_order', 'DESC');
    const data = await this.request<{ payments?: SquarePayment[] }>('GET', `/v2/payments?${qs}`);
    return Array.isArray(data.payments) ? data.payments : [];
  }

  /** RefundPayment — POST /v2/refunds (needs PAYMENTS_WRITE). */
  async refundPayment(input: SquareRefundPaymentInput): Promise<SquarePaymentRefund> {
    const data = await this.request<{ refund: SquarePaymentRefund }>('POST', '/v2/refunds', input);
    return data.refund;
  }

  /** ListPaymentRefunds — GET /v2/refunds (needs PAYMENTS_READ). */
  async listRefunds(opts: { locationId?: string; beginTime?: string; endTime?: string; limit?: number } = {}): Promise<SquarePaymentRefund[]> {
    const qs = new URLSearchParams();
    if (opts.locationId) qs.set('location_id', opts.locationId);
    if (opts.beginTime) qs.set('begin_time', opts.beginTime);
    if (opts.endTime) qs.set('end_time', opts.endTime);
    qs.set('limit', String(opts.limit ?? 50));
    qs.set('sort_order', 'DESC');
    const data = await this.request<{ refunds?: SquarePaymentRefund[] }>('GET', `/v2/refunds?${qs}`);
    return Array.isArray(data.refunds) ? data.refunds : [];
  }

  /** SearchCustomers by exact email — POST /v2/customers/search (needs CUSTOMERS_READ). */
  async searchCustomersByEmail(email: string): Promise<SquareCustomer[]> {
    const data = await this.request<{ customers?: SquareCustomer[] }>('POST', '/v2/customers/search', {
      limit: 5,
      query: {
        filter: {
          email_address: { exact: email },
        },
      },
    });
    return Array.isArray(data.customers) ? data.customers : [];
  }

  /** CreateCustomer — POST /v2/customers (needs CUSTOMERS_WRITE). */
  async createCustomer(input: SquareCreateCustomerInput): Promise<SquareCustomer> {
    const data = await this.request<{ customer: SquareCustomer }>('POST', '/v2/customers', input);
    return data.customer;
  }

  /** UpdateCustomer — PUT /v2/customers/{id} (needs CUSTOMERS_WRITE). */
  async updateCustomer(customerId: string, input: SquareUpdateCustomerInput): Promise<SquareCustomer> {
    const data = await this.request<{ customer: SquareCustomer }>(
      'PUT',
      `/v2/customers/${encodeURIComponent(customerId)}`,
      input,
    );
    return data.customer;
  }

  /** ListCustomerGroups — GET /v2/customers/groups. */
  async listCustomerGroups(): Promise<SquareCustomerGroup[]> {
    const data = await this.request<{ groups?: SquareCustomerGroup[] }>('GET', '/v2/customers/groups');
    return Array.isArray(data.groups) ? data.groups : [];
  }

  /** CreateCustomerGroup — POST /v2/customers/groups. */
  async createCustomerGroup(idempotencyKey: string, name: string): Promise<SquareCustomerGroup> {
    const data = await this.request<{ group: SquareCustomerGroup }>('POST', '/v2/customers/groups', {
      idempotency_key: idempotencyKey,
      group: { name },
    });
    return data.group;
  }

  /** AddGroupToCustomer — PUT /v2/customers/{customer_id}/groups/{group_id}. */
  async addCustomerToGroup(customerId: string, groupId: string): Promise<void> {
    await this.request(
      'PUT',
      `/v2/customers/${encodeURIComponent(customerId)}/groups/${encodeURIComponent(groupId)}`,
    );
  }

  /** RemoveGroupFromCustomer — DELETE /v2/customers/{customer_id}/groups/{group_id}. */
  async removeCustomerFromGroup(customerId: string, groupId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/v2/customers/${encodeURIComponent(customerId)}/groups/${encodeURIComponent(groupId)}`,
    );
  }
}

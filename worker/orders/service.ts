/**
 * Order Creation, Pricing Verification, and Retrieval Service (Phase 2B).
 *
 * Security & operational invariants:
 *   1. Never trust prices supplied by the frontend: only catalog item/option identities and
 *      quantities are read from the request; all prices are resolved from Square Catalog.
 *   2. Never use stale cached catalog data to authorize a new order: order creation always reads
 *      a fresh catalog index and location state directly from Square (`loadCatalogIndex` +
 *      `retrieveLocation`). If Square is unreachable, order creation fails closed (503/504).
 *   3. Every drink order includes its Square `ITEM_VARIATION` catalog_object_id and the exact
 *      Square `MODIFIER` catalog_object_ids for selected milk, sweetness, and add-ons.
 *   4. Applicable taxes are calculated by Square (`pricing_options: { auto_apply_taxes: true }`).
 *   5. Unpaid orders start in `awaiting_payment` (Square `OPEN`, fulfillment `PROPOSED`,
 *      `kitchenEligible: false`) and never enter the preparation queue until payment is verified.
 */

import { EMAIL_RE, PHONE_RE } from '../../src/domain/validation';
import { findProduct, isDrink, SWEETNESS } from '../../src/data/catalog';
import { buildMenu } from '../catalog/menu';
import { quoteCart, QUOTE_LIMITS } from '../catalog/pricing';
import { DEFAULT_VARIATION, keys, parseListKey, parseModifierKey } from '../catalog/proposal';
import { aomKeyOf, loadCatalogIndex, type CatalogIndex } from '../catalog/squareCatalog';
import type { PublicMenu, QuoteLineRequest, SquareItem, SquareModifierList, SquareVariation } from '../catalog/types';
import type { AppConfig } from '../env';
import { ApiError } from '../http/errors';
import {
  SquareApiError,
  SquareClient,
  SquareNetworkError,
  type SquareOrder,
  type SquareOrderInput,
} from '../square/client';
import {
  deriveOrderIdentifiers,
  executeIdempotentOrder,
  fingerprintOrderRequest,
} from './idempotency';
import { deriveOrderLifecycle } from './lifecycle';
import {
  PickupValidationError,
  resolvePickupPolicy,
  validatePickupRequest,
} from './pickup';
import type {
  CreatedOrder,
  CreatedOrderLine,
  CreateOrderRequest,
  CustomerInput,
  OrderFieldIssue,
  PickupLocationPolicy,
  ResolvedOrderModifier,
  ValidatedPickup,
} from './types';

export const ORDER_LIMITS = {
  maxLines: QUOTE_LIMITS.maxLines, // 50
  maxQtyPerLine: QUOTE_LIMITS.maxQty, // 20
  maxTotalItems: 20,
  maxSubtotalCents: 25_000, // $250.00 online order limit (Spec v1.0)
  minNameLength: 2,
  maxNameLength: 80,
  maxEmailLength: 120,
  maxPhoneLength: 25,
  maxNotesLength: 280,
} as const;

const stripControlChars = (s: string) => s.replace(/[\u0000-\u001F\u007F]/g, '').trim();

/** Validates and normalizes customer contact information. Never logs PII. */
export function validateCustomerInput(raw: unknown): CustomerInput {
  const issues: OrderFieldIssue[] = [];
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const name = typeof obj.name === 'string' ? stripControlChars(obj.name) : '';
  const email = typeof obj.email === 'string' ? stripControlChars(obj.email) : '';
  const phone = typeof obj.phone === 'string' ? stripControlChars(obj.phone) : '';
  const notes = typeof obj.notes === 'string' ? stripControlChars(obj.notes) : '';

  if (name.length < ORDER_LIMITS.minNameLength) {
    issues.push({ field: 'name', code: 'invalid_name', message: 'Please provide your name for the pickup order (at least 2 characters).' });
  } else if (name.length > ORDER_LIMITS.maxNameLength) {
    issues.push({ field: 'name', code: 'invalid_name', message: `Name must be at most ${ORDER_LIMITS.maxNameLength} characters.` });
  }

  if (!email || email.length > ORDER_LIMITS.maxEmailLength || !EMAIL_RE.test(email)) {
    issues.push({ field: 'email', code: 'invalid_email', message: 'Please provide a valid email address for your order confirmation.' });
  }

  if (phone) {
    if (phone.length > ORDER_LIMITS.maxPhoneLength || !PHONE_RE.test(phone)) {
      issues.push({ field: 'phone', code: 'invalid_phone', message: 'Please provide a valid phone number (7–25 digits).' });
    }
  }

  if (notes.length > ORDER_LIMITS.maxNotesLength) {
    issues.push({ field: 'notes', code: 'invalid_notes', message: `Barista notes must be at most ${ORDER_LIMITS.maxNotesLength} characters.` });
  }

  if (issues.length > 0) {
    throw new ApiError(422, 'invalid_customer', issues[0].message, { issues });
  }

  return {
    name,
    email,
    ...(phone ? { phone } : {}),
    ...(notes ? { notes } : {}),
  };
}

/**
 * Resolves the exact Square `MODIFIER` catalog object ID attached to an item for `(kind, optionId)`.
 */
function findSquareModifierId(
  sqItem: SquareItem,
  index: CatalogIndex,
  kind: 'milk' | 'sweetness' | 'extras',
  optionId: string,
): string | null {
  for (const info of sqItem.item_data?.modifier_list_info ?? []) {
    if (info.enabled === false) continue;
    const list = index.byId.get(info.modifier_list_id) as SquareModifierList | undefined;
    if (!list || list.type !== 'MODIFIER_LIST') continue;
    const listKey = aomKeyOf(list, index.definitionId);
    const listKind = listKey ? parseListKey(listKey) : null;
    if (listKind !== kind) continue;

    for (const m of list.modifier_list_data?.modifiers ?? []) {
      if (m.is_deleted) continue;
      const mk = aomKeyOf(m, index.definitionId);
      if (!mk || index.conflicts.has(mk)) continue;
      const parsed = parseModifierKey(mk);
      if (parsed && parsed.kind === kind && parsed.optionId === optionId) {
        return m.id;
      }
    }
  }
  return null;
}

/**
 * Resolves validated basket lines into Square Catalog variation IDs and modifier IDs using the
 * fresh `CatalogIndex` and `PublicMenu`.
 */
export function resolveCatalogOrderLines(
  index: CatalogIndex,
  freshMenu: PublicMenu,
  lines: QuoteLineRequest[],
): CreatedOrderLine[] {
  const quote = quoteCart(freshMenu, lines);
  if (!quote.ok) {
    throw new ApiError(
      422,
      'invalid_order_items',
      quote.issues[0]?.message ?? 'One or more items in your basket are unavailable or invalid.',
      { issues: quote.issues },
    );
  }

  return lines.map((line, i) => {
    const site = findProduct(line.pid)!;
    const menuProduct = freshMenu.products.find((p) => p.id === site.id)!;
    const variationId = line.variation ?? DEFAULT_VARIATION;
    const menuVariation = menuProduct.variations.find((v) => v.id === variationId)!;

    const sqItem = index.byKey.get(keys.product(site.id)) as SquareItem | undefined;
    const varKey = keys.variation(site.id, variationId);
    const sqVariation = index.byKey.get(varKey) as SquareVariation | undefined;
    if (!sqItem || !sqVariation || sqVariation.type !== 'ITEM_VARIATION' || index.conflicts.has(varKey)) {
      throw new ApiError(422, 'invalid_order_items', `${site.name} is not mapped in the Square Catalog.`, {
        issues: [{ line: i, pid: site.id, code: 'unavailable', message: `${site.name} is not available right now.` }],
      });
    }

    const modifiers: ResolvedOrderModifier[] = [];

    if (isDrink(site)) {
      const cfg = line.config ?? {};
      const attachOption = (kind: 'milk' | 'sweetness' | 'extras', optionId: string) => {
        const group = menuProduct.groups.find((g) => g.kind === kind);
        if (!group) return; // modifier list disabled by owner in Square; quoteCart already verified fallback safety
        const opt = group.options.find((o) => o.id === optionId);
        const sqModId = findSquareModifierId(sqItem, index, kind, optionId);
        if (!opt || !sqModId) {
          throw new ApiError(422, 'invalid_order_items', `Option "${optionId}" is not available for ${site.name}.`, {
            issues: [{ line: i, pid: site.id, code: 'invalid_option', message: `"${optionId}" is not an option for ${site.name}.` }],
          });
        }
        modifiers.push({
          kind,
          optionId,
          name: opt.name,
          squareModifierId: sqModId,
          price: opt.price,
        });
      };

      const milk = typeof cfg.milk === 'string' ? cfg.milk : site.baseMilk;
      attachOption('milk', milk);

      const sweet = typeof cfg.sweet === 'string' ? cfg.sweet : 'Regular';
      if (SWEETNESS.includes(sweet as never)) {
        attachOption('sweetness', sweet);
      }

      const selectedExtras =
        cfg.extras && typeof cfg.extras === 'object'
          ? Object.keys(cfg.extras).filter((k) => cfg.extras![k] === true)
          : [];
      // Preserve canonical modifier order from the menu group
      const extrasGroup = menuProduct.groups.find((g) => g.kind === 'extras');
      const orderedExtras = extrasGroup
        ? extrasGroup.options.map((o) => o.id).filter((id) => selectedExtras.includes(id))
        : selectedExtras;
      for (const extraId of orderedExtras) {
        attachOption('extras', extraId);
      }
    }

    const baseUnitPrice = menuVariation.price!;
    const quotedLine = quote.lines[i];
    const summaryParts = modifiers
      .filter((m) => !(m.kind === 'sweetness' && m.optionId === 'Regular'))
      .map((m) => (m.kind === 'extras' ? `+ ${m.name}` : m.kind === 'sweetness' && m.optionId !== 'Unsweetened' ? `${m.name} sweetness` : m.name));

    return {
      pid: site.id,
      name: menuProduct.name,
      variationId,
      variationName: menuVariation.name,
      squareVariationId: sqVariation.id,
      qty: line.qty,
      baseUnitPrice,
      unitPrice: quotedLine.unitPrice,
      lineTotal: quotedLine.lineTotal,
      modifiers,
      optionsSummary: summaryParts.length ? summaryParts.join(' · ') : isDrink(site) ? 'As made' : 'Standard',
    };
  });
}

export function mapSquareUpstreamError(e: unknown): never {
  if (e instanceof ApiError) throw e;
  if (e instanceof SquareApiError) {
    if (e.isAuthError) {
      throw new ApiError(502, 'square_unauthorized', 'Square authentication failed on the server.');
    }
    if (e.code === 'IDEMPOTENCY_KEY_REUSED') {
      throw new ApiError(
        409,
        'idempotency_key_reused',
        'This Idempotency-Key was already used with different order parameters in Square.',
      );
    }
    if (e.status === 400 || e.status === 422) {
      throw new ApiError(
        422,
        'square_validation_error',
        e.errors[0]?.detail ?? 'Square rejected the order details.',
        { squareCode: e.code },
      );
    }
    throw new ApiError(
      502,
      'square_error',
      'The order service encountered an upstream error with Square. Please try again.',
      { squareStatus: e.status, squareCode: e.code },
      { 'Retry-After': '10' },
    );
  }
  if (e instanceof SquareNetworkError) {
    throw new ApiError(
      504,
      'square_unreachable',
      'Could not reach Square to place your order. Your card has not been charged — please try again.',
      { reason: e.reason },
      { 'Retry-After': '10' },
    );
  }
  throw e;
}

export interface CreatePickupOrderOptions {
  config: AppConfig;
  fetch: typeof fetch;
  request: CreateOrderRequest;
  idempotencyKey: string;
  now?: Date;
  policies?: PickupLocationPolicy[];
}

export interface PreparedOrderSpec {
  square: SquareClient;
  policy: PickupLocationPolicy;
  customer: CustomerInput;
  validatedPickup: ValidatedPickup;
  resolvedLines: CreatedOrderLine[];
  authoritativeSubtotal: number;
  currency: string;
  orderNo: string;
  squareIdempotencyKey: string;
  squareOrderInput: SquareOrderInput;
  fingerprint: string;
  scopeKey: string;
}

/**
 * Non-persistent order preparation step:
 *   1. Validates customer contact fields, basket line quantities, and pickup rules.
 *   2. Fetches a FRESH Square Catalog index and Location state (never stale cache).
 *   3. Resolves Square `ITEM_VARIATION` and `MODIFIER` catalog_object_ids and verifies prices.
 *   4. Builds the canonical `SquareOrderInput` without creating an order in Square yet.
 *
 * Used by both `POST /api/checkout` (which passes `squareOrderInput` to `CreatePaymentLink` so
 * Square creates a single canonical Order) and `POST /api/orders` (direct order creation).
 */
export async function prepareOrderSpec(
  opts: CreatePickupOrderOptions & { extraMetadata?: Record<string, string> },
): Promise<PreparedOrderSpec> {
  const { config, request, idempotencyKey } = opts;
  const now = opts.now ?? new Date();

  if (config.issues.length > 0) {
    throw new ApiError(503, 'ordering_unavailable', 'Online ordering is not configured yet.');
  }

  if (config.square.environment !== 'sandbox') {
    throw new ApiError(
      503,
      'ordering_not_active',
      'Live production ordering is not activated yet (runs exclusively on Square Sandbox until owner sign-off).',
    );
  }

  const defaultLocationId = config.square.locationId!;

  if (!request || typeof request !== 'object' || !Array.isArray(request.lines)) {
    throw new ApiError(400, 'invalid_request', 'Request body must include a "lines" array.');
  }
  if (request.lines.length === 0) {
    throw new ApiError(422, 'empty_order', 'Your basket is empty.');
  }
  if (request.lines.length > ORDER_LIMITS.maxLines) {
    throw new ApiError(
      422,
      'order_too_large',
      `An order can have at most ${ORDER_LIMITS.maxLines} lines.`,
    );
  }

  let totalItemCount = 0;
  for (let i = 0; i < request.lines.length; i++) {
    const l = request.lines[i];
    if (!l || typeof l !== 'object' || typeof l.pid !== 'string') {
      throw new ApiError(400, 'invalid_request', `Line ${i} is malformed.`);
    }
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > ORDER_LIMITS.maxQtyPerLine) {
      throw new ApiError(
        422,
        'invalid_order_items',
        `Quantity must be a whole number from 1 to ${ORDER_LIMITS.maxQtyPerLine}.`,
        {
          issues: [
            {
              line: i,
              pid: l.pid,
              code: 'invalid_quantity',
              message: `Quantity must be a whole number from 1 to ${ORDER_LIMITS.maxQtyPerLine}.`,
            },
          ],
        },
      );
    }
    totalItemCount += l.qty;
  }

  if (totalItemCount > ORDER_LIMITS.maxTotalItems) {
    throw new ApiError(
      422,
      'order_too_large',
      `Online pickup orders are limited to ${ORDER_LIMITS.maxTotalItems} items total. For catering orders, please contact the café directly.`,
    );
  }

  if (
    request.expectedSubtotal !== undefined &&
    request.expectedSubtotal !== null &&
    (!Number.isInteger(request.expectedSubtotal) || request.expectedSubtotal < 0)
  ) {
    throw new ApiError(400, 'invalid_request', 'expectedSubtotal must be a non-negative integer in cents.');
  }

  const customer = validateCustomerInput(request.customer);

  let policy: PickupLocationPolicy;
  try {
    policy = resolvePickupPolicy({
      appEnv: config.appEnv,
      defaultSquareLocationId: defaultLocationId,
      requestedLocationId: request.pickup?.locationId,
      policies: opts.policies,
    });
  } catch (e) {
    if (e instanceof PickupValidationError) {
      throw new ApiError(e.status, e.code, e.message, { pickupCode: e.code });
    }
    throw e;
  }

  let validatedPickup: ValidatedPickup;
  try {
    validatedPickup = validatePickupRequest({
      policy,
      pickup: request.pickup,
      totalItemCount,
      now,
    });
  } catch (e) {
    if (e instanceof PickupValidationError) {
      throw new ApiError(e.status, e.code, e.message, { pickupCode: e.code });
    }
    throw e;
  }

  const fingerprint = await fingerprintOrderRequest(request, policy.locationId);
  const scopeKey = `${config.square.environment}:${policy.locationId}:${idempotencyKey}`;

  const square = new SquareClient({
    environment: config.square.environment,
    accessToken: config.square.accessToken!,
    fetch: opts.fetch,
  });

  let catalogIndex: CatalogIndex;
  let currency = 'USD';
  try {
    const [freshIndex, sqLocation] = await Promise.all([
      loadCatalogIndex(square),
      square.retrieveLocation(policy.locationId),
    ]);
    if (sqLocation.status && sqLocation.status !== 'ACTIVE') {
      throw new ApiError(
        422,
        'location_closed',
        `${policy.name} is not currently active in Square.`,
        { pickupCode: 'location_closed' },
      );
    }
    catalogIndex = freshIndex;
    currency = sqLocation.currency ?? 'USD';
  } catch (e) {
    mapSquareUpstreamError(e);
  }

  const freshMenu = buildMenu(catalogIndex, {
    locationId: policy.locationId,
    currency,
    environment: config.square.environment,
    now,
  });

  const resolvedLines = resolveCatalogOrderLines(catalogIndex, freshMenu, request.lines);
  const authoritativeSubtotal = resolvedLines.reduce((sum, l) => sum + l.lineTotal, 0);

  if (authoritativeSubtotal > ORDER_LIMITS.maxSubtotalCents) {
    throw new ApiError(
      422,
      'order_too_large',
      `Online pickup orders cannot exceed $${(ORDER_LIMITS.maxSubtotalCents / 100).toFixed(2)}.`,
    );
  }

  if (
    request.expectedSubtotal !== undefined &&
    request.expectedSubtotal !== null &&
    request.expectedSubtotal !== authoritativeSubtotal
  ) {
    throw new ApiError(
      409,
      'price_mismatch',
      'Menu prices have changed since your basket was priced. Please review the updated total.',
      {
        expectedSubtotal: request.expectedSubtotal,
        actualSubtotal: authoritativeSubtotal,
        currency,
      },
    );
  }

  const { squareIdempotencyKey, orderNo } = await deriveOrderIdentifiers(
    idempotencyKey,
    policy.locationId,
    now,
  );

  const squareOrderInput: SquareOrderInput = {
    location_id: policy.locationId,
    reference_id: orderNo,
    source: { name: 'Art of Matcha Online' },
    state: 'OPEN',
    line_items: resolvedLines.map((line, idx) => ({
      uid: `line-${idx + 1}`,
      catalog_object_id: line.squareVariationId,
      quantity: String(line.qty),
      ...(line.modifiers.length > 0
        ? {
            modifiers: line.modifiers.map((mod, mIdx) => ({
              uid: `line-${idx + 1}-mod-${mIdx + 1}`,
              catalog_object_id: mod.squareModifierId,
            })),
          }
        : {}),
    })),
    pricing_options: {
      auto_apply_taxes: true,
    },
    fulfillments: [
      {
        uid: 'pickup-primary',
        type: 'PICKUP',
        state: 'PROPOSED',
        pickup_details: {
          recipient: {
            display_name: customer.name,
            email_address: customer.email,
            ...(customer.phone ? { phone_number: customer.phone } : {}),
          },
          schedule_type: validatedPickup.squareScheduleType,
          pickup_at: validatedPickup.pickupAt,
          prep_time_duration: validatedPickup.prepTimeDuration,
          ...(customer.notes ? { note: customer.notes } : {}),
        },
      },
    ],
    metadata: {
      aom_order_no: orderNo,
      aom_app_state: 'awaiting_payment',
      aom_pickup_mode: validatedPickup.mode,
      aom_site_location: validatedPickup.siteLocationId,
      ...(opts.extraMetadata ?? {}),
    },
  };

  return {
    square,
    policy,
    customer,
    validatedPickup,
    resolvedLines,
    authoritativeSubtotal,
    currency,
    orderNo,
    squareIdempotencyKey,
    squareOrderInput,
    fingerprint,
    scopeKey,
  };
}

/**
 * Validates, prices from a FRESH Square Catalog read, and creates a real pickup order in Square.
 */
export async function createPickupOrder(
  opts: CreatePickupOrderOptions,
): Promise<{ order: CreatedOrder; replayed: boolean }> {
  const { config, request, idempotencyKey } = opts;
  const now = opts.now ?? new Date();

  if (config.issues.length > 0) {
    throw new ApiError(503, 'ordering_unavailable', 'Online ordering is not configured yet.');
  }

  // Enforce Sandbox-only during Phase 2B (no live production orders until Phase 3 + owner sign-off)
  if (config.square.environment !== 'sandbox') {
    throw new ApiError(
      503,
      'ordering_not_active',
      'Live production ordering is not activated yet (Phase 2B runs exclusively on Square Sandbox).',
    );
  }

  const defaultLocationId = config.square.locationId!;

  // 1. Validate top-level lines array & total quantities before any network calls
  if (!request || typeof request !== 'object' || !Array.isArray(request.lines)) {
    throw new ApiError(400, 'invalid_request', 'Request body must include a "lines" array.');
  }
  if (request.lines.length === 0) {
    throw new ApiError(422, 'empty_order', 'Your basket is empty.');
  }
  if (request.lines.length > ORDER_LIMITS.maxLines) {
    throw new ApiError(
      422,
      'order_too_large',
      `An order can have at most ${ORDER_LIMITS.maxLines} lines.`,
    );
  }

  let totalItemCount = 0;
  for (let i = 0; i < request.lines.length; i++) {
    const l = request.lines[i];
    if (!l || typeof l !== 'object' || typeof l.pid !== 'string') {
      throw new ApiError(400, 'invalid_request', `Line ${i} is malformed.`);
    }
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > ORDER_LIMITS.maxQtyPerLine) {
      throw new ApiError(
        422,
        'invalid_order_items',
        `Quantity must be a whole number from 1 to ${ORDER_LIMITS.maxQtyPerLine}.`,
        {
          issues: [
            {
              line: i,
              pid: l.pid,
              code: 'invalid_quantity',
              message: `Quantity must be a whole number from 1 to ${ORDER_LIMITS.maxQtyPerLine}.`,
            },
          ],
        },
      );
    }
    totalItemCount += l.qty;
  }

  if (totalItemCount > ORDER_LIMITS.maxTotalItems) {
    throw new ApiError(
      422,
      'order_too_large',
      `Online pickup orders are limited to ${ORDER_LIMITS.maxTotalItems} items total. For catering orders, please contact the café directly.`,
    );
  }

  if (
    request.expectedSubtotal !== undefined &&
    request.expectedSubtotal !== null &&
    (!Number.isInteger(request.expectedSubtotal) || request.expectedSubtotal < 0)
  ) {
    throw new ApiError(400, 'invalid_request', 'expectedSubtotal must be a non-negative integer in cents.');
  }

  // 2. Validate customer contact details
  const customer = validateCustomerInput(request.customer);

  // 3. Resolve pickup location policy & validate requested pickup time (ASAP / Scheduled)
  let policy: PickupLocationPolicy;
  try {
    policy = resolvePickupPolicy({
      appEnv: config.appEnv,
      defaultSquareLocationId: defaultLocationId,
      requestedLocationId: request.pickup?.locationId,
      policies: opts.policies,
    });
  } catch (e) {
    if (e instanceof PickupValidationError) {
      throw new ApiError(e.status, e.code, e.message, { pickupCode: e.code });
    }
    throw e;
  }

  let validatedPickup;
  try {
    validatedPickup = validatePickupRequest({
      policy,
      pickup: request.pickup,
      totalItemCount,
      now,
    });
  } catch (e) {
    if (e instanceof PickupValidationError) {
      throw new ApiError(e.status, e.code, e.message, { pickupCode: e.code });
    }
    throw e;
  }

  // 4. Execute under server-side idempotency lock
  const fingerprint = await fingerprintOrderRequest(request, policy.locationId);
  const scopeKey = `${config.square.environment}:${policy.locationId}:${idempotencyKey}`;

  return executeIdempotentOrder({
    scopeKey,
    fingerprint,
    nowMs: now.getTime(),
    work: async () => {
      const prepared = await prepareOrderSpec(opts);
      const {
        square,
        resolvedLines,
        authoritativeSubtotal,
        currency,
        orderNo,
        squareIdempotencyKey,
        squareOrderInput,
      } = prepared;

      // Create the order in Square Sandbox via POST /v2/orders
      let sqOrder: SquareOrder;
      try {
        sqOrder = await square.createOrder(squareIdempotencyKey, squareOrderInput);
      } catch (e) {
        mapSquareUpstreamError(e);
      }

      const tax = sqOrder.total_tax_money?.amount ?? 0;
      const discount = sqOrder.total_discount_money?.amount ?? 0;
      const total = sqOrder.total_money?.amount ?? authoritativeSubtotal + tax - discount;
      const netAmountDue = sqOrder.net_amount_due_money?.amount ?? total;
      const lifecycle = deriveOrderLifecycle(sqOrder, { paymentVerified: false });

      return {
        orderNo: sqOrder.reference_id || orderNo,
        squareOrderId: sqOrder.id,
        status: lifecycle.appState,
        lifecycle,
        environment: config.square.environment,
        locationId: policy.locationId,
        currency: sqOrder.total_money?.currency ?? currency,
        subtotal: authoritativeSubtotal,
        tax,
        discount,
        total,
        netAmountDue,
        lines: resolvedLines,
        pickup: {
          locationId: policy.locationId,
          locationName: policy.name,
          timezone: policy.timezone,
          mode: validatedPickup.mode,
          pickupAt: validatedPickup.pickupAt,
          prepTimeMinutes: validatedPickup.prepTimeMinutes,
          prepTimeDuration: validatedPickup.prepTimeDuration,
          displayTime: validatedPickup.displayTime,
          recipientName: customer.name.split(/\s+/)[0] || customer.name,
          ...(customer.notes ? { notes: customer.notes } : {}),
        },
        createdAt: sqOrder.created_at ?? now.toISOString(),
      };
    },
  });
}

export interface PublicOrderStatus {
  orderNo: string;
  squareOrderId: string;
  status: CreatedOrder['status'];
  lifecycle: CreatedOrder['lifecycle'];
  locationId: string;
  currency: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  netAmountDue: number;
  lines: {
    name: string;
    variationName?: string;
    qty: number;
    lineTotal: number;
    modifiers: string[];
  }[];
  pickup: {
    mode: 'asap' | 'scheduled';
    pickupAt?: string;
    prepTimeDuration?: string;
    recipientFirstName?: string;
  } | null;
  createdAt?: string;
}

/**
 * Retrieves an existing order from Square (`GET /v2/orders/{id}`) and maps it into our safe public
 * status summary (never returning customer email, phone number, or full surname).
 */
export async function getOrderStatus(opts: {
  config: AppConfig;
  fetch: typeof fetch;
  squareOrderId: string;
  expectedOrderNo?: string;
}): Promise<PublicOrderStatus> {
  const { config, squareOrderId, expectedOrderNo } = opts;
  if (config.issues.length > 0) {
    throw new ApiError(503, 'ordering_unavailable', 'Online ordering is not configured yet.');
  }
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(squareOrderId)) {
    throw new ApiError(400, 'invalid_order_id', 'Invalid order identifier.');
  }

  const square = new SquareClient({
    environment: config.square.environment,
    accessToken: config.square.accessToken!,
    fetch: opts.fetch,
  });

  let sqOrder: SquareOrder;
  try {
    sqOrder = await square.retrieveOrder(squareOrderId);
  } catch (e) {
    if (e instanceof SquareApiError && e.status === 404) {
      throw new ApiError(404, 'order_not_found', 'We could not find an order with that ID.');
    }
    mapSquareUpstreamError(e);
  }

  const orderNo = sqOrder.reference_id ?? sqOrder.metadata?.aom_order_no ?? sqOrder.id;
  if (expectedOrderNo && expectedOrderNo.trim() && expectedOrderNo.trim() !== orderNo) {
    throw new ApiError(404, 'order_not_found', 'We could not find an order matching that reference.');
  }

  const lifecycle = deriveOrderLifecycle(sqOrder);
  const tax = sqOrder.total_tax_money?.amount ?? 0;
  const discount = sqOrder.total_discount_money?.amount ?? 0;
  const total = sqOrder.total_money?.amount ?? 0;
  const subtotal = Math.max(0, total - tax + discount);
  const netAmountDue = sqOrder.net_amount_due_money?.amount ?? (lifecycle.paymentVerified ? 0 : total);

  const fulfillment = sqOrder.fulfillments?.find((f) => f.type === 'PICKUP') ?? sqOrder.fulfillments?.[0];
  const pd = fulfillment?.pickup_details;
  const fullName = pd?.recipient?.display_name ?? '';
  const firstName = fullName.trim().split(/\s+/)[0] || undefined;

  return {
    orderNo,
    squareOrderId: sqOrder.id,
    status: lifecycle.appState,
    lifecycle,
    locationId: sqOrder.location_id,
    currency: sqOrder.total_money?.currency ?? 'USD',
    subtotal,
    tax,
    discount,
    total,
    netAmountDue,
    lines: (sqOrder.line_items ?? []).map((li) => ({
      name: li.name ?? 'Item',
      ...(li.variation_name ? { variationName: li.variation_name } : {}),
      qty: Number(li.quantity) || 1,
      lineTotal: li.total_money?.amount ?? li.gross_sales_money?.amount ?? 0,
      modifiers: (li.modifiers ?? []).map((m) => m.name ?? '').filter(Boolean),
    })),
    pickup: pd
      ? {
          mode:
            sqOrder.metadata?.aom_pickup_mode === 'asap' || pd.schedule_type === 'ASAP'
              ? 'asap'
              : 'scheduled',
          ...(pd.pickup_at ? { pickupAt: pd.pickup_at } : {}),
          ...(pd.prep_time_duration ? { prepTimeDuration: pd.prep_time_duration } : {}),
          ...(firstName ? { recipientFirstName: firstName } : {}),
        }
      : null,
    ...(sqOrder.created_at ? { createdAt: sqOrder.created_at } : {}),
  };
}

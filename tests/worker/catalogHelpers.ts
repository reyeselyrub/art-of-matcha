import { buildPlan } from '../../worker/catalog/plan';
import { indexCatalog, type CatalogIndex } from '../../worker/catalog/squareCatalog';
import type { SquareCatalogObject, SquareItem, SquareModifier, SquareModifierList, SquareVariation } from '../../worker/catalog/types';
import type {
  SquareCustomer,
  SquareCustomerGroup,
  SquareOrder,
  SquareOrderLineItem,
  SquarePayment,
  SquarePaymentLink,
} from '../../worker/square/client';
import { TEST_LOCATION } from './helpers';

/**
 * Turns the objects an import would send into what Square would then return from ListCatalog:
 * "#temp" ids become real-looking ids everywhere they're referenced.
 */
export function simulateImport(objects: Record<string, unknown>[], existing: SquareCatalogObject[] = []): SquareCatalogObject[] {
  const text = JSON.stringify(objects).replace(/"#([A-Za-z0-9_]+)"/g, (_m, id: string) => `"SQ_${id.toUpperCase()}"`);
  const created = JSON.parse(text) as SquareCatalogObject[];
  const out = JSON.parse(JSON.stringify(existing)) as SquareCatalogObject[];
  for (const o of created) {
    if (typeof o.version !== 'number') o.version = 1;
    // standalone children are folded into their parents, as ListCatalog nests them
    if (o.type === 'MODIFIER') {
      const list = out.find((x) => x.id === o.modifier_data?.modifier_list_id) as SquareModifierList;
      list.modifier_list_data!.modifiers = [...(list.modifier_list_data!.modifiers ?? []), o];
    } else if (o.type === 'ITEM_VARIATION') {
      const item = out.find((x) => x.id === o.item_variation_data?.item_id) as SquareItem;
      const existingVars = item.item_data!.variations ?? [];
      const idx = existingVars.findIndex((v) => v.id === o.id);
      if (idx >= 0) {
        existingVars[idx] = { ...o, version: (existingVars[idx].version ?? 1) + 1 };
        item.item_data!.variations = existingVars;
      } else {
        item.item_data!.variations = [...existingVars, o];
      }
    } else {
      if (o.type === 'ITEM') {
        for (const v of o.item_data?.variations ?? []) {
          if (typeof v.version !== 'number') v.version = 1;
        }
      }
      if (o.type === 'MODIFIER_LIST') {
        for (const m of o.modifier_list_data?.modifiers ?? []) {
          if (typeof m.version !== 'number') m.version = 1;
        }
      }
      out.push(o);
    }
  }
  return out;
}

/** The Square catalog as it would look right after importing the website menu into an empty account. */
export async function importedCatalog(): Promise<SquareCatalogObject[]> {
  const plan = await buildPlan(indexCatalog([]), { locationId: TEST_LOCATION, currency: 'USD' });
  return simulateImport(plan.objects);
}

export const indexOf = (objects: SquareCatalogObject[]): CatalogIndex => indexCatalog(objects);

export const item = (objects: SquareCatalogObject[], pid: string) =>
  objects.find((o) => o.type === 'ITEM' && o.custom_attribute_values?.aom_id?.string_value === `product:${pid}`) as SquareItem;

export const modifierList = (objects: SquareCatalogObject[], key: string) =>
  objects.find((o) => o.type === 'MODIFIER_LIST' && o.custom_attribute_values?.aom_id?.string_value === key) as SquareModifierList;

export const modifier = (objects: SquareCatalogObject[], listKey: string, modKey: string) =>
  modifierList(objects, listKey).modifier_list_data!.modifiers!.find((m) => m.custom_attribute_values?.aom_id?.string_value === modKey)!;

export interface FakeApiCall {
  method: string;
  path: string;
  body?: any;
}

/** A fake Square REST API for the catalog, locations, orders, checkout payment-links, and payments endpoints. */
export function fakeSquareApi(state: {
  objects: SquareCatalogObject[];
  pageSize?: number;
  fail?: { status: number; code?: string; detail?: string } | 'network' | null;
  currency?: string;
  locationStatus?: 'ACTIVE' | 'INACTIVE';
  /** Optional simulated auto-applied tax percentage (e.g. 8.25 for 8.25% sales tax). */
  taxPercentage?: number;
  /** Simulate an account tier that rejects checkout_options.enable_coupon. */
  rejectEnableCoupon?: boolean;
}) {
  const calls: FakeApiCall[] = [];
  const ordersById = new Map<string, SquareOrder>();
  const ordersByIdempotencyKey = new Map<string, { payloadJson: string; order: SquareOrder }>();
  const customersById = new Map<string, SquareCustomer>();
  const customerGroupsById = new Map<string, SquareCustomerGroup>();
  let customerSeq = 1;
  let customerGroupSeq = 1;
  const paymentLinksById = new Map<string, SquarePaymentLink>();
  const paymentLinksByIdempotencyKey = new Map<string, { payloadJson: string; link: SquarePaymentLink; order: SquareOrder }>();
  const paymentsById = new Map<string, SquarePayment>();
  const refundsById = new Map<string, any>();
  let orderSeq = 1;
  let linkSeq = 1;
  let paySeq = 1;
  let refundSeq = 1;

  const findVariation = (varId: string): { item: SquareItem; variation: SquareVariation } | null => {
    for (const o of state.objects) {
      if (o.type === 'ITEM') {
        const v = (o.item_data?.variations ?? []).find((x) => x.id === varId);
        if (v) return { item: o, variation: v };
      }
    }
    return null;
  };

  const findModifier = (modId: string): SquareModifier | null => {
    for (const o of state.objects) {
      if (o.type === 'MODIFIER_LIST') {
        const m = (o.modifier_list_data?.modifiers ?? []).find((x) => x.id === modId);
        if (m) return m;
      }
    }
    return null;
  };

  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    if (state.fail === 'network') throw new TypeError('fetch failed');
    if (state.fail)
      return Response.json(
        { errors: [{ category: 'API_ERROR', code: state.fail.code ?? 'INTERNAL_SERVER_ERROR', detail: state.fail.detail }] },
        { status: state.fail.status },
      );

    if (method === 'GET' && url.pathname === `/v2/locations/${TEST_LOCATION}`)
      return Response.json({
        location: {
          id: TEST_LOCATION,
          name: 'Test',
          status: state.locationStatus ?? 'ACTIVE',
          currency: state.currency ?? 'USD',
          country: 'US',
          timezone: 'America/Chicago',
        },
      });

    if (method === 'GET' && url.pathname === '/v2/catalog/list') {
      const types = (url.searchParams.get('types') ?? '').split(',');
      const all = state.objects.filter((o) => types.includes(o.type));
      const size = state.pageSize ?? 100;
      const start = Number(url.searchParams.get('cursor') ?? '0');
      const page = all.slice(start, start + size);
      return Response.json({ objects: page, ...(start + size < all.length ? { cursor: String(start + size) } : {}) });
    }

    if (method === 'POST' && url.pathname === '/v2/catalog/batch-upsert') {
      const objs = body.batches.flatMap((b: { objects: Record<string, unknown>[] }) => b.objects);
      // Enforce Square optimistic concurrency version check on updates to existing variations
      for (const obj of objs) {
        if (obj.type === 'ITEM_VARIATION' && typeof obj.id === 'string' && !obj.id.startsWith('#')) {
          const existing = findVariation(obj.id);
          if (existing && typeof existing.variation.version === 'number' && obj.version !== existing.variation.version) {
            return Response.json(
              {
                errors: [
                  {
                    category: 'INVALID_REQUEST_ERROR',
                    code: 'VERSION_MISMATCH',
                    detail: `Variation ${obj.id} version mismatch`,
                  },
                ],
              },
              { status: 400 },
            );
          }
        }
      }
      const ids = JSON.stringify(objs).match(/"#[A-Za-z0-9_]+"/g) ?? [];
      const mappings = [...new Set(ids)].map((q) => ({ client_object_id: q.slice(1, -1), object_id: 'SQ_' + q.slice(2, -1).toUpperCase() }));
      state.objects = simulateImport(objs, state.objects);
      return Response.json({ objects: [], id_mappings: mappings });
    }

    if (method === 'POST' && url.pathname === '/v2/orders') {
      const idemKey = String(body?.idempotency_key ?? '');
      const orderIn = body?.order;
      const payloadJson = JSON.stringify(orderIn);
      const existing = ordersByIdempotencyKey.get(idemKey);
      if (existing) {
        if (existing.payloadJson !== payloadJson) {
          return Response.json(
            {
              errors: [
                {
                  category: 'INVALID_REQUEST_ERROR',
                  code: 'IDEMPOTENCY_KEY_REUSED',
                  detail: 'Idempotency key was already used with a different request payload.',
                },
              ],
            },
            { status: 400 },
          );
        }
        return Response.json({ order: existing.order });
      }

      const currency = state.currency ?? 'USD';
      const locId = orderIn.location_id ?? TEST_LOCATION;
      let orderSubtotal = 0;

      const pricedLines: SquareOrderLineItem[] = (orderIn.line_items ?? []).map((li: any, idx: number) => {
        const qty = Number(li.quantity) || 1;
        const found = findVariation(li.catalog_object_id);
        if (!found) {
          throw new Error(`Unknown catalog variation in fakeSquareApi: ${li.catalog_object_id}`);
        }
        const vData = found.variation.item_variation_data ?? {};
        const vOverride = vData.location_overrides?.find((o) => o.location_id === locId);
        const basePrice = vOverride?.price_money?.amount ?? vData.price_money?.amount ?? 0;

        let modTotalPerUnit = 0;
        const pricedMods = (li.modifiers ?? []).map((m: any, mIdx: number) => {
          const sqMod = findModifier(m.catalog_object_id);
          if (!sqMod) throw new Error(`Unknown catalog modifier in fakeSquareApi: ${m.catalog_object_id}`);
          const mData = sqMod.modifier_data ?? {};
          const mOverride = mData.location_overrides?.find((o) => o.location_id === locId);
          const mPrice = mOverride?.price_money?.amount ?? mData.price_money?.amount ?? 0;
          modTotalPerUnit += mPrice;
          return {
            uid: m.uid ?? `mod-${mIdx + 1}`,
            catalog_object_id: sqMod.id,
            catalog_version: 1,
            name: mData.name ?? sqMod.id,
            quantity: '1',
            base_price_money: { amount: mPrice, currency },
            total_price_money: { amount: mPrice * qty, currency },
          };
        });

        const lineGross = (basePrice + modTotalPerUnit) * qty;
        const lineTax =
          orderIn.pricing_options?.auto_apply_taxes && state.taxPercentage
            ? Math.round((lineGross * state.taxPercentage) / 100)
            : 0;
        orderSubtotal += lineGross;

        return {
          uid: li.uid ?? `line-${idx + 1}`,
          name: found.item.item_data?.name ?? 'Item',
          variation_name: vData.name ?? 'Regular',
          catalog_object_id: found.variation.id,
          catalog_version: 1,
          quantity: String(qty),
          item_type: 'ITEM',
          base_price_money: { amount: basePrice, currency },
          variation_total_price_money: { amount: basePrice * qty, currency },
          gross_sales_money: { amount: lineGross, currency },
          total_tax_money: { amount: lineTax, currency },
          total_discount_money: { amount: 0, currency },
          total_money: { amount: lineGross + lineTax, currency },
          ...(pricedMods.length ? { modifiers: pricedMods } : {}),
        };
      });

      const totalTax = pricedLines.reduce((s, l) => s + (l.total_tax_money?.amount ?? 0), 0);
      const totalMoney = orderSubtotal + totalTax;
      const nowIso = new Date().toISOString();
      const createdOrder: SquareOrder = {
        id: `SQ_ORDER_${String(orderSeq++).padStart(4, '0')}`,
        location_id: locId,
        reference_id: orderIn.reference_id,
        source: orderIn.source ?? { name: 'Sandbox' },
        state: orderIn.state ?? 'OPEN',
        version: 1,
        created_at: nowIso,
        updated_at: nowIso,
        line_items: pricedLines,
        fulfillments: orderIn.fulfillments ?? [],
        metadata: orderIn.metadata ?? {},
        pricing_options: orderIn.pricing_options,
        total_money: { amount: totalMoney, currency },
        total_tax_money: { amount: totalTax, currency },
        total_discount_money: { amount: 0, currency },
        total_tip_money: { amount: 0, currency },
        total_service_charge_money: { amount: 0, currency },
        net_amounts: {
          total_money: { amount: totalMoney, currency },
          tax_money: { amount: totalTax, currency },
          discount_money: { amount: 0, currency },
          tip_money: { amount: 0, currency },
          service_charge_money: { amount: 0, currency },
        },
        net_amount_due_money: { amount: totalMoney, currency },
      };

      ordersById.set(createdOrder.id, createdOrder);
      if (idemKey) ordersByIdempotencyKey.set(idemKey, { payloadJson, order: createdOrder });
      return Response.json({ order: createdOrder });
    }

    if (method === 'POST' && url.pathname === '/v2/orders/search') {
      return Response.json({ orders: [...ordersById.values()] });
    }

    if (method === 'POST' && url.pathname === '/v2/online-checkout/payment-links') {
      if (state.rejectEnableCoupon && body?.checkout_options?.enable_coupon === true) {
        return Response.json(
          {
            errors: [
              {
                category: 'INVALID_REQUEST_ERROR',
                code: 'INVALID_VALUE',
                field: 'checkout_options.enable_coupon',
                detail: 'Coupons are not enabled for this merchant account.',
              },
            ],
          },
          { status: 400 },
        );
      }

      const idemKey = String(body?.idempotency_key ?? '');
      const payloadJson = JSON.stringify(body);
      const existing = paymentLinksByIdempotencyKey.get(idemKey);
      if (existing) {
        if (existing.payloadJson !== payloadJson) {
          return Response.json(
            {
              errors: [
                {
                  category: 'INVALID_REQUEST_ERROR',
                  code: 'IDEMPOTENCY_KEY_REUSED',
                  detail: 'Idempotency key was already used with a different request payload.',
                },
              ],
            },
            { status: 400 },
          );
        }
        return Response.json({
          payment_link: existing.link,
          related_resources: { orders: [existing.order] },
        });
      }

      // Create the canonical Square Order for this Payment Link
      const orderIn = body?.order;
      const currency = state.currency ?? 'USD';
      const locId = orderIn.location_id ?? TEST_LOCATION;
      let orderSubtotal = 0;

      const pricedLines: SquareOrderLineItem[] = (orderIn.line_items ?? []).map((li: any, idx: number) => {
        const qty = Number(li.quantity) || 1;
        const found = findVariation(li.catalog_object_id);
        if (!found) throw new Error(`Unknown catalog variation in fakeSquareApi: ${li.catalog_object_id}`);
        const vData = found.variation.item_variation_data ?? {};
        const vOverride = vData.location_overrides?.find((o) => o.location_id === locId);
        const basePrice = vOverride?.price_money?.amount ?? vData.price_money?.amount ?? 0;

        let modTotalPerUnit = 0;
        const pricedMods = (li.modifiers ?? []).map((m: any, mIdx: number) => {
          const sqMod = findModifier(m.catalog_object_id);
          if (!sqMod) throw new Error(`Unknown catalog modifier in fakeSquareApi: ${m.catalog_object_id}`);
          const mData = sqMod.modifier_data ?? {};
          const mOverride = mData.location_overrides?.find((o) => o.location_id === locId);
          const mPrice = mOverride?.price_money?.amount ?? mData.price_money?.amount ?? 0;
          modTotalPerUnit += mPrice;
          return {
            uid: m.uid ?? `mod-${mIdx + 1}`,
            catalog_object_id: sqMod.id,
            catalog_version: 1,
            name: mData.name ?? sqMod.id,
            quantity: '1',
            base_price_money: { amount: mPrice, currency },
            total_price_money: { amount: mPrice * qty, currency },
          };
        });

        const lineGross = (basePrice + modTotalPerUnit) * qty;
        const lineTax =
          orderIn.pricing_options?.auto_apply_taxes && state.taxPercentage
            ? Math.round((lineGross * state.taxPercentage) / 100)
            : 0;
        orderSubtotal += lineGross;

        return {
          uid: li.uid ?? `line-${idx + 1}`,
          name: found.item.item_data?.name ?? 'Item',
          variation_name: vData.name ?? 'Regular',
          catalog_object_id: found.variation.id,
          catalog_version: 1,
          quantity: String(qty),
          item_type: 'ITEM',
          base_price_money: { amount: basePrice, currency },
          variation_total_price_money: { amount: basePrice * qty, currency },
          gross_sales_money: { amount: lineGross, currency },
          total_tax_money: { amount: lineTax, currency },
          total_discount_money: { amount: 0, currency },
          total_money: { amount: lineGross + lineTax, currency },
          ...(pricedMods.length ? { modifiers: pricedMods } : {}),
        };
      });

      const totalTax = pricedLines.reduce((s, l) => s + (l.total_tax_money?.amount ?? 0), 0);
      const totalMoney = orderSubtotal + totalTax;
      const nowIso = new Date().toISOString();
      const createdOrder: SquareOrder = {
        id: `SQ_ORDER_${String(orderSeq++).padStart(4, '0')}`,
        location_id: locId,
        reference_id: orderIn.reference_id,
        source: orderIn.source ?? { name: 'Sandbox' },
        state: orderIn.state ?? 'OPEN',
        version: 1,
        created_at: nowIso,
        updated_at: nowIso,
        line_items: pricedLines,
        fulfillments: orderIn.fulfillments ?? [],
        metadata: orderIn.metadata ?? {},
        pricing_options: orderIn.pricing_options,
        total_money: { amount: totalMoney, currency },
        total_tax_money: { amount: totalTax, currency },
        total_discount_money: { amount: 0, currency },
        total_tip_money: { amount: 0, currency },
        total_service_charge_money: { amount: 0, currency },
        net_amounts: {
          total_money: { amount: totalMoney, currency },
          tax_money: { amount: totalTax, currency },
          discount_money: { amount: 0, currency },
          tip_money: { amount: 0, currency },
          service_charge_money: { amount: 0, currency },
        },
        net_amount_due_money: { amount: totalMoney, currency },
      };

      const linkId = `SQ_PLINK_${String(linkSeq++).padStart(4, '0')}`;
      const link: SquarePaymentLink = {
        id: linkId,
        version: 1,
        description: body?.description,
        order_id: createdOrder.id,
        checkout_options: body?.checkout_options,
        pre_populated_data: body?.pre_populated_data,
        url: `https://square.link/u/${linkId}`,
        long_url: `https://checkout.squareupsandbox.com/merchant/TEST/checkout/${linkId}`,
        created_at: nowIso,
      };

      ordersById.set(createdOrder.id, createdOrder);
      paymentLinksById.set(link.id, link);
      if (idemKey) paymentLinksByIdempotencyKey.set(idemKey, { payloadJson, link, order: createdOrder });
      return Response.json({
        payment_link: link,
        related_resources: { orders: [createdOrder] },
      });
    }

    const linkMatch = /^\/v2\/online-checkout\/payment-links\/([^/]+)$/.exec(url.pathname);
    if (linkMatch && method === 'GET') {
      const linkId = decodeURIComponent(linkMatch[1]);
      const found = paymentLinksById.get(linkId);
      if (!found) {
        return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
      }
      return Response.json({ payment_link: found });
    }

    if (method === 'POST' && url.pathname === '/v2/payments') {
      const sourceId = String(body?.source_id ?? '');
      const amountMoney = body?.amount_money ?? { amount: 0, currency: state.currency ?? 'USD' };
      const orderId = body?.order_id;
      const locId = body?.location_id ?? TEST_LOCATION;
      const nowIso = new Date().toISOString();
      const paymentId = `SQ_PAY_${String(paySeq++).padStart(4, '0')}`;

      if (sourceId.includes('declined') || sourceId.includes('fail')) {
        const failedPay: SquarePayment = {
          id: paymentId,
          created_at: nowIso,
          updated_at: nowIso,
          amount_money: amountMoney,
          total_money: amountMoney,
          status: 'FAILED',
          source_type: 'CARD',
          location_id: locId,
          order_id: orderId,
          reference_id: body?.reference_id,
          card_details: {
            status: 'FAILED',
            errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'CARD_DECLINED', detail: 'Authorization error: GENERIC_DECLINE' }],
          },
        };
        paymentsById.set(paymentId, failedPay);
        return Response.json(
          {
            errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'CARD_DECLINED', detail: 'Authorization error: GENERIC_DECLINE' }],
            payment: failedPay,
          },
          { status: 400 },
        );
      }

      const completedPay: SquarePayment = {
        id: paymentId,
        created_at: nowIso,
        updated_at: nowIso,
        amount_money: amountMoney,
        total_money: amountMoney,
        approved_money: amountMoney,
        status: 'COMPLETED',
        source_type: 'CARD',
        location_id: locId,
        order_id: orderId,
        reference_id: body?.reference_id,
      };
      paymentsById.set(paymentId, completedPay);

      if (orderId && ordersById.has(orderId)) {
        const ord = ordersById.get(orderId)!;
        ord.tenders = [
          ...(ord.tenders ?? []),
          {
            id: paymentId,
            payment_id: paymentId,
            location_id: locId,
            created_at: nowIso,
            amount_money: amountMoney,
            type: 'CARD',
          },
        ];
        ord.net_amount_due_money = { amount: 0, currency: amountMoney.currency };
      }

      return Response.json({ payment: completedPay });
    }

    const payMatch = /^\/v2\/payments\/([^/]+)$/.exec(url.pathname);
    if (payMatch && method === 'GET') {
      const paymentId = decodeURIComponent(payMatch[1]);
      const found = paymentsById.get(paymentId);
      if (!found) {
        return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
      }
      return Response.json({ payment: found });
    }

    if (method === 'GET' && url.pathname === '/v2/payments') {
      return Response.json({ payments: [...paymentsById.values()].reverse() });
    }

    if (method === 'POST' && url.pathname === '/v2/refunds') {
      const payId = String(body?.payment_id ?? '');
      const pay = paymentsById.get(payId);
      if (!pay) {
        return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
      }
      const refundId = `SQ_REFUND_${String(refundSeq++).padStart(4, '0')}`;
      const amountMoney = body?.amount_money ?? pay.amount_money;
      const refund = {
        id: refundId,
        status: 'COMPLETED',
        location_id: pay.location_id,
        amount_money: amountMoney,
        payment_id: payId,
        order_id: pay.order_id,
        reason: body?.reason,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      refundsById.set(refundId, refund);
      const prevRef = pay.refunded_money?.amount ?? 0;
      pay.refunded_money = { amount: prevRef + (amountMoney?.amount ?? 0), currency: amountMoney?.currency ?? 'USD' };
      pay.refund_ids = [...(pay.refund_ids ?? []), refundId];
      return Response.json({ refund });
    }

    if (method === 'GET' && url.pathname === '/v2/refunds') {
      return Response.json({ refunds: [...refundsById.values()].reverse() });
    }

    if (method === 'POST' && url.pathname === '/v2/orders/search') {
      const limit = Number(body?.limit ?? 100);
      const locationIds = Array.isArray(body?.location_ids) ? (body.location_ids as string[]) : null;
      const list = [...ordersById.values()]
        .reverse()
        .filter((o) => !locationIds || locationIds.includes(o.location_id))
        .slice(0, limit);
      return Response.json({ orders: list });
    }

    const orderMatch = /^\/v2\/orders\/([^/]+)$/.exec(url.pathname);
    if (orderMatch) {
      const orderId = decodeURIComponent(orderMatch[1]);
      const found = ordersById.get(orderId);
      if (!found) {
        return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
      }
      if (method === 'GET') {
        return Response.json({ order: found });
      }
      if (method === 'PUT') {
        const patch = body?.order ?? {};
        const mergedFulfillments = patch.fulfillments
          ? patch.fulfillments.map((pf: any, i: number) => ({
              ...(found.fulfillments?.[i] ?? {}),
              ...pf,
              pickup_details: {
                ...(found.fulfillments?.[i]?.pickup_details ?? {}),
                ...(pf.pickup_details ?? {}),
              },
            }))
          : found.fulfillments;
        const updated: SquareOrder = {
          ...found,
          ...patch,
          ...(mergedFulfillments ? { fulfillments: mergedFulfillments } : {}),
          metadata: {
            ...(found.metadata ?? {}),
            ...(patch.metadata ?? {}),
          },
          id: found.id,
          version: (found.version ?? 1) + 1,
          updated_at: new Date().toISOString(),
        };
        ordersById.set(orderId, updated);
        return Response.json({ order: updated });
      }
    }

    // --- Square Customers & Customer Groups API (Phase 5) ---
    if (method === 'POST' && url.pathname === '/v2/customers/search') {
      const exactEmail = String(body?.query?.filter?.email_address?.exact ?? '').toLowerCase();
      const matched = [...customersById.values()].filter(
        (c) => (c.email_address ?? '').toLowerCase() === exactEmail,
      );
      return Response.json({ customers: matched });
    }

    if (method === 'GET' && url.pathname === '/v2/customers/groups') {
      return Response.json({ groups: [...customerGroupsById.values()] });
    }

    if (method === 'POST' && url.pathname === '/v2/customers/groups') {
      const name = String(body?.group?.name ?? 'Group');
      const grp: SquareCustomerGroup = {
        id: `SQ_GRP_${String(customerGroupSeq++).padStart(4, '0')}`,
        name,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      customerGroupsById.set(grp.id, grp);
      return Response.json({ group: grp });
    }

    if (method === 'POST' && url.pathname === '/v2/customers') {
      const nowIso = new Date().toISOString();
      const customer: SquareCustomer = {
        id: `SQ_CUST_${String(customerSeq++).padStart(4, '0')}`,
        email_address: body?.email_address,
        given_name: body?.given_name,
        reference_id: body?.reference_id,
        note: body?.note,
        group_ids: [],
        created_at: nowIso,
        updated_at: nowIso,
        version: 1,
      };
      customersById.set(customer.id, customer);
      return Response.json({ customer });
    }

    const custGroupMatch = /^\/v2\/customers\/([^/]+)\/groups\/([^/]+)$/.exec(url.pathname);
    if (custGroupMatch) {
      const custId = decodeURIComponent(custGroupMatch[1]);
      const groupId = decodeURIComponent(custGroupMatch[2]);
      const cust = customersById.get(custId);
      const grp = customerGroupsById.get(groupId);
      if (!cust || !grp) {
        return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
      }
      if (method === 'PUT') {
        const next = new Set(cust.group_ids ?? []);
        next.add(groupId);
        cust.group_ids = [...next];
        cust.updated_at = new Date().toISOString();
        return Response.json({});
      }
      if (method === 'DELETE') {
        cust.group_ids = (cust.group_ids ?? []).filter((id) => id !== groupId);
        cust.updated_at = new Date().toISOString();
        return Response.json({});
      }
    }

    const custMatch = /^\/v2\/customers\/([^/]+)$/.exec(url.pathname);
    if (custMatch) {
      const custId = decodeURIComponent(custMatch[1]);
      const cust = customersById.get(custId);
      if (!cust) {
        return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
      }
      if (method === 'GET') {
        return Response.json({ customer: cust });
      }
      if (method === 'PUT') {
        const updated: SquareCustomer = {
          ...cust,
          ...(body?.given_name !== undefined ? { given_name: body.given_name } : {}),
          ...(body?.note !== undefined ? { note: body.note } : {}),
          updated_at: new Date().toISOString(),
          version: (cust.version ?? 1) + 1,
        };
        customersById.set(custId, updated);
        return Response.json({ customer: updated });
      }
    }

    return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
  }) as typeof fetch;

  /** Test helper: simulates a Square Marketing coupon being redeemed on the hosted checkout page. */
  const applyCouponToOrder = (orderId: string, discountCents: number) => {
    const ord = ordersById.get(orderId);
    if (!ord) throw new Error(`Order ${orderId} not found`);
    const currency = ord.total_money?.currency ?? 'USD';
    const currentTotal = ord.total_money?.amount ?? 0;
    const newTotal = Math.max(0, currentTotal - discountCents);
    ord.total_discount_money = { amount: discountCents, currency };
    ord.total_money = { amount: newTotal, currency };
    ord.net_amount_due_money = { amount: newTotal, currency };
    if (ord.net_amounts) {
      ord.net_amounts.discount_money = { amount: discountCents, currency };
      ord.net_amounts.total_money = { amount: newTotal, currency };
    }
  };

  return {
    fetch: fetchFn,
    calls,
    state,
    ordersById,
    paymentLinksById,
    paymentsById,
    customersById,
    customerGroupsById,
    applyCouponToOrder,
  };
}

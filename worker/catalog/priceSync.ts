/**
 * Approved Square Sandbox Price Synchronization (Development + Sandbox ONLY).
 *
 * Updates ONLY the eight business-owner-approved product variation prices in Square Sandbox
 * while preserving every existing Square Catalog object ID, item name, description, metadata,
 * custom attributes (`aom_id`), modifier lists, location overrides, and images.
 *
 * Explicitly excludes:
 *   - blueberry-dream   (Blueberry Dream Matcha — $7.75)
 *   - strawberry-mochi  (Strawberry Mochi       — $4.50)
 *   - matcha-cheesecake (Matcha Cheesecake      — $6.50)
 *
 * Safety invariants:
 *   1. Sandbox-only (refuses production Square).
 *   2. Fails closed if ANY of the 11 website products is missing, duplicated, or has an `aom_id` conflict.
 *   3. Preserves every existing variation field and passes Square's exact `version` for optimistic concurrency.
 *   4. Requires a fresh 64-char SHA-256 preview hash computed from live Square state (409 if Square changed).
 *   5. Never creates `#temp` objects, never deletes/recreates objects, never modifies modifiers or excluded items.
 */

import { PRODUCTS } from '../../src/data/catalog';
import type { SquareClient } from '../square/client';
import { PlanChangedError } from './importer';
import { keys } from './proposal';
import { CATALOG_TYPES, indexCatalog } from './squareCatalog';
import type { SquareCatalogObject, SquareItem, SquareVariation } from './types';

export interface ApprovedPriceTarget {
  readonly aomId: string;
  readonly expectedName: string;
  readonly targetPriceCents: number;
}

export const APPROVED_SANDBOX_PRICE_UPDATES: readonly ApprovedPriceTarget[] = [
  { aomId: 'strawberry-cloud', expectedName: 'Strawberry Cloud Matcha', targetPriceCents: 700 },
  { aomId: 'vanilla-cloud', expectedName: 'Vanilla Cloud Matcha', targetPriceCents: 750 },
  { aomId: 'everyday', expectedName: 'The Everyday Matcha', targetPriceCents: 650 },
  { aomId: 'honey-glow', expectedName: 'Honey Glow Matcha', targetPriceCents: 725 },
  { aomId: 'coconut-kiss', expectedName: 'Coconut Kiss', targetPriceCents: 750 },
  { aomId: 'dirty-little', expectedName: 'Dirty Little Matcha', targetPriceCents: 800 },
  { aomId: 'melt-cookie', expectedName: 'Matcha Melt Cookie', targetPriceCents: 450 },
  { aomId: 'pink-croissant', expectedName: 'Pink Cloud Croissant', targetPriceCents: 600 },
];

export interface ExcludedProductSpec {
  readonly aomId: string;
  readonly expectedName: string;
  readonly expectedPriceCents: number;
}

export const EXCLUDED_SANDBOX_PRODUCTS: readonly ExcludedProductSpec[] = [
  { aomId: 'blueberry-dream', expectedName: 'Blueberry Dream Matcha', expectedPriceCents: 775 },
  { aomId: 'strawberry-mochi', expectedName: 'Strawberry Mochi', expectedPriceCents: 450 },
  { aomId: 'matcha-cheesecake', expectedName: 'Matcha Cheesecake', expectedPriceCents: 650 },
];

const APPROVED_IDS = new Set(APPROVED_SANDBOX_PRICE_UPDATES.map((x) => x.aomId));
const EXCLUDED_IDS = new Set(EXCLUDED_SANDBOX_PRODUCTS.map((x) => x.aomId));

export class PriceSyncIntegrityError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PriceSyncIntegrityError';
  }
}

export interface PriceUpdatePreviewEntry {
  aomId: string;
  websiteName: string;
  squareItemId: string;
  squareItemName: string;
  squareVariationId: string;
  variationVersion: number;
  currentPriceCents: number;
  targetPriceCents: number;
  deltaCents: number;
  action: 'update' | 'already_matched';
}

export interface ExcludedProductStatus {
  aomId: string;
  websiteName: string;
  squareItemId: string;
  squareItemName: string;
  squareVariationId: string;
  variationVersion: number;
  currentPriceCents: number;
  expectedPriceCents: number;
  untouched: true;
}

export interface PriceSyncPreview {
  mode: 'read_only_preview';
  environment: 'sandbox';
  locationId: string;
  currency: string;
  mappedCatalogObjects: number;
  conflictsCount: number;
  updates: PriceUpdatePreviewEntry[];
  excluded: ExcludedProductStatus[];
  pendingUpdatesCount: number;
  alreadyMatchedCount: number;
  hash: string;
  objectsToUpsert: SquareVariation[];
}

export interface PriceSyncApplyResult {
  ok: true;
  environment: 'sandbox';
  locationId: string;
  currency: string;
  updatedCount: number;
  hash: string;
  updates: PriceUpdatePreviewEntry[];
  excluded: ExcludedProductStatus[];
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function effectiveVariationPrice(v: SquareVariation, locationId: string): number {
  const override = v.item_variation_data?.location_overrides?.find((o) => o.location_id === locationId && o.price_money);
  const money = override?.price_money ?? v.item_variation_data?.price_money;
  if (!money || typeof money.amount !== 'number') {
    throw new PriceSyncIntegrityError('missing_variation_price', `Square variation ${v.id} is missing fixed price_money.`, {
      variationId: v.id,
    });
  }
  return money.amount;
}

function buildUpdatedVariation(v: SquareVariation, targetPriceCents: number, currency: string, locationId: string): SquareVariation {
  // Deep-clone existing variation to preserve every Square field, custom_attribute_values,
  // location presence, metadata, ordinal, and exact version for optimistic concurrency.
  const cloned = JSON.parse(JSON.stringify(v)) as SquareVariation;
  if (typeof cloned.version !== 'number') {
    throw new PriceSyncIntegrityError('missing_variation_version', `Square variation ${v.id} is missing its version number.`, {
      variationId: v.id,
    });
  }
  const data = cloned.item_variation_data;
  if (!data || !data.item_id) {
    throw new PriceSyncIntegrityError('invalid_variation_data', `Square variation ${v.id} is missing item_variation_data.item_id.`, {
      variationId: v.id,
    });
  }
  data.price_money = {
    amount: targetPriceCents,
    currency: data.price_money?.currency ?? currency,
  };
  if (Array.isArray(data.location_overrides)) {
    data.location_overrides = data.location_overrides.map((ov) =>
      ov.location_id === locationId && ov.price_money
        ? { ...ov, price_money: { amount: targetPriceCents, currency: ov.price_money.currency ?? currency } }
        : ov,
    );
  }
  return cloned;
}

export async function previewApprovedPriceSync(
  square: SquareClient,
  locationId: string,
  currency: string,
): Promise<PriceSyncPreview> {
  if (square.environment !== 'sandbox') {
    throw new PriceSyncIntegrityError('sandbox_only', 'Approved price synchronization is restricted to Square Sandbox.');
  }

  const rawObjects = await square.listCatalog<SquareCatalogObject>(CATALOG_TYPES);
  const index = indexCatalog(rawObjects);

  // Abort if ANY duplicate aom_id conflict exists anywhere in the catalog
  if (index.conflicts.size > 0) {
    throw new PriceSyncIntegrityError(
      'catalog_mapping_conflict',
      `Duplicate aom_id mappings detected in Square Sandbox: ${[...index.conflicts].join(', ')}`,
      { conflicts: [...index.conflicts] },
    );
  }

  // Verify every single one of the 11 website products maps cleanly with zero duplicates
  const resolved = new Map<string, { item: SquareItem; variation: SquareVariation }>();
  for (const p of PRODUCTS) {
    const itemKey = keys.product(p.id);
    const varKey = keys.variation(p.id);
    const sqItem = index.byKey.get(itemKey);
    const sqVar = index.byKey.get(varKey);

    if (!sqItem || sqItem.type !== 'ITEM') {
      throw new PriceSyncIntegrityError('missing_catalog_item', `Missing Square ITEM mapped to ${itemKey}.`, { aomId: p.id, itemKey });
    }
    if (!sqVar || sqVar.type !== 'ITEM_VARIATION') {
      throw new PriceSyncIntegrityError('missing_catalog_variation', `Missing Square ITEM_VARIATION mapped to ${varKey}.`, {
        aomId: p.id,
        varKey,
      });
    }
    const itemVars = (sqItem.item_data?.variations ?? []).filter((x) => !x.is_deleted);
    if (itemVars.length !== 1 || itemVars[0].id !== sqVar.id) {
      throw new PriceSyncIntegrityError(
        'unexpected_variation_structure',
        `Product ${p.id} has unexpected variation structure (${itemVars.length} variations) in Square Sandbox.`,
        { aomId: p.id, variationIds: itemVars.map((x) => x.id), expectedVariationId: sqVar.id },
      );
    }
    if (sqVar.item_variation_data?.item_id && sqVar.item_variation_data.item_id !== sqItem.id) {
      throw new PriceSyncIntegrityError(
        'variation_parent_mismatch',
        `Variation ${sqVar.id} does not belong to parent item ${sqItem.id}.`,
        { aomId: p.id, itemId: sqItem.id, variationId: sqVar.id },
      );
    }
    if (typeof sqVar.version !== 'number') {
      throw new PriceSyncIntegrityError('missing_variation_version', `Square variation ${sqVar.id} has no version.`, {
        aomId: p.id,
        variationId: sqVar.id,
      });
    }
    resolved.set(p.id, { item: sqItem, variation: sqVar });
  }

  const updates: PriceUpdatePreviewEntry[] = [];
  const objectsToUpsert: SquareVariation[] = [];

  for (const spec of APPROVED_SANDBOX_PRICE_UPDATES) {
    const pair = resolved.get(spec.aomId)!;
    const currentPriceCents = effectiveVariationPrice(pair.variation, locationId);
    const deltaCents = spec.targetPriceCents - currentPriceCents;
    const action = deltaCents === 0 ? 'already_matched' : 'update';
    updates.push({
      aomId: spec.aomId,
      websiteName: spec.expectedName,
      squareItemId: pair.item.id,
      squareItemName: pair.item.item_data?.name ?? spec.expectedName,
      squareVariationId: pair.variation.id,
      variationVersion: pair.variation.version!,
      currentPriceCents,
      targetPriceCents: spec.targetPriceCents,
      deltaCents,
      action,
    });
    if (action === 'update') {
      objectsToUpsert.push(buildUpdatedVariation(pair.variation, spec.targetPriceCents, currency, locationId));
    }
  }

  const excluded: ExcludedProductStatus[] = EXCLUDED_SANDBOX_PRODUCTS.map((spec) => {
    const pair = resolved.get(spec.aomId)!;
    const currentPriceCents = effectiveVariationPrice(pair.variation, locationId);
    return {
      aomId: spec.aomId,
      websiteName: spec.expectedName,
      squareItemId: pair.item.id,
      squareItemName: pair.item.item_data?.name ?? spec.expectedName,
      squareVariationId: pair.variation.id,
      variationVersion: pair.variation.version!,
      currentPriceCents,
      expectedPriceCents: spec.expectedPriceCents,
      untouched: true,
    };
  });

  const hash = await sha256Hex(
    JSON.stringify({
      locationId,
      currency,
      updates: updates.map((u) => ({
        aomId: u.aomId,
        squareItemId: u.squareItemId,
        squareVariationId: u.squareVariationId,
        variationVersion: u.variationVersion,
        currentPriceCents: u.currentPriceCents,
        targetPriceCents: u.targetPriceCents,
      })),
      excluded: excluded.map((e) => ({
        aomId: e.aomId,
        squareVariationId: e.squareVariationId,
        variationVersion: e.variationVersion,
        currentPriceCents: e.currentPriceCents,
      })),
    }),
  );

  return {
    mode: 'read_only_preview',
    environment: 'sandbox',
    locationId,
    currency,
    mappedCatalogObjects: index.byKey.size,
    conflictsCount: index.conflicts.size,
    updates,
    excluded,
    pendingUpdatesCount: objectsToUpsert.length,
    alreadyMatchedCount: updates.length - objectsToUpsert.length,
    hash,
    objectsToUpsert,
  };
}

export async function applyApprovedPriceSync(
  square: SquareClient,
  locationId: string,
  currency: string,
  confirmedHash: string,
): Promise<PriceSyncApplyResult> {
  if (square.environment !== 'sandbox') {
    throw new PriceSyncIntegrityError('sandbox_only', 'Approved price synchronization is restricted to Square Sandbox.');
  }

  const plan = await previewApprovedPriceSync(square, locationId, currency);
  if (plan.hash !== confirmedHash) {
    throw new PlanChangedError(plan.hash);
  }

  if (!plan.objectsToUpsert.length) {
    return {
      ok: true,
      environment: 'sandbox',
      locationId,
      currency,
      updatedCount: 0,
      hash: plan.hash,
      updates: plan.updates,
      excluded: plan.excluded,
    };
  }

  // Defense-in-depth validation of every single object sent to Square:
  // must be an existing ITEM_VARIATION with a real Square ID, numeric version,
  // mapped to one of the 8 approved products, and NEVER one of the 3 excluded products.
  const excludedVarIds = new Set(plan.excluded.map((e) => e.squareVariationId));
  const approvedVarIds = new Set(plan.updates.map((u) => u.squareVariationId));
  for (const obj of plan.objectsToUpsert) {
    if (obj.type !== 'ITEM_VARIATION') {
      throw new PriceSyncIntegrityError('invalid_upsert_type', `Refusing to upsert non-variation object type ${String(obj.type)}.`);
    }
    if (typeof obj.id !== 'string' || !obj.id || obj.id.startsWith('#')) {
      throw new PriceSyncIntegrityError('refusing_new_object', `Refusing to create new catalog object (${String(obj.id)}).`);
    }
    if (typeof obj.version !== 'number') {
      throw new PriceSyncIntegrityError('missing_version', `Refusing to upsert variation ${obj.id} without Square version check.`);
    }
    if (excludedVarIds.has(obj.id) || !approvedVarIds.has(obj.id)) {
      throw new PriceSyncIntegrityError('unauthorized_object', `Refusing to modify unauthorized variation ${obj.id}.`);
    }
    const aomAttr = Object.values(obj.custom_attribute_values ?? {}).find((v) => typeof v.string_value === 'string')?.string_value ?? '';
    const pid = aomAttr.replace(/^variation:/, '').replace(/:regular$/, '');
    if (EXCLUDED_IDS.has(pid) || !APPROVED_IDS.has(pid)) {
      throw new PriceSyncIntegrityError('unauthorized_product', `Refusing to modify unauthorized product ${pid || obj.id}.`);
    }
  }

  await square.batchUpsertCatalog(`aom-price-sync-${plan.hash.slice(0, 40)}`, [{ objects: plan.objectsToUpsert }]);

  return {
    ok: true,
    environment: 'sandbox',
    locationId,
    currency,
    updatedCount: plan.objectsToUpsert.length,
    hash: plan.hash,
    updates: plan.updates,
    excluded: plan.excluded,
  };
}

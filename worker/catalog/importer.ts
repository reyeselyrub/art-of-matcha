/**
 * Applies a previewed import plan to Square — create-only, all-or-nothing.
 *
 * The caller must pass the hash of the plan they reviewed. The plan is rebuilt from Square's
 * current state first; if anything changed since the preview, the hash differs and nothing is
 * written. The idempotency key is derived from the hash, so retrying the same import can never
 * create duplicates.
 */

import type { SquareClient } from '../square/client';
import { buildPlan, type ImportPlan } from './plan';
import { loadCatalogIndex } from './squareCatalog';

export class PlanChangedError extends Error {
  constructor(readonly currentHash: string) {
    super('The Square catalog changed since the preview. Run the preview again and confirm the new plan.');
    this.name = 'PlanChangedError';
  }
}

export interface ImportResult {
  created: number;
  idMappings: number;
  plan: ImportPlan;
}

export async function previewImport(square: SquareClient, locationId: string, currency: string): Promise<ImportPlan> {
  return buildPlan(await loadCatalogIndex(square), { locationId, currency });
}

export async function applyImport(square: SquareClient, locationId: string, currency: string, confirmedHash: string): Promise<ImportResult> {
  const plan = await previewImport(square, locationId, currency);
  if (plan.hash !== confirmedHash) throw new PlanChangedError(plan.hash);
  if (!plan.objects.length) return { created: 0, idMappings: 0, plan };
  // Defence in depth: refuse to send anything that isn't a brand-new object.
  for (const o of plan.objects) {
    if (typeof o.id !== 'string' || !o.id.startsWith('#')) throw new Error('Refusing to import: plan contains a non-new object.');
  }
  const res = await square.batchUpsertCatalog(`aom-catalog-import-${plan.hash.slice(0, 40)}`, [{ objects: plan.objects }]);
  return { created: res.idMappings.length, idMappings: res.idMappings.length, plan };
}

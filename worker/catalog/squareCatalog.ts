/**
 * Reads the Square catalog and indexes every object by its hidden `aom_id` custom attribute.
 *
 * Nothing here relies on names or prices to identify objects — only the attribute — so the
 * owner can freely rename/reprice in Square. Unmapped objects are indexed by name solely to
 * *warn* about likely duplicates before an import.
 */

import type { SquareClient } from '../square/client';
import { AOM_ATTRIBUTE_KEY } from './proposal';
import type {
  SquareCatalogObject,
  SquareCategory,
  SquareCustomAttributeDefinition,
  SquareItem,
  SquareModifier,
  SquareModifierList,
  SquareObjectBase,
  SquareVariation,
} from './types';

export type MappedObject = SquareItem | SquareVariation | SquareModifierList | SquareModifier | SquareCategory;

export interface CatalogIndex {
  /** id of our CUSTOM_ATTRIBUTE_DEFINITION (key "aom_id"), when it exists */
  definitionId?: string;
  /** aom_id → Square object (first one seen) */
  byKey: Map<string, MappedObject>;
  /** aom_ids found on more than one Square object */
  conflicts: Set<string>;
  byId: Map<string, MappedObject>;
  /** unmapped top-level objects by normalized name (type:name) → ids */
  unmappedByName: Map<string, string[]>;
  counts: { items: number; modifierLists: number; categories: number };
}

export const normName = (type: string, name: string | undefined) => `${type}:${(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}`;

/** Reads our attribute from an object, whatever map key Square uses for it. */
export function aomKeyOf(obj: SquareObjectBase, definitionId?: string): string | undefined {
  const values = obj.custom_attribute_values;
  if (!values) return undefined;
  for (const [mapKey, v] of Object.entries(values)) {
    const matches = (definitionId && v.custom_attribute_definition_id === definitionId) || mapKey === AOM_ATTRIBUTE_KEY || v.key === AOM_ATTRIBUTE_KEY;
    if (matches && typeof v.string_value === 'string' && v.string_value) return v.string_value;
  }
  return undefined;
}

export function indexCatalog(objects: SquareCatalogObject[]): CatalogIndex {
  const def = objects.find(
    (o): o is SquareCustomAttributeDefinition => o.type === 'CUSTOM_ATTRIBUTE_DEFINITION' && o.custom_attribute_definition_data?.key === AOM_ATTRIBUTE_KEY && !o.is_deleted,
  );
  const definitionId = def?.id;
  const idx: CatalogIndex = {
    definitionId,
    byKey: new Map(),
    conflicts: new Set(),
    byId: new Map(),
    unmappedByName: new Map(),
    counts: { items: 0, modifierLists: 0, categories: 0 },
  };

  const add = (o: MappedObject, topLevelName?: string) => {
    if (o.is_deleted) return;
    idx.byId.set(o.id, o);
    const key = aomKeyOf(o, definitionId);
    if (key) {
      if (idx.byKey.has(key) && idx.byKey.get(key)!.id !== o.id) idx.conflicts.add(key);
      else idx.byKey.set(key, o);
    } else if (topLevelName !== undefined) {
      const n = normName(o.type, topLevelName);
      idx.unmappedByName.set(n, [...(idx.unmappedByName.get(n) ?? []), o.id]);
    }
  };

  for (const o of objects) {
    if (o.is_deleted) continue;
    if (o.type === 'ITEM') {
      idx.counts.items++;
      add(o, o.item_data?.name);
      for (const v of o.item_data?.variations ?? []) add(v);
    } else if (o.type === 'MODIFIER_LIST') {
      idx.counts.modifierLists++;
      add(o, o.modifier_list_data?.name);
      for (const m of o.modifier_list_data?.modifiers ?? []) add(m);
    } else if (o.type === 'CATEGORY') {
      idx.counts.categories++;
      add(o, o.category_data?.name);
    }
  }
  return idx;
}

export const CATALOG_TYPES = ['ITEM', 'MODIFIER_LIST', 'CATEGORY', 'CUSTOM_ATTRIBUTE_DEFINITION'];

export async function loadCatalogIndex(square: SquareClient): Promise<CatalogIndex> {
  return indexCatalog(await square.listCatalog<SquareCatalogObject>(CATALOG_TYPES));
}

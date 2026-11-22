/**
 * Import planning: compare the website's proposed catalog with what is in Square and decide,
 * per object, what an import would do. The plan IS the preview — the importer applies exactly
 * the objects listed here, identified by a hash, and nothing else.
 *
 * Safety rules (enforced here and tested):
 *   - CREATE ONLY. Existing Square objects are never updated or deleted (Square upserts replace
 *     whole objects, so an "update" could silently wipe the owner's changes).
 *   - Never create a duplicate: if an unmapped Square object already has the same name, the
 *     entry is "review" and is skipped (a person decides whether to link or rename it).
 *   - Anything that depends on a skipped object (e.g. a drink whose milk list is in review)
 *     is "blocked" rather than created half-configured.
 */

import { AOM_ATTRIBUTE_KEY, buildProposal, type ProposedCatalog, type ProposedItem, type ProposedModifierList } from './proposal';
import { normName, type CatalogIndex } from './squareCatalog';
import type { SquareItem, SquareModifier, SquareVariation } from './types';

export type PlanAction = 'create' | 'mapped' | 'review' | 'blocked';
export type PlanObjectType = 'CUSTOM_ATTRIBUTE_DEFINITION' | 'CATEGORY' | 'MODIFIER_LIST' | 'MODIFIER' | 'ITEM' | 'ITEM_VARIATION';

export interface PlanEntry {
  key: string;
  type: PlanObjectType;
  name: string;
  action: PlanAction;
  squareId?: string;
  /** website (proposed) price, cents */
  proposedPrice?: number;
  /** Square's current price, cents (mapped objects) */
  squarePrice?: number | null;
  note?: string;
}

export interface ImportPlan {
  locationId: string;
  currency: string;
  entries: PlanEntry[];
  summary: Record<PlanAction, number>;
  /** mapped objects whose Square price differs from the website's (Square wins). */
  priceDifferences: PlanEntry[];
  /** The exact objects an import would send to Square (temporary "#" ids only). */
  objects: Record<string, unknown>[];
  /** SHA-256 of `objects` — the import must be confirmed with this value. */
  hash: string;
}

const DEF_TEMP_ID = '#aom_id_definition';
const tempId = (key: string) => '#' + key.replace(/[^A-Za-z0-9]+/g, '_');
const money = (amount: number, currency: string) => ({ amount, currency });
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function attr(key: string, definitionRef: string) {
  return {
    [AOM_ATTRIBUTE_KEY]: { key: AOM_ATTRIBUTE_KEY, custom_attribute_definition_id: definitionRef, type: 'STRING', string_value: key },
  };
}

const variationPrice = (v: SquareVariation | undefined) => v?.item_variation_data?.price_money?.amount ?? null;
const modifierPrice = (m: SquareModifier | undefined) => m?.modifier_data?.price_money?.amount ?? 0;

export async function buildPlan(
  index: CatalogIndex,
  opts: { locationId: string; currency: string; proposal?: ProposedCatalog },
): Promise<ImportPlan> {
  const proposal = opts.proposal ?? buildProposal();
  const { currency } = opts;
  const entries: PlanEntry[] = [];
  const objects: Record<string, unknown>[] = [];
  const defRef = index.definitionId ?? DEF_TEMP_ID;

  /** What each key resolves to for references: a real Square id, a temp id (created in this batch), or null (unavailable). */
  const ref = new Map<string, string | null>();

  const status = (key: string, type: PlanObjectType, name: string): { action: PlanAction; squareId?: string; note?: string } => {
    if (index.conflicts.has(key)) return { action: 'review', note: `This website id is attached to more than one Square object — keep one and remove the attribute from the others.` };
    const existing = index.byKey.get(key);
    if (existing) return { action: 'mapped', squareId: existing.id };
    const sameName = index.unmappedByName.get(normName(type, name));
    if (sameName?.length) return { action: 'review', note: `Square already has an unlinked ${type.toLowerCase().replace('_', ' ')} named "${name}" (${sameName.join(', ')}). Not creating a duplicate — decide whether to link it or rename.` };
    return { action: 'create' };
  };

  // 1. Our custom attribute definition
  if (index.definitionId) entries.push({ key: AOM_ATTRIBUTE_KEY, type: 'CUSTOM_ATTRIBUTE_DEFINITION', name: 'Art of Matcha website id', action: 'mapped', squareId: index.definitionId });
  else {
    entries.push({ key: AOM_ATTRIBUTE_KEY, type: 'CUSTOM_ATTRIBUTE_DEFINITION', name: 'Art of Matcha website id', action: 'create', note: 'Hidden from the seller; lets the website find its products after renames or price changes.' });
    objects.push({
      type: 'CUSTOM_ATTRIBUTE_DEFINITION',
      id: DEF_TEMP_ID,
      custom_attribute_definition_data: {
        type: 'STRING',
        name: 'Art of Matcha website id',
        description: 'Links this Square object to the Art of Matcha website. Managed by the website integration.',
        key: AOM_ATTRIBUTE_KEY,
        allowed_object_types: ['ITEM', 'ITEM_VARIATION', 'MODIFIER', 'MODIFIER_LIST', 'CATEGORY'],
        seller_visibility: 'SELLER_VISIBILITY_HIDDEN',
        app_visibility: 'APP_VISIBILITY_HIDDEN',
      },
    });
  }

  // 2. Categories
  for (const c of proposal.categories) {
    const s = status(c.key, 'CATEGORY', c.name);
    entries.push({ key: c.key, type: 'CATEGORY', name: c.name, ...s });
    if (s.action === 'mapped') ref.set(c.key, s.squareId!);
    else if (s.action === 'create') {
      ref.set(c.key, tempId(c.key));
      objects.push({ type: 'CATEGORY', id: tempId(c.key), present_at_all_locations: true, custom_attribute_values: attr(c.key, defRef), category_data: { name: c.name } });
    } else ref.set(c.key, null);
  }

  // 3. Modifier lists and their modifiers
  for (const list of proposal.modifierLists) planList(list);

  function planList(list: ProposedModifierList) {
    const s = status(list.key, 'MODIFIER_LIST', list.name);
    entries.push({ key: list.key, type: 'MODIFIER_LIST', name: list.name, ...s });
    if (s.action === 'review') {
      ref.set(list.key, null);
      for (const m of list.modifiers) entries.push({ key: m.key, type: 'MODIFIER', name: m.name, action: 'blocked', proposedPrice: m.price, note: 'Its modifier list needs review first.' });
      return;
    }
    if (s.action === 'create') {
      ref.set(list.key, tempId(list.key));
      objects.push({
        type: 'MODIFIER_LIST',
        id: tempId(list.key),
        present_at_all_locations: true,
        custom_attribute_values: attr(list.key, defRef),
        modifier_list_data: {
          name: list.name,
          selection_type: list.max === 1 ? 'SINGLE' : 'MULTIPLE',
          min_selected_modifiers: list.min,
          max_selected_modifiers: list.max,
          modifiers: list.modifiers.map((m) => ({
            type: 'MODIFIER',
            id: tempId(m.key),
            present_at_all_locations: true,
            custom_attribute_values: attr(m.key, defRef),
            modifier_data: { name: m.name, price_money: money(m.price, currency), ordinal: m.ordinal, on_by_default: m.onByDefault },
          })),
        },
      });
      for (const m of list.modifiers) entries.push({ key: m.key, type: 'MODIFIER', name: m.name, action: 'create', proposedPrice: m.price });
      return;
    }
    // mapped list: check each modifier; missing ones are added to the existing list (a new object, not an update)
    ref.set(list.key, s.squareId!);
    for (const m of list.modifiers) {
      const ms = status(m.key, 'MODIFIER', m.name);
      if (ms.action === 'mapped') {
        const sq = index.byKey.get(m.key) as SquareModifier;
        entries.push({ key: m.key, type: 'MODIFIER', name: sq.modifier_data?.name ?? m.name, action: 'mapped', squareId: ms.squareId, proposedPrice: m.price, squarePrice: modifierPrice(sq) });
      } else if (ms.action === 'review' && index.conflicts.has(m.key)) {
        entries.push({ key: m.key, type: 'MODIFIER', name: m.name, ...ms, proposedPrice: m.price });
      } else {
        entries.push({ key: m.key, type: 'MODIFIER', name: m.name, action: 'create', proposedPrice: m.price, note: 'Added to the existing modifier list.' });
        objects.push({
          type: 'MODIFIER',
          id: tempId(m.key),
          present_at_all_locations: true,
          custom_attribute_values: attr(m.key, defRef),
          modifier_data: { name: m.name, price_money: money(m.price, currency), ordinal: m.ordinal, on_by_default: m.onByDefault, modifier_list_id: s.squareId },
        });
      }
    }
  }

  // 4. Items and variations
  for (const item of proposal.items) planItem(item);

  function planItem(item: ProposedItem) {
    const s = status(item.key, 'ITEM', item.name);
    const missingLists = item.modifierListKeys.filter((k) => ref.get(k) == null);
    if (s.action === 'create' && missingLists.length) {
      entries.push({ key: item.key, type: 'ITEM', name: item.name, action: 'blocked', note: `Needs modifier list(s) under review first: ${missingLists.join(', ')}.` });
      for (const v of item.variations) entries.push({ key: v.key, type: 'ITEM_VARIATION', name: `${item.name} — ${v.name}`, action: 'blocked', proposedPrice: v.price });
      return;
    }
    entries.push({ key: item.key, type: 'ITEM', name: item.name, ...s });
    if (s.action === 'review') {
      for (const v of item.variations) entries.push({ key: v.key, type: 'ITEM_VARIATION', name: `${item.name} — ${v.name}`, action: 'blocked', proposedPrice: v.price, note: 'Its item needs review first.' });
      return;
    }
    if (s.action === 'create') {
      const itemTemp = tempId(item.key);
      const cat = ref.get(item.categoryKey);
      objects.push({
        type: 'ITEM',
        id: itemTemp,
        present_at_all_locations: true,
        custom_attribute_values: attr(item.key, defRef),
        item_data: {
          name: item.name,
          description_html: `<p>${escapeHtml(item.description)}</p>`,
          ...(cat ? { categories: [{ id: cat }] } : {}),
          variations: item.variations.map((v) => ({
            type: 'ITEM_VARIATION',
            id: tempId(v.key),
            present_at_all_locations: true,
            custom_attribute_values: attr(v.key, defRef),
            item_variation_data: { item_id: itemTemp, name: v.name, pricing_type: 'FIXED_PRICING', price_money: money(v.price, currency) },
          })),
          modifier_list_info: item.modifierListKeys.map((k) => {
            const list = proposal.modifierLists.find((l) => l.key === k)!;
            return { modifier_list_id: ref.get(k)!, enabled: true, min_selected_modifiers: list.min, max_selected_modifiers: list.max };
          }),
        },
      });
      for (const v of item.variations) entries.push({ key: v.key, type: 'ITEM_VARIATION', name: `${item.name} — ${v.name}`, action: 'create', proposedPrice: v.price });
      return;
    }
    // mapped item: check variations; report (never fix) missing modifier lists
    const sqItem = index.byKey.get(item.key) as SquareItem;
    const attached = new Set((sqItem.item_data?.modifier_list_info ?? []).map((i) => i.modifier_list_id));
    const notAttached = item.modifierListKeys.filter((k) => ref.get(k) && !attached.has(ref.get(k)!) && !String(ref.get(k)).startsWith('#'));
    const newLists = item.modifierListKeys.filter((k) => String(ref.get(k)).startsWith('#'));
    const notes = [
      ...(notAttached.length ? [`Not attached in Square: ${notAttached.join(', ')} — attach in the Square Dashboard if wanted.`] : []),
      ...(newLists.length ? [`New list(s) ${newLists.join(', ')} will be created but must be attached to this existing item in the Dashboard.`] : []),
    ];
    if (notes.length) entries[entries.length - 1].note = notes.join(' ');
    for (const v of item.variations) {
      const vs = status(v.key, 'ITEM_VARIATION', v.name);
      if (vs.action === 'mapped') {
        const sv = index.byKey.get(v.key) as SquareVariation;
        entries.push({ key: v.key, type: 'ITEM_VARIATION', name: `${item.name} — ${sv.item_variation_data?.name ?? v.name}`, action: 'mapped', squareId: vs.squareId, proposedPrice: v.price, squarePrice: variationPrice(sv) });
      } else if (vs.action === 'review' && index.conflicts.has(v.key)) {
        entries.push({ key: v.key, type: 'ITEM_VARIATION', name: `${item.name} — ${v.name}`, ...vs, proposedPrice: v.price });
      } else {
        entries.push({ key: v.key, type: 'ITEM_VARIATION', name: `${item.name} — ${v.name}`, action: 'create', proposedPrice: v.price, note: 'Added to the existing item.' });
        objects.push({
          type: 'ITEM_VARIATION',
          id: tempId(v.key),
          present_at_all_locations: true,
          custom_attribute_values: attr(v.key, defRef),
          item_variation_data: { item_id: sqItem.id, name: v.name, pricing_type: 'FIXED_PRICING', price_money: money(v.price, currency) },
        });
      }
    }
  }

  const summary: Record<PlanAction, number> = { create: 0, mapped: 0, review: 0, blocked: 0 };
  for (const e of entries) summary[e.action]++;
  const priceDifferences = entries.filter((e) => e.action === 'mapped' && e.proposedPrice !== undefined && e.squarePrice !== e.proposedPrice);

  return { locationId: opts.locationId, currency, entries, summary, priceDifferences, objects, hash: await sha256(JSON.stringify(objects)) };
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

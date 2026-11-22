/**
 * Builds the public menu from the indexed Square catalog.
 *
 * For every website product id it reports Square's price and availability at the configured
 * location. Availability rules (any one makes it unavailable):
 *   - not imported / mapping missing, or the same website id on several Square objects
 *   - item archived, or not offered at this location
 *   - variation sold out at this location (Square's read-only `sold_out`, honouring
 *     `sold_out_valid_until`), not at this location, or without a fixed price
 * Modifiers: sold out at this location, hidden from online ordering, or not at this location.
 *
 * Location price overrides win over the base price. Display copy, photos and colours are NOT
 * taken from Square — the website keeps those.
 */

import { PRODUCTS } from '../../src/data/catalog';
import { DEFAULT_VARIATION, keys, parseListKey, parseModifierKey } from './proposal';
import { aomKeyOf, type CatalogIndex } from './squareCatalog';
import type {
  LocationPresence,
  MenuGroup,
  MenuOption,
  MenuProduct,
  MenuVariation,
  PublicMenu,
  SquareItem,
  SquareModifier,
  SquareModifierList,
  SquareVariation,
  UnavailableReason,
} from './types';

export interface MenuContext {
  locationId: string;
  currency: string;
  environment: 'sandbox' | 'production';
  now?: Date;
}

export function presentAt(o: LocationPresence, locationId: string): boolean {
  if (o.present_at_all_locations === false) return (o.present_at_location_ids ?? []).includes(locationId);
  return !(o.absent_at_location_ids ?? []).includes(locationId);
}

function variationState(v: SquareVariation, ctx: MenuContext): { price: number | null; available: boolean; reason?: UnavailableReason } {
  const d = v.item_variation_data ?? {};
  const ov = d.location_overrides?.find((o) => o.location_id === ctx.locationId);
  const price = ov?.price_money?.amount ?? d.price_money?.amount ?? null;
  if (!presentAt(v, ctx.locationId)) return { price, available: false, reason: 'not_at_location' };
  if (ov?.sold_out) {
    const until = ov.sold_out_valid_until ? Date.parse(ov.sold_out_valid_until) : NaN;
    if (!(until <= (ctx.now ?? new Date()).getTime())) return { price, available: false, reason: 'sold_out' };
  }
  if (d.pricing_type === 'VARIABLE_PRICING' || price === null) return { price: null, available: false, reason: 'no_price' };
  return { price, available: true };
}

function optionFrom(m: SquareModifier, optionId: string, ctx: MenuContext, override?: { on_by_default?: boolean; hidden_online_override?: string }): MenuOption {
  const d = m.modifier_data ?? {};
  const ov = d.location_overrides?.find((o) => o.location_id === ctx.locationId);
  const price = ov?.price_money?.amount ?? d.price_money?.amount ?? 0;
  const hidden = override?.hidden_online_override === 'YES' || (override?.hidden_online_override !== 'NO' && d.hidden_online === true);
  let reason: UnavailableReason | undefined;
  if (!presentAt(m, ctx.locationId)) reason = 'not_at_location';
  else if (ov?.sold_out) reason = 'sold_out';
  else if (hidden) reason = 'hidden_online';
  const opt: MenuOption = { id: optionId, name: d.name ?? optionId, price, available: !reason };
  if (reason) opt.reason = reason;
  const onByDefault = override?.on_by_default ?? d.on_by_default;
  if (onByDefault) opt.onByDefault = true;
  return opt;
}

/** Square: -1 (or unset) on the item defers to the list; 0 / -1 mean "none required" / "no limit". */
const resolveLimit = (itemValue: number | undefined, listValue: number | undefined) => {
  const v = itemValue === undefined || itemValue === -1 ? listValue : itemValue;
  return v && v > 0 ? v : 0;
};

function groupsFor(item: SquareItem, index: CatalogIndex, ctx: MenuContext): MenuGroup[] {
  const groups: MenuGroup[] = [];
  for (const info of item.item_data?.modifier_list_info ?? []) {
    if (info.enabled === false) continue;
    const list = index.byId.get(info.modifier_list_id) as SquareModifierList | undefined;
    if (!list || list.type !== 'MODIFIER_LIST') continue;
    const listKey = aomKeyOf(list, index.definitionId);
    const kind = listKey ? parseListKey(listKey) : null;
    // Lists the website doesn't know about (added by the owner in Square) are not shown online.
    if (!kind || groups.some((g) => g.kind === kind)) continue;
    const overrides = new Map((info.modifier_overrides ?? []).map((o) => [o.modifier_id, o]));
    const options: MenuOption[] = [];
    const modifiers = [...(list.modifier_list_data?.modifiers ?? [])].sort((x, y) => (x.modifier_data?.ordinal ?? 0) - (y.modifier_data?.ordinal ?? 0));
    for (const m of modifiers) {
      if (m.is_deleted) continue;
      const mk = aomKeyOf(m, index.definitionId);
      const parsed = mk ? parseModifierKey(mk) : null;
      if (!parsed || parsed.kind !== kind || options.some((o) => o.id === parsed.optionId)) continue;
      options.push(optionFrom(m, parsed.optionId, ctx, overrides.get(m.id)));
    }
    groups.push({
      kind,
      name: list.modifier_list_data?.name ?? kind,
      min: resolveLimit(info.min_selected_modifiers, list.modifier_list_data?.min_selected_modifiers),
      max: resolveLimit(info.max_selected_modifiers, list.modifier_list_data?.max_selected_modifiers),
      options,
    });
  }
  // Square doesn't guarantee the order of an item's modifier lists; keep the website's order.
  return groups.sort((a, b) => GROUP_ORDER.indexOf(a.kind) - GROUP_ORDER.indexOf(b.kind));
}

const GROUP_ORDER: MenuGroup['kind'][] = ['milk', 'sweetness', 'extras'];

export function buildMenu(index: CatalogIndex, ctx: MenuContext): PublicMenu {
  const products: MenuProduct[] = PRODUCTS.map((p) => {
    const key = keys.product(p.id);
    const unavailable = (reason: UnavailableReason, name = p.name): MenuProduct => ({ id: p.id, name, available: false, reason, price: null, variations: [], groups: [] });
    if (index.conflicts.has(key)) return unavailable('mapping_conflict');
    const item = index.byKey.get(key) as SquareItem | undefined;
    if (!item || item.type !== 'ITEM') return unavailable('not_in_square');
    const name = item.item_data?.name ?? p.name;

    const variations: MenuVariation[] = [];
    for (const v of item.item_data?.variations ?? []) {
      if (v.is_deleted) continue;
      const vk = aomKeyOf(v, index.definitionId);
      const m = vk ? /^variation:([^:]+):([a-z0-9-]+)$/.exec(vk) : null;
      if (!m || m[1] !== p.id) continue;
      const conflict = index.conflicts.has(vk!);
      const st = variationState(v, ctx);
      const mv: MenuVariation = { id: m[2], name: v.item_variation_data?.name ?? m[2], price: st.price, available: st.available && !conflict };
      if (conflict) mv.reason = 'mapping_conflict';
      else if (st.reason) mv.reason = st.reason;
      variations.push(mv);
    }
    const def = variations.find((v) => v.id === DEFAULT_VARIATION) ?? variations[0];

    let reason: UnavailableReason | undefined;
    if (item.item_data?.is_archived) reason = 'archived';
    else if (!presentAt(item, ctx.locationId)) reason = 'not_at_location';
    else if (!def) reason = 'not_in_square';
    else if (!def.available) reason = def.reason;

    const out: MenuProduct = { id: p.id, name, available: !reason, price: def?.available ? def.price : null, variations, groups: groupsFor(item, index, ctx) };
    if (reason) out.reason = reason;
    return out;
  });

  return {
    source: 'square',
    environment: ctx.environment,
    currency: ctx.currency,
    fetchedAt: (ctx.now ?? new Date()).toISOString(),
    stale: false,
    products,
  };
}

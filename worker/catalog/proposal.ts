/**
 * The website menu (src/data/catalog.ts) expressed as a proposed Square catalog.
 *
 * Every object gets a stable `aom_id` key. Keys only ever use website ids, never names or
 * prices, so the owner can rename and reprice in Square without breaking the mapping.
 *
 *   category:<CategoryId>                 category:cloud
 *   product:<pid>                          product:strawberry-cloud
 *   variation:<pid>:<variationId>          variation:strawberry-cloud:regular
 *   modlist:milk:<base>-base               modlist:milk:oat-base
 *   milk:<base>-base:<MilkId>              milk:oat-base:almond
 *   modlist:sweetness / sweet:<level>      sweet:extra-sweet
 *   modlist:extras    / extra:<ExtraId>    extra:sfoam
 *
 * Prices here are the website's current (design) prices: a PROPOSAL for the owner to approve,
 * used only when creating missing objects. After import, Square's prices are authoritative.
 */

import { CATEGORIES, DRINKS, EXTRAS, MILKS, PRODUCTS, SWEETNESS, type MilkId, type Sweetness } from '../../src/data/catalog';
import type { MenuGroupKind } from './types';

export const AOM_ATTRIBUTE_KEY = 'aom_id';
export const DEFAULT_VARIATION = 'regular';

export const sweetSlug = (s: Sweetness | string) => String(s).toLowerCase().replace(/\s+/g, '-');

export const keys = {
  category: (id: string) => `category:${id}`,
  product: (pid: string) => `product:${pid}`,
  variation: (pid: string, v: string = DEFAULT_VARIATION) => `variation:${pid}:${v}`,
  milkList: (base: MilkId | string) => `modlist:milk:${base}-base`,
  milk: (base: MilkId | string, milk: MilkId | string) => `milk:${base}-base:${milk}`,
  sweetnessList: () => 'modlist:sweetness',
  sweet: (s: Sweetness | string) => `sweet:${sweetSlug(s)}`,
  extrasList: () => 'modlist:extras',
  extra: (id: string) => `extra:${id}`,
};

export interface ProposedModifier {
  key: string;
  /** website option id (MilkId / Sweetness / ExtraId) */
  optionId: string;
  name: string;
  price: number;
  onByDefault: boolean;
  ordinal: number;
}

export interface ProposedModifierList {
  key: string;
  kind: MenuGroupKind;
  name: string;
  min: number;
  /** 0 = no limit */
  max: number;
  modifiers: ProposedModifier[];
}

export interface ProposedVariation {
  key: string;
  id: string;
  name: string;
  price: number;
}

export interface ProposedItem {
  key: string;
  pid: string;
  name: string;
  description: string;
  categoryKey: string;
  variations: ProposedVariation[];
  /** keys of the modifier lists attached, in display order */
  modifierListKeys: string[];
}

export interface ProposedCategory {
  key: string;
  id: string;
  name: string;
}

export interface ProposedCatalog {
  categories: ProposedCategory[];
  modifierLists: ProposedModifierList[];
  items: ProposedItem[];
}

const milkBases = (): MilkId[] => [...new Set(DRINKS.map((d) => d.baseMilk))];

/** One milk list per base milk: the base milk is free (it's in the recipe), others cost their surcharge. */
function milkList(base: MilkId): ProposedModifierList {
  const baseName = MILKS.find((m) => m.id === base)?.name ?? base;
  return {
    key: keys.milkList(base),
    kind: 'milk',
    name: `Milk (${baseName.replace(/ Milk$/, '').toLowerCase()} base)`,
    min: 1,
    max: 1,
    modifiers: MILKS.map((m, i) => ({
      key: keys.milk(base, m.id),
      optionId: m.id,
      name: m.name,
      price: m.id === base ? 0 : m.price,
      onByDefault: m.id === base,
      ordinal: i + 1,
    })),
  };
}

export function buildProposal(): ProposedCatalog {
  const modifierLists: ProposedModifierList[] = [
    ...milkBases().map(milkList),
    {
      key: keys.sweetnessList(),
      kind: 'sweetness',
      name: 'Sweetness',
      min: 1,
      max: 1,
      modifiers: SWEETNESS.map((s, i) => ({ key: keys.sweet(s), optionId: s, name: s, price: 0, onByDefault: s === 'Regular', ordinal: i + 1 })),
    },
    {
      key: keys.extrasList(),
      kind: 'extras',
      name: 'Add-ons',
      min: 0,
      max: 0,
      modifiers: EXTRAS.map((e, i) => ({ key: keys.extra(e.id), optionId: e.id, name: e.name, price: e.price, onByDefault: false, ordinal: i + 1 })),
    },
  ];

  const items: ProposedItem[] = PRODUCTS.map((p) => ({
    key: keys.product(p.id),
    pid: p.id,
    name: p.name,
    description: p.desc,
    categoryKey: keys.category(p.cat),
    variations: [{ key: keys.variation(p.id), id: DEFAULT_VARIATION, name: 'Regular', price: p.price }],
    modifierListKeys: p.type === 'drink' ? [keys.milkList(p.baseMilk), keys.sweetnessList(), keys.extrasList()] : [],
  }));

  return {
    categories: CATEGORIES.map((c) => ({ key: keys.category(c.id), id: c.id, name: c.name })),
    modifierLists,
    items,
  };
}

/** Reverse lookup used when reading Square: which website option does a modifier key stand for? */
export function parseModifierKey(key: string): { kind: MenuGroupKind; optionId: string } | null {
  let m = /^milk:[a-z]+-base:([a-z]+)$/.exec(key);
  if (m) return { kind: 'milk', optionId: m[1] };
  m = /^sweet:([a-z-]+)$/.exec(key);
  if (m) {
    const s = SWEETNESS.find((x) => sweetSlug(x) === m![1]);
    return s ? { kind: 'sweetness', optionId: s } : null;
  }
  m = /^extra:([a-z]+)$/.exec(key);
  if (m) return { kind: 'extras', optionId: m[1] };
  return null;
}

export function parseListKey(key: string): MenuGroupKind | null {
  if (key.startsWith('modlist:milk:')) return 'milk';
  if (key === keys.sweetnessList()) return 'sweetness';
  if (key === keys.extrasList()) return 'extras';
  return null;
}

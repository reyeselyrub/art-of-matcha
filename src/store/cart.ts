import { useMemo } from 'react';
import { SITE, STORAGE_KEYS } from '../config/site';
import { EXTRAS, MILKS, findProduct, isDrink, type Product } from '../data/catalog';
import { lineKey, optionsLabel, sanitizeConfig, type DrinkConfig } from '../domain/drinkConfig';
import { clamp01, syncMinis, topZ, type Mini } from '../domain/minis';
import { totalsOf, type Cents, type Totals } from '../domain/money';
import { createStore, useStore } from '../lib/createStore';
import { local, readJSON, removeKey, writeJSON } from '../lib/storage';
import { liveUnitPrice, menuStore, type LiveMenuPricing } from './menu';

/**
 * Basket state. Only identities and quantities are stored — names, prices and labels are
 * always derived from the catalogue, so stale or edited storage can never change a price.
 */
export interface CartLine {
  key: string;
  pid: string;
  config: DrinkConfig | null;
  qty: number;
}

export interface CartState {
  lines: CartLine[];
  minis: Mini[];
}

export interface ResolvedLine extends CartLine {
  product: Product;
  name: string;
  opts: string;
  unit: Cents;
  lineTotal: Cents;
}

interface PersistedV2 {
  version: 2;
  lines: { pid: string; config: unknown; qty: number }[];
  minis: Mini[];
}

const MAX = SITE.maxQtyPerLine;
const clampQty = (n: number) => Math.max(0, Math.min(MAX, Math.floor(n)));

/* ---------- loading, validation & migration ---------- */

function normaliseLines(raw: unknown): CartLine[] {
  if (!Array.isArray(raw)) return [];
  const out: CartLine[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const { pid, config, cfg, qty } = r as Record<string, unknown>;
    if (typeof pid !== 'string') continue;
    const product = findProduct(pid);
    if (!product) continue;
    const q = clampQty(Number(qty));
    if (!q) continue;
    const conf = isDrink(product) ? sanitizeConfig(pid, config ?? cfg) : null;
    const key = lineKey(pid, conf);
    const existing = out.find((l) => l.key === key);
    if (existing) existing.qty = clampQty(existing.qty + q);
    else out.push({ key, pid, config: conf, qty: q });
  }
  return out;
}

function normaliseMinis(raw: unknown): Mini[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is Mini => !!m && typeof m === 'object' && typeof m.id === 'string' && typeof m.key === 'string')
    .map((m) => ({ id: m.id, key: m.key, x: clamp01(Number(m.x) || 0), y: clamp01(Number(m.y) || 0), z: Math.max(0, Math.floor(Number(m.z) || 0)) }));
}

export function loadCart(storage: Storage | undefined = local()): CartState {
  const v2 = readJSON<PersistedV2>(storage, STORAGE_KEYS.cart);
  if (v2 && v2.version === 2) {
    const lines = normaliseLines(v2.lines);
    return { lines, minis: syncMinis(lines, normaliseMinis(v2.minis)) };
  }
  // One-time migration from the design prototype (aom_cart_v1 / aom_minis_v1).
  const legacy = readJSON(storage, STORAGE_KEYS.legacyCart);
  if (legacy) {
    const lines = normaliseLines(legacy);
    const state = { lines, minis: syncMinis(lines, normaliseMinis(readJSON(storage, STORAGE_KEYS.legacyMinis))) };
    persist(state, storage);
    removeKey(storage, STORAGE_KEYS.legacyCart);
    removeKey(storage, STORAGE_KEYS.legacyMinis);
    return state;
  }
  return { lines: [], minis: [] };
}

function persist(state: CartState, storage: Storage | undefined = local()) {
  const data: PersistedV2 = {
    version: 2,
    lines: state.lines.map((l) => ({ pid: l.pid, config: l.config, qty: l.qty })),
    minis: state.minis,
  };
  writeJSON(storage, STORAGE_KEYS.cart, data);
}

/* ---------- store ---------- */

export const cartStore = createStore<CartState>(loadCart());

cartStore.subscribe(() => persist(cartStore.get()));

// Keep several open tabs in sync.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEYS.cart) cartStore.set(loadCart());
  });
}

const commit = (lines: CartLine[], drop?: { key: string; x: number; y: number } | null) =>
  cartStore.set((s) => ({ lines, minis: syncMinis(lines, s.minis, drop) }));

/* ---------- actions ---------- */

export interface AddResult {
  key: string;
  /** units actually added (may be less than requested at the per-line limit) */
  added: number;
}

/** Add `qty` of a product. Drinks without an explicit config use the recipe defaults. */
export function addItem(pid: string, config: DrinkConfig | null, qty = 1, drop?: { x: number; y: number }): AddResult | null {
  const product = findProduct(pid);
  if (!product) return null;
  const conf = isDrink(product) ? sanitizeConfig(pid, config && config.pid === pid ? config : null) : null;
  const key = lineKey(pid, conf);
  const lines = cartStore.get().lines.map((l) => ({ ...l }));
  const existing = lines.find((l) => l.key === key);
  const before = existing?.qty ?? 0;
  const after = clampQty(before + qty);
  if (existing) existing.qty = after;
  else if (after > 0) lines.push({ key, pid, config: conf, qty: after });
  commit(lines, drop ? { key, ...drop } : null);
  return { key, added: after - before };
}

export function changeQty(key: string, delta: number): void {
  const lines = cartStore.get().lines
    .map((l) => (l.key === key ? { ...l, qty: clampQty(l.qty + delta) } : l))
    .filter((l) => l.qty > 0);
  commit(lines);
}

export function removeLine(key: string): void {
  commit(cartStore.get().lines.filter((l) => l.key !== key));
}

/** Replace a line's options (edit from basket). Merges with an identical line if one exists. */
export function updateLineConfig(oldKey: string, config: DrinkConfig, qty?: number): string | null {
  const state = cartStore.get();
  const old = state.lines.find((l) => l.key === oldKey);
  if (!old) return null;
  const conf = sanitizeConfig(old.pid, config);
  const key = lineKey(old.pid, conf);
  const newQty = clampQty(qty ?? old.qty);
  let lines = state.lines.map((l) => ({ ...l }));
  const target = lines.find((l) => l.key === key && l.key !== oldKey);
  if (target) {
    target.qty = clampQty(target.qty + newQty);
    lines = lines.filter((l) => l.key !== oldKey);
  } else {
    lines = lines.map((l) => (l.key === oldKey ? { key, pid: old.pid, config: conf, qty: newQty } : l));
  }
  // carry the illustrations over to the new key so they stay where the customer put them
  cartStore.set({ lines, minis: syncMinis(lines, state.minis.map((m) => (m.key === oldKey ? { ...m, key } : m))) });
  return key;
}

export function clearCart(): void {
  cartStore.set({ lines: [], minis: [] });
}

export function moveMini(id: string, x: number, y: number, bringToFront = true): void {
  cartStore.set((s) => {
    const z = bringToFront ? topZ(s.minis) : undefined;
    return { ...s, minis: s.minis.map((m) => (m.id === id ? { ...m, x: clamp01(x), y: clamp01(y), z: z ?? m.z } : m)) };
  });
}

/* ---------- selectors / hooks ---------- */

export const resolveLine = (l: CartLine, pricing: LiveMenuPricing = menuStore.get()): ResolvedLine | null => {
  const product = findProduct(l.pid);
  if (!product) return null;
  const unit = liveUnitPrice(product, l.config, MILKS, EXTRAS, pricing);
  return { ...l, product, name: product.name, opts: optionsLabel(product, l.config), unit, lineTotal: unit * l.qty };
};

export interface CartSummary {
  lines: ResolvedLine[];
  count: number;
  totals: Totals;
}

export const summarise = (lines: readonly CartLine[], pricing: LiveMenuPricing = menuStore.get()): CartSummary => {
  const resolved = lines.map((l) => resolveLine(l, pricing)).filter((l): l is ResolvedLine => l !== null);
  const subtotal = resolved.reduce((a, l) => a + l.lineTotal, 0);
  return { lines: resolved, count: resolved.reduce((a, l) => a + l.qty, 0), totals: totalsOf(subtotal) };
};

export function useCart(): CartSummary {
  const lines = useStore(cartStore, (s) => s.lines);
  const pricing = useStore(menuStore, (s) => s);
  return useMemo(() => summarise(lines, pricing), [lines, pricing]);
}

export const useMinis = (): Mini[] => useStore(cartStore, (s) => s.minis);

export const MAX_QTY_PER_LINE = MAX;

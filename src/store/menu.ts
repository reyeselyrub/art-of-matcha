import type { PublicMenu } from '../../worker/catalog/types';
import { isDrink, type ExtraId, type MilkId, type Product } from '../data/catalog';
import type { DrinkConfig } from '../domain/drinkConfig';
import type { Cents } from '../domain/money';
import { createStore, useStore } from '../lib/createStore';
import { fetchMenu } from '../services/menuService';
import { demoModeStore } from './demoMode';

const DEMO_SANDBOX_KEY = 'aom_demo_owner_sandbox_v1';

interface DemoCatalogOverrides {
  productPrices: Record<string, number>;
  productAvailability: Record<string, boolean>;
}

/**
 * Reads per-visitor demo catalog overrides directly from `sessionStorage` without statically
 * importing `demoStaffSandbox.ts` (keeps staff demo & policy code 100% out of public bundles).
 * Strictly returns `null` whenever `PUBLIC_DEMO_MODE` is false.
 */
function readDemoCatalogOverridesFromSession(): DemoCatalogOverrides | null {
  if (!demoModeStore.get().active) return null;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(DEMO_SANDBOX_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      version?: number;
      expiresAt?: number;
      catalogItems?: { id?: string; priceCents?: number; available?: boolean }[];
    } | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.expiresAt !== 'number' ||
      Date.now() > parsed.expiresAt ||
      !Array.isArray(parsed.catalogItems)
    ) {
      return null;
    }
    const productPrices: Record<string, number> = {};
    const productAvailability: Record<string, boolean> = {};
    for (const item of parsed.catalogItems) {
      if (typeof item?.id !== 'string') continue;
      if (typeof item.priceCents === 'number') productPrices[item.id] = item.priceCents;
      if (typeof item.available === 'boolean') productAvailability[item.id] = item.available;
    }
    return { productPrices, productAvailability };
  } catch {
    return null;
  }
}

/**
 * Runtime Square-authoritative menu pricing store.
 *
 * - Keeps all approved website names, descriptions, photography, and visual styling in
 *   `src/data/catalog.ts`, while overlaying live prices from `GET /api/menu` (Square Catalog).
 * - When the Worker API is running, Square prices override local defaults everywhere (menu cards,
 *   home sections, product page, search dialog, drink builder, basket, and checkout).
 * - If the API is unreachable (e.g., offline static Vite preview), falls back gracefully to
 *   the synced local defaults and exposes `status: 'unavailable'` so checkout can warn honestly.
 */

export type LiveMenuStatus = 'idle' | 'loading' | 'live' | 'unavailable';

export interface LiveMenuPricing {
  status: LiveMenuStatus;
  stale: boolean;
  fetchedAt: string | null;
  productPrices: Record<string, Cents>;
  productAvailability: Record<string, boolean>;
  /** Per-product milk modifier prices keyed by `<pid>:<milkId>` */
  milkPrices: Record<string, Cents>;
  /** Extra add-on prices keyed by `<extraId>` */
  extraPrices: Record<string, Cents>;
}

const INITIAL: LiveMenuPricing = {
  status: 'idle',
  stale: false,
  fetchedAt: null,
  productPrices: {},
  productAvailability: {},
  milkPrices: {},
  extraPrices: {},
};

let basePricing: LiveMenuPricing = INITIAL;

function computeEffectivePricing(base: LiveMenuPricing): LiveMenuPricing {
  const demoOverrides = readDemoCatalogOverridesFromSession();
  if (!demoOverrides) return base;
  return {
    ...base,
    productPrices: {
      ...base.productPrices,
      ...demoOverrides.productPrices,
    },
    productAvailability: {
      ...base.productAvailability,
      ...demoOverrides.productAvailability,
    },
  };
}

function setBasePricing(next: LiveMenuPricing | ((prev: LiveMenuPricing) => LiveMenuPricing)): void {
  basePricing = typeof next === 'function' ? next(basePricing) : next;
  menuStore.set(computeEffectivePricing(basePricing));
}

export const menuStore = createStore<LiveMenuPricing>(computeEffectivePricing(INITIAL));

/** Called by `demoStaffSandbox.ts` after demo catalog edits or reset to refresh `/menu` live. */
export function syncDemoMenuOverlay(): void {
  if (demoModeStore.get().active) {
    menuStore.set(computeEffectivePricing(basePricing));
  }
}

demoModeStore.subscribe(() => {
  menuStore.set(computeEffectivePricing(basePricing));
});

let inflight: Promise<void> | null = null;

export function applyPublicMenu(menu: PublicMenu): void {
  const productPrices: Record<string, Cents> = {};
  const productAvailability: Record<string, boolean> = {};
  const milkPrices: Record<string, Cents> = {};
  const extraPrices: Record<string, Cents> = {};

  for (const p of menu.products) {
    productAvailability[p.id] = Boolean(p.available);
    if (typeof p.price === 'number') {
      productPrices[p.id] = p.price;
    }
    for (const g of p.groups) {
      if (g.kind === 'milk') {
        for (const opt of g.options) {
          milkPrices[`${p.id}:${opt.id}`] = opt.price;
        }
      } else if (g.kind === 'extras') {
        for (const opt of g.options) {
          extraPrices[opt.id] = opt.price;
        }
      }
    }
  }

  setBasePricing({
    status: 'live',
    stale: Boolean(menu.stale),
    fetchedAt: menu.fetchedAt,
    productPrices,
    productAvailability,
    milkPrices,
    extraPrices,
  });
}

export function resetLiveMenu(): void {
  inflight = null;
  setBasePricing(INITIAL);
}

/** Loads live Square prices from GET /api/menu. Deduplicates concurrent calls. */
export async function loadLiveMenu(force = false, fetchFn: typeof fetch = fetch): Promise<void> {
  const cur = basePricing;
  if (!force && (cur.status === 'live' || cur.status === 'loading')) return inflight ?? undefined;
  if (inflight && !force) return inflight;

  setBasePricing((s) => ({ ...s, status: 'loading' }));
  const task = (async () => {
    try {
      const data = await fetchMenu(fetchFn);
      applyPublicMenu(data);
    } catch {
      setBasePricing((s) => ({
        ...s,
        status: Object.keys(s.productPrices).length > 0 ? 'live' : 'unavailable',
        stale: Object.keys(s.productPrices).length > 0 ? true : s.stale,
      }));
    }
  })();
  inflight = task;
  void task.finally(() => {
    if (inflight === task) inflight = null;
  });
  return task;
}

/** Authoritative base price of a product (live Square price when loaded, synced fallback otherwise). */
export function liveProductPrice(product: Product, pricing: LiveMenuPricing = menuStore.get()): Cents {
  const live = pricing.productPrices[product.id];
  return typeof live === 'number' ? live : product.price;
}

/** Authoritative milk surcharge for a drink (live Square modifier price when loaded). */
export function liveMilkPrice(
  productId: string,
  milkId: MilkId,
  baseMilk: MilkId,
  fallbackPrice: Cents,
  pricing: LiveMenuPricing = menuStore.get(),
): Cents {
  const live = pricing.milkPrices[`${productId}:${milkId}`];
  if (typeof live === 'number') return live;
  return milkId === baseMilk ? 0 : fallbackPrice;
}

/** Authoritative extra add-on price (live Square modifier price when loaded). */
export function liveExtraPrice(extraId: ExtraId, fallbackPrice: Cents, pricing: LiveMenuPricing = menuStore.get()): Cents {
  const live = pricing.extraPrices[extraId];
  return typeof live === 'number' ? live : fallbackPrice;
}

/** Authoritative unit price of a product + drink options using live Square prices when available. */
export function liveUnitPrice(
  product: Product,
  config: DrinkConfig | null | undefined,
  milks: readonly { id: MilkId; price: Cents }[],
  extras: readonly { id: ExtraId; price: Cents }[],
  pricing: LiveMenuPricing = menuStore.get(),
): Cents {
  let total = liveProductPrice(product, pricing);
  if (!isDrink(product) || !config) return total;
  const milk = milks.find((m) => m.id === config.milk);
  if (milk) total += liveMilkPrice(product.id, config.milk, product.baseMilk, milk.price, pricing);
  for (const e of extras) {
    if (config.extras[e.id]) total += liveExtraPrice(e.id, e.price, pricing);
  }
  return total;
}

export function useLiveMenu(): LiveMenuPricing {
  return useStore(menuStore, (s) => s);
}

/** True unless Square Catalog explicitly marks this product unavailable/sold out. */
export function liveProductAvailable(productId: string, pricing: LiveMenuPricing = menuStore.get()): boolean {
  const flag = pricing.productAvailability[productId];
  return flag === undefined ? true : flag;
}

export function useProductPrice(product: Product): Cents {
  return useStore(menuStore, (s) => liveProductPrice(product, s));
}

export function useProductAvailable(productId: string): boolean {
  return useStore(menuStore, (s) => liveProductAvailable(productId, s));
}

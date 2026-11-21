import {
  EXTRAS,
  MILKS,
  SWEETNESS,
  findProduct,
  isDrink,
  type DrinkProduct,
  type ExtraId,
  type MilkId,
  type Product,
  type Sweetness,
} from '../data/catalog';
import type { Cents } from './money';

/** A customer's choices for one drink. */
export interface DrinkConfig {
  pid: string;
  milk: MilkId;
  sweet: Sweetness;
  extras: Partial<Record<ExtraId, boolean>>;
}

export const defaultConfig = (product: DrinkProduct): DrinkConfig => ({
  pid: product.id,
  milk: product.baseMilk,
  sweet: 'Regular',
  extras: {},
});

export const selectedExtras = (c: DrinkConfig): ExtraId[] =>
  EXTRAS.map((e) => e.id).filter((id) => c.extras[id]);

/** Unit price of a product, including drink options. */
export const unitPrice = (product: Product, config?: DrinkConfig | null): Cents => {
  if (!isDrink(product) || !config) return product.price;
  let total = product.price;
  const milk = MILKS.find((m) => m.id === config.milk);
  if (milk && config.milk !== product.baseMilk) total += milk.price;
  for (const e of EXTRAS) if (config.extras[e.id]) total += e.price;
  return total;
};

/** Human-readable summary, e.g. "Oat Milk · Light sweetness · + Extra Matcha Shot". */
export const optionsLabel = (product: Product, config?: DrinkConfig | null): string => {
  if (!isDrink(product) || !config) return '';
  const parts = [MILKS.find((m) => m.id === config.milk)?.name ?? ''];
  if (config.sweet !== 'Regular') parts.push(config.sweet === 'Unsweetened' ? 'Unsweetened' : `${config.sweet} sweetness`);
  for (const e of EXTRAS) {
    if (config.extras[e.id]) parts.push(product.includes.includes(e.id) ? `Extra portion of ${e.name}` : `+ ${e.name}`);
  }
  return parts.join(' · ');
};

/**
 * Stable identity of a basket line. Same product + same options => same line.
 * Format kept identical to the design prototype so existing saved baskets migrate cleanly.
 */
export const lineKey = (pid: string, config?: DrinkConfig | null): string =>
  pid + '|' + (config ? JSON.stringify({ m: config.milk, s: config.sweet, e: selectedExtras(config).slice().sort() }) : '');

/** Validate untrusted data (storage, URLs) into a DrinkConfig for the given product, or null. */
export const sanitizeConfig = (pid: string, raw: unknown): DrinkConfig | null => {
  const product = findProduct(pid);
  if (!product || !isDrink(product)) return null;
  const base = defaultConfig(product);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const milk = MILKS.some((m) => m.id === r.milk) ? (r.milk as MilkId) : base.milk;
  const sweet = SWEETNESS.includes(r.sweet as Sweetness) ? (r.sweet as Sweetness) : base.sweet;
  const extras: DrinkConfig['extras'] = {};
  if (r.extras && typeof r.extras === 'object') {
    for (const e of EXTRAS) if ((r.extras as Record<string, unknown>)[e.id] === true) extras[e.id] = true;
  }
  return { pid, milk, sweet, extras };
};

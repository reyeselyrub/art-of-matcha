/**
 * Site-wide settings (these were the design tool's editable props).
 */
export const SITE = {
  /** Length of the scroll-driven hero, in viewport heights (desktop). Mobile uses 75% of this. */
  heroScrollLength: 600,
  /** Subtle film-grain overlay across the whole site. */
  showGrain: true,
  /** Grain strength (the design specifies 0.09). Lower = subtler, 0 = off. */
  grainOpacity: 0.09,
  /** Below this width (px) the layout switches to mobile. */
  mobileBreakpoint: 820,
  /** At or above this width the hero shows its stage list. */
  heroStagesMinWidth: 900,
  /** Maximum quantity of a single basket line. */
  maxQtyPerLine: 20,
} as const;

export const STORAGE_KEYS = {
  cart: 'aom_cart_v2',
  legacyCart: 'aom_cart_v1',
  legacyMinis: 'aom_minis_v1',
  lastOrder: 'aom_last_order_v1',
} as const;

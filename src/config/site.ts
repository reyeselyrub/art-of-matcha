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
  /**
   * How scroll progress maps onto the hero frame sequence, so the stage list
   * (empty cup → milk → ice → matcha → foam → obsession) matches what's in the cup.
   * Pairs of [scroll progress 0–1, position in the sequence 0–1]; values in between are interpolated.
   * Tuned for the Google Flow animation (235 frames: milk 1–40, ice 40–78, matcha 78–125, foam 125–235).
   */
  heroFrameTimeline: [
    [0, 0],
    [0.12, 7 / 234],
    [0.3, 39 / 234],
    [0.45, 77 / 234],
    [0.65, 124 / 234],
    [0.84, 199 / 234],
    [1, 1],
  ] as ReadonlyArray<readonly [number, number]>,
  /** Maximum quantity of a single basket line. */
  maxQtyPerLine: 20,
} as const;

export const STORAGE_KEYS = {
  cart: 'aom_cart_v2',
  legacyCart: 'aom_cart_v1',
  legacyMinis: 'aom_minis_v1',
  lastOrder: 'aom_last_order_v1',
  checkoutSession: 'aom_checkout_session_v1',
} as const;

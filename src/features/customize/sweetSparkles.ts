import type { Sweetness } from '../../data/catalog';

/**
 * "Sugar magic" for the builder preview: how sweetness looks.
 *
 * SPARKLES is one hand-placed arrangement, in priority order; each sweetness level shows
 * the first N of them, so more sweetness only ever *adds* sparkle (nothing jumps around).
 * Coordinates are in the preview's SVG units (the cup is 300 × 410; the rim is at y ≈ 30),
 * so sparkles sit around the top of the drink and drift into it without covering it.
 *
 * To tune: change SPARKLE_COUNT, or move/add entries in SPARKLES.
 */

export type SparkleShape = 'star' | 'diamond' | 'dot';
export type SparkleMotion = 'twinkle' | 'fall';

export interface Sparkle {
  x: number;
  y: number;
  /** radius-ish size in SVG units */
  size: number;
  shape: SparkleShape;
  tone: 'gold' | 'blush' | 'sugar';
  motion: SparkleMotion;
  /** seconds */
  delay: number;
  duration: number;
}

export const SPARKLE_COUNT: Record<Sweetness, number> = {
  Unsweetened: 0,
  Light: 3,
  Regular: 7,
  'Extra Sweet': 14,
};

export const SPARKLE_TONES: Record<Sparkle['tone'], { fill: string; stroke: string }> = {
  gold: { fill: '#EBCB86', stroke: '#C29A52' }, // soft honey gold
  blush: { fill: '#F1C3C8', stroke: '#D48E98' }, // strawberry blush
  sugar: { fill: '#FFFFFF', stroke: '#B9A47C' }, // a grain of sugar
};

export const SPARKLES: readonly Sparkle[] = [
  // Light: a few glints at the rim and one grain of sugar
  { x: 214, y: -10, size: 14, shape: 'star', tone: 'gold', motion: 'twinkle', delay: 0, duration: 3.2 },
  { x: 58, y: -4, size: 9, shape: 'diamond', tone: 'blush', motion: 'twinkle', delay: 1.1, duration: 3.6 },
  { x: 150, y: 30, size: 3.8, shape: 'dot', tone: 'sugar', motion: 'fall', delay: 0.4, duration: 4.2 },
  // Regular: a balanced sprinkle around the top of the drink
  { x: -16, y: 70, size: 11, shape: 'star', tone: 'blush', motion: 'twinkle', delay: 0.7, duration: 3.8 },
  { x: 196, y: 28, size: 3.4, shape: 'dot', tone: 'sugar', motion: 'fall', delay: 1.9, duration: 4.6 },
  { x: 314, y: 96, size: 9, shape: 'diamond', tone: 'gold', motion: 'twinkle', delay: 2.2, duration: 3.4 },
  { x: 118, y: -32, size: 10, shape: 'star', tone: 'gold', motion: 'twinkle', delay: 1.5, duration: 3.0 },
  // Extra Sweet: the most sparkle, still airy
  { x: -22, y: 152, size: 9, shape: 'diamond', tone: 'gold', motion: 'twinkle', delay: 2.6, duration: 3.5 },
  { x: 104, y: 26, size: 3.2, shape: 'dot', tone: 'sugar', motion: 'fall', delay: 2.8, duration: 4.0 },
  { x: 318, y: 172, size: 12, shape: 'star', tone: 'blush', motion: 'twinkle', delay: 1.2, duration: 3.9 },
  { x: 240, y: 26, size: 3.4, shape: 'dot', tone: 'sugar', motion: 'fall', delay: 3.4, duration: 4.4 },
  { x: 168, y: -40, size: 8, shape: 'diamond', tone: 'blush', motion: 'twinkle', delay: 0.9, duration: 3.1 },
  { x: 66, y: 24, size: 3, shape: 'dot', tone: 'sugar', motion: 'fall', delay: 1.4, duration: 4.8 },
  { x: 300, y: 34, size: 8, shape: 'star', tone: 'gold', motion: 'twinkle', delay: 0.3, duration: 2.8 },
];

/** The sparkles to draw for a sweetness level. */
export const sparklesFor = (sweet: Sweetness): readonly Sparkle[] => SPARKLES.slice(0, SPARKLE_COUNT[sweet] ?? 0);

/** SVG path for a soft four-point star / small diamond, centred on 0,0. */
export function sparklePath(shape: SparkleShape, r: number): string {
  if (shape === 'diamond') return `M0 ${-r} L${r * 0.62} 0 L0 ${r} L${-r * 0.62} 0 Z`;
  // four-point star with gently curved (hand-drawn) sides
  const k = r * 0.16;
  return `M0 ${-r} Q${k} ${-k} ${r} 0 Q${k} ${k} 0 ${r} Q${-k} ${k} ${-r} 0 Q${-k} ${-k} 0 ${-r} Z`;
}

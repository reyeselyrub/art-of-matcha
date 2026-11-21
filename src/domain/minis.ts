/**
 * Placement of the miniature illustrations inside the basket.
 * Positions are normalised 0..1 inside the basket's "loading area".
 * Logic ported from the approved prototype.
 */
export interface Mini {
  id: string;
  /** basket line key this illustration belongs to */
  key: string;
  x: number;
  y: number;
  z: number;
}

export type Rng = () => number;

export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

const newId = (rng: Rng) => 'm' + Math.floor(rng() * 36 ** 7).toString(36).padStart(7, '0');

/** Pick the grid spot farthest from existing minis (with a little jitter). */
export function freeSpot(minis: readonly Mini[], rng: Rng = Math.random): { x: number; y: number } {
  let best = { x: 0.5, y: 0.5 };
  let bestDist = -1;
  for (const y of [0.2, 0.55, 0.9]) {
    for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const c = { x: clamp01(x + (rng() - 0.5) * 0.06), y: clamp01(y + (rng() - 0.5) * 0.08) };
      const d = minis.length ? Math.min(...minis.map((m) => Math.hypot((m.x - c.x) * 1.6, m.y - c.y))) : 1;
      if (d > bestDist) {
        bestDist = d;
        best = c;
      }
    }
  }
  return best;
}

/**
 * Make the minis match the basket: one illustration per unit of quantity.
 * Existing positions are kept; new ones go to `drop` (if given for that line) or a free spot.
 */
export function syncMinis(
  lines: readonly { key: string; qty: number }[],
  minis: readonly Mini[],
  drop?: { key: string; x: number; y: number } | null,
  rng: Rng = Math.random,
): Mini[] {
  let out = minis.filter((m) => lines.some((l) => l.key === m.key));
  for (const line of lines) {
    const mine = out.filter((m) => m.key === line.key);
    if (mine.length > line.qty) {
      const remove = new Set(mine.slice(line.qty).map((m) => m.id));
      out = out.filter((m) => !remove.has(m.id));
    }
    for (let i = mine.length; i < line.qty; i++) {
      const pos = drop && drop.key === line.key && i === mine.length ? { x: drop.x, y: drop.y } : freeSpot(out, rng);
      const z = out.reduce((a, m) => Math.max(a, m.z), 0) + 1;
      out.push({ id: newId(rng), key: line.key, x: pos.x, y: pos.y, z });
    }
  }
  return out;
}

export const topZ = (minis: readonly Mini[]): number => minis.reduce((a, m) => Math.max(a, m.z), 0) + 1;

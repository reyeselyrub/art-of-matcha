/**
 * Scroll timeline of the hero, ported 1:1 from the approved design.
 * `p` is scroll progress through the hero section, 0 → 1.
 */
import { HERO_CAPTIONS } from '../../data/content';

export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** smoothstep between a and b */
export const ss = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** 0 outside (a,b), ramps to 1 within 0.025 of each edge — used for pour streams */
export const bump = (a: number, b: number, x: number) => (x <= a || x >= b ? 0 : Math.min(1, (x - a) / 0.025, (b - x) / 0.025));

/** Stage index 0–5: empty cup, milk, ice, matcha, foam, obsession. */
export const stageAt = (p: number) => (p < 0.12 ? 0 : p < 0.3 ? 1 : p < 0.45 ? 2 : p < 0.65 ? 3 : p < 0.84 ? 4 : 5);

/** Piecewise-linear map from scroll progress to sequence position, using [p, t] key pairs. */
export function frameAt(p: number, keys: ReadonlyArray<readonly [number, number]>): number {
  if (keys.length < 2) return clamp01(p);
  const x = clamp01(p);
  for (let i = 1; i < keys.length; i++) {
    const [p0, t0] = keys[i - 1];
    const [p1, t1] = keys[i];
    if (x <= p1) return p1 === p0 ? t1 : t0 + ((x - p0) / (p1 - p0)) * (t1 - t0);
  }
  return keys[keys.length - 1][1];
}

/** Elements of the hero, looked up by their data-h attribute. */
export type HeroEls = Partial<Record<string, HTMLElement[]>>;

/** Apply progress `p` to the hero. `drawFrames` is used instead of the CSS cup when a frame sequence exists. */
export function applyHero(H: HeroEls, stages: ArrayLike<HTMLElement>, p: number, drawFrames?: (p: number) => void) {
  const one = (k: string) => H[k]?.[0];
  const set = (k: string, st: Partial<CSSStyleDeclaration>) => {
    const n = one(k);
    if (n) Object.assign(n.style, st);
  };
  const milk = ss(0.12, 0.3, p);
  const mat = ss(0.45, 0.63, p);
  const foam = ss(0.65, 0.82, p);
  const fin = ss(0.84, 0.95, p);
  const t1 = 1 - ss(0.03, 0.12, p);
  const intro = 1 - ss(0.015, 0.145, p);
  const veil = 1 - ss(0.135, 0.18, p);
  const outro = ss(0.82, 0.96, p);
  const stage = stageAt(p);

  const sticky = one('sticky');
  if (sticky) {
    sticky.style.setProperty('--hero-intro', intro.toFixed(4));
    sticky.style.setProperty('--hero-veil', veil.toFixed(4));
    sticky.style.setProperty('--hero-outro', outro.toFixed(4));
  }

  if (drawFrames) drawFrames(p);
  else if (one('milk')) {
    set('milk', { height: 54 * milk + '%' });
    set('matcha', { height: 30 * mat + '%', bottom: 54 - 8 * mat + '%' });
    set('foam', { height: 18 * foam + '%' });
    const cr = ss(0.74, 0.83, p);
    set('crown', { opacity: cr > 0 ? '1' : '0', transform: `scaleY(${cr})` });
    (H.ice ?? []).forEach((n, i) => {
      const f = ss(0.3 + i * 0.028, 0.4 + i * 0.028, p);
      const r = [8, -12, 16, -6][i];
      n.style.opacity = f > 0 ? '1' : '0';
      n.style.transform = `translateY(${(-(1 - f) * 900).toFixed(1)}%) rotate(${(r + (1 - f) * 50).toFixed(1)}deg)`;
    });
    const level = foam > 0 ? 76 + 18 * foam : mat > 0 ? 54 + 22 * mat : 54 * milk;
    let col = '#FBF5EA';
    let w = '5%';
    let op = bump(0.12, 0.3, p);
    if (p >= 0.3 && p < 0.64) {
      col = '#6F8A42';
      w = '3.6%';
      op = bump(0.45, 0.63, p);
    } else if (p >= 0.64) {
      col = '#EFC3C7';
      w = '11%';
      op = bump(0.65, 0.81, p);
    }
    set('stream', { bottom: level + '%', background: col, width: w, opacity: String(op) });
    set('cup', { transform: `scale(${1 + 0.05 * fin})` });
  }
  // handwritten stage caption (beside the CSS cup, or under the frame sequence)
  const cap = one('cap');
  if (cap) {
    if (HERO_CAPTIONS[stage]) cap.textContent = HERO_CAPTIONS[stage];
    cap.style.opacity = stage > 0 && stage < 5 ? '1' : '0';
  }
  set('t1', { opacity: String(t1), transform: `translateY(${(-28 * (1 - t1)).toFixed(1)}px)`, pointerEvents: t1 > 0.5 ? 'auto' : 'none' });
  set('t6', { opacity: String(fin), transform: `translateY(${(28 * (1 - fin)).toFixed(1)}px)`, pointerEvents: fin > 0.5 ? 'auto' : 'none' });
  set('ind', { opacity: String(1 - ss(0, 0.05, p)) });
  set('bar', { width: (p * 100).toFixed(2) + '%' });
  Array.from(stages).forEach((n, i) => {
    n.style.opacity = String(i === stage ? 1 : i < stage ? 0.85 : 0.72);
  });
}

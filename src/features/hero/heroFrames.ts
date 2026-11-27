/**
 * Lightweight hero poster exports + lazy loader for the full 235-frame manifest.
 * Keeps `index-*.js` ~50 KB smaller across every route while painting frame 1
 * immediately as the high-priority LCP <img> poster.
 */
import posterFull from '../../assets/hero/frames/hero-0001.webp?url';
import posterSmall from '../../assets/hero/frames-sm/hero-0001.webp?url';
import type { HeroFrameSets } from './useHeroScroll';

export const HERO_POSTER_FULL = posterFull;
export const HERO_POSTER_SMALL = posterSmall;
export const HAS_HERO_SEQUENCE = Boolean(posterFull || posterSmall);

let manifestPromise: Promise<HeroFrameSets> | null = null;

export function loadHeroFrameSets(): Promise<HeroFrameSets> {
  if (!manifestPromise) {
    manifestPromise = import('./heroFrameManifest').then((m) => m.HERO_FRAME_SETS);
  }
  return manifestPromise;
}

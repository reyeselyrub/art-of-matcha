import { useEffect, useState } from 'react';
import { SITE } from '../config/site';
import s from './Grain.module.css';

/** Generates a lightweight 64×64 monochrome noise tile once per session (cached in module scope). */
let cachedNoiseTile: string | null | undefined;
function makeNoise(): string | null {
  if (cachedNoiseTile !== undefined) return cachedNoiseTile;
  try {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    if (!ctx) return (cachedNoiseTile = null);
    const d = ctx.createImageData(size, size);
    for (let i = 0; i < d.data.length; i += 4) {
      const v = (Math.random() * 255) | 0;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
      d.data[i + 3] = 255;
    }
    ctx.putImageData(d, 0, 0);
    return (cachedNoiseTile = c.toDataURL('image/png'));
  } catch {
    return (cachedNoiseTile = null);
  }
}

/** Subtle full-viewport film grain (multiply blend), covering the whole screen edge to edge. */
export function Grain() {
  const [tile, setTile] = useState<string | null>(() => (cachedNoiseTile ?? null));
  useEffect(() => {
    if (!SITE.showGrain || SITE.grainOpacity <= 0 || tile) return;
    setTile(makeNoise());
  }, [tile]);
  if (!SITE.showGrain || SITE.grainOpacity <= 0) return null;
  return <div className={s.grain} aria-hidden="true" style={{ opacity: SITE.grainOpacity, backgroundImage: tile ? `url(${tile})` : 'none' }} />;
}

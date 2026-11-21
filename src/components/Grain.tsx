import { useEffect, useState } from 'react';
import { SITE } from '../config/site';
import s from './Grain.module.css';

/** Generates the 160×160 monochrome noise tile once per page load. */
function makeNoise(): string | null {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 160;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const d = ctx.createImageData(160, 160);
    for (let i = 0; i < d.data.length; i += 4) {
      const v = (Math.random() * 255) | 0;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
      d.data[i + 3] = 255;
    }
    ctx.putImageData(d, 0, 0);
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** Subtle full-viewport film grain (multiply blend), covering the whole screen edge to edge. */
export function Grain() {
  const [tile, setTile] = useState<string | null>(null);
  useEffect(() => setTile(makeNoise()), []);
  if (!SITE.showGrain || SITE.grainOpacity <= 0) return null;
  return <div className={s.grain} aria-hidden="true" style={{ opacity: SITE.grainOpacity, backgroundImage: tile ? `url(${tile})` : 'none' }} />;
}

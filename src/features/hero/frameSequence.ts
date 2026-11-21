/**
 * Scroll-controlled image sequence for the hero (e.g. frames exported from the Google Flow video).
 * Frames load coarse-to-fine (every 16th, then 8th, 4th, 2nd, all) so scrubbing works almost
 * immediately, and the nearest loaded frame is drawn while the rest stream in.
 */
export interface FrameSequence {
  draw(p: number): void;
  dispose(): void;
}

export function createFrameSequence(urls: readonly string[], canvas: HTMLCanvasElement, onProgress?: (pct: number) => void): FrameSequence {
  const n = urls.length;
  const frames: (HTMLImageElement & { ok?: boolean })[] = new Array(n);
  let loaded = 0;
  let current = 0;
  let lastP = 0;
  let disposed = false;

  const order: number[] = [];
  const seen = new Set<number>();
  for (const step of [16, 8, 4, 2, 1]) {
    for (let i = 0; i < n; i += step) {
      if (!seen.has(i)) {
        seen.add(i);
        order.push(i);
      }
    }
  }

  function draw(p: number) {
    lastP = p;
    if (!n) return;
    const idx = Math.round(p * (n - 1));
    current = idx;
    let img: HTMLImageElement | null = null;
    for (let d = 0; d < n && !img; d++) {
      for (const j of [idx - d, idx + d]) {
        const f = frames[j];
        if (f && f.ok) {
          img = f;
          break;
        }
      }
    }
    if (!img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(canvas.clientWidth * dpr);
    const ch = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const sc = Math.min(cw / img.naturalWidth, ch / img.naturalHeight, dpr);
    const w = img.naturalWidth * sc;
    const h = img.naturalHeight * sc;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
  }

  let k = 0;
  const next = () => {
    if (disposed || k >= order.length) return;
    const i = order[k++];
    const img = new Image() as HTMLImageElement & { ok?: boolean };
    img.decoding = 'async';
    img.onload = img.onerror = () => {
      if (disposed) return;
      img.ok = img.naturalWidth > 0;
      loaded++;
      onProgress?.(Math.round((loaded / n) * 100));
      if (loaded === 1 || Math.abs(i - current) <= 2) draw(lastP);
      next();
    };
    img.src = urls[i];
    frames[i] = img;
  };
  for (let c = 0; c < 6; c++) next(); // 6 parallel downloads

  return {
    draw,
    dispose: () => {
      disposed = true;
    },
  };
}

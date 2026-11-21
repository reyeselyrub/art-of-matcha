/**
 * Scroll-controlled image sequence for the hero (frames exported from the Google Flow video).
 *
 * Loading: frame 1 loads immediately (so the cup is visible at once); the rest start once the
 * page is idle, coarse-to-fine (every 16th, then 8th, 4th, 2nd, all) and, within each pass,
 * nearest to where the visitor currently is — so scrubbing works within moments and the frames
 * you're about to see arrive first. Nothing is downloaded twice.
 *
 * Drawing: the nearest already-loaded frame is drawn, so there are never blank frames; redraws
 * are skipped when nothing changed, which keeps scrolling smooth.
 */
export interface FrameSequence {
  /** Show the frame at sequence position `t` (0 = first frame, 1 = last). */
  draw(t: number): void;
  /** Pause/resume background loading (the first coarse pass always completes). */
  setActive(active: boolean): void;
  dispose(): void;
}

interface Options {
  /** called with 0–100 while the first coarse pass loads (enough to scrub), then 100 */
  onReady?: (pct: number) => void;
  /** parallel downloads */
  concurrency?: number;
}

type Frame = HTMLImageElement & { ok?: boolean };

const PASSES = [16, 8, 4, 2, 1];

const whenIdle = (fn: () => void) => {
  const go = () => ('requestIdleCallback' in window ? window.requestIdleCallback(fn, { timeout: 1200 }) : setTimeout(fn, 200));
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go, { once: true });
};

export function createFrameSequence(urls: readonly string[], canvas: HTMLCanvasElement, { onReady, concurrency = 4 }: Options = {}): FrameSequence {
  const n = urls.length;
  const frames: Frame[] = new Array(n);
  const requested = new Set<number>();
  const coarse = new Set(Array.from({ length: n }, (_, i) => i).filter((i) => i % PASSES[0] === 0 || i === n - 1));
  let coarseLoaded = 0;
  let current = 0;
  let drawnImg: Frame | null = null;
  let drawnSize = '';
  let inFlight = 0;
  let disposed = false;
  let active = true;
  const ctx = canvas.getContext('2d');

  function nearestLoaded(idx: number): Frame | null {
    for (let d = 0; d < n; d++) {
      const a = frames[idx - d];
      if (a?.ok) return a;
      const b = frames[idx + d];
      if (b?.ok) return b;
    }
    return null;
  }

  function paint(force = false) {
    if (!ctx) return;
    const img = nearestLoaded(current);
    if (!img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(canvas.clientWidth * dpr);
    const ch = Math.round(canvas.clientHeight * dpr);
    if (!cw || !ch) return;
    const size = cw + 'x' + ch;
    if (!force && img === drawnImg && size === drawnSize) return; // nothing changed
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    // cover-fit (frames are square, so this is a straight scale for the square canvas)
    const sc = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
    const w = img.naturalWidth * sc;
    const h = img.naturalHeight * sc;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
    drawnImg = img;
    drawnSize = size;
    canvas.dataset.frame = String(frames.indexOf(img) + 1); // which frame is on screen (handy for debugging/tests)
  }

  /** Next frame to fetch: earliest pass first, nearest to the current position within it. */
  function pick(): number {
    for (const step of PASSES) {
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < n; i += step) {
        if (requested.has(i)) continue;
        const d = Math.abs(i - current);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (step === PASSES[0] && !requested.has(n - 1) && Math.abs(n - 1 - current) < bestD) best = n - 1;
      if (best >= 0) return best;
    }
    return -1;
  }

  function load(i: number, then?: () => void) {
    requested.add(i);
    inFlight++;
    const img = new Image() as Frame;
    img.decoding = 'async';
    img.onload = img.onerror = () => {
      inFlight--;
      if (disposed) return;
      img.ok = img.naturalWidth > 0;
      if (coarse.has(i)) {
        coarseLoaded++;
        onReady?.(Math.round((coarseLoaded / coarse.size) * 100));
      }
      // redraw only if this frame is closer to where we are than what's on screen
      const onScreen = drawnImg ? frames.indexOf(drawnImg) : -1;
      if (onScreen < 0 || Math.abs(i - current) < Math.abs(onScreen - current)) paint();
      then?.();
    };
    img.src = urls[i];
    frames[i] = img;
  }

  const pump = () => {
    while (!disposed && inFlight < concurrency) {
      if (!active && coarseLoaded >= coarse.size) return; // hero off-screen: wait
      const i = pick();
      if (i < 0) return;
      load(i, pump);
    }
  };

  if (n) {
    load(0); // poster frame right away
    whenIdle(pump);
  }

  return {
    draw(t: number) {
      if (!n) return;
      const idx = Math.max(0, Math.min(n - 1, Math.round(t * (n - 1))));
      if (idx !== current) current = idx;
      paint();
    },
    setActive(on: boolean) {
      active = on;
      if (on) pump();
    },
    dispose() {
      disposed = true;
      frames.forEach((f) => {
        if (f && !f.complete) f.src = ''; // cancel pending downloads
      });
    },
  };
}

/**
 * Which frames to use for this screen: the small set when the canvas needs ≤ 620 device pixels
 * (or the visitor asked to save data), and every second frame on phones / save-data for long sequences.
 */
export function chooseFrames(full: readonly string[], small: readonly string[], canvasCssWidth: number, isPhone: boolean): string[] {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  const saveData = !!conn?.saveData;
  const needPx = canvasCssWidth * Math.min(window.devicePixelRatio || 1, 2);
  const hasSmall = small.length > 0 && small.length === full.length;
  let urls = hasSmall && (needPx <= 620 || saveData) ? [...small] : [...full];
  if ((isPhone || saveData) && urls.length > 120) urls = urls.filter((_, i) => i % 2 === 0 || i === urls.length - 1);
  return urls;
}

/**
 * Scroll-controlled 235-frame hero image sequence (frames exported from Google Flow).
 *
 * Performance, Deduplication & Memory Architecture:
 *   1. Initial paint: ONLY Frame 0 (or the final frame under prefers-reduced-motion) loads
 *      eagerly via the LCP `<img fetchpriority="high">` poster and is reused directly as
 *      `frames[0]` so Frame 0 is never downloaded twice.
 *   2. Engagement-gated sliding-window progressive loading: once the visitor actually scrolls
 *      the hero, a 16-frame coarse anchor pass (`i % 16 === 0` + last frame) streams first so
 *      scrubbing anywhere along the 235-frame timeline is immediately smooth, followed by
 *      fine-detail frames strictly inside a sliding window (`±fetchWindowRadius`) around the
 *      current scroll position. All 235 frames remain intact at full target resolution; zero
 *      frames are removed, and background downloads stop when the visitor stops or scrolls past.
 *   3. Zero layout thrashing: canvas CSS dimensions are cached via ResizeObserver instead of
 *      reading `clientWidth`/`clientHeight` on every `onload` or `rAF` tick.
 *   4. Bounded mobile memory without evict-refetch thrashing: `maxResidentFrames` (64 on mobile)
 *      is strictly larger than `coarse.size + (2 * fetchWindowRadius + 1)` (16 + 37 = 53), so
 *      evicted distant frames are never immediately re-requested. References are dropped cleanly
 *      for GC without mutating `img.src = ''`.
 */
export interface FrameSequence {
  /** Show the frame at sequence position `t` (0 = first frame, 1 = last). */
  draw(t: number): void;
  /** Begin progressive frame loading (called on first hero scroll/wheel/touchmove). */
  engage(): void;
  /** Pause/resume background loading (the first coarse pass always completes once engaged). */
  setActive(active: boolean): void;
  dispose(): void;
}

interface Options {
  /** called with 0–100 while the first coarse pass loads (enough to scrub), then 100 */
  onReady?: (pct: number) => void;
  /** parallel downloads */
  concurrency?: number;
  /** Reduced-motion optimization: load ONLY the final finished frame instead of all 235 frames. */
  singleFrameOnly?: boolean;
  /** Start progressive loading immediately (e.g., when visitor lands mid-scroll via restoration). */
  startEngaged?: boolean;
  /** Already-rendered Frame 0 poster <img> element to reuse without a duplicate network request. */
  initialFrame0?: HTMLImageElement | null;
  /** Sliding fine-detail window radius around `current` (0 = fetch all frames eagerly). */
  fetchWindowRadius?: number;
  /** Optional resident decoded-image cap for mobile memory stability (0 = unlimited on desktop). */
  maxResidentFrames?: number;
}

type Frame = HTMLImageElement & { ok?: boolean };

const PASSES = [16, 8, 4, 2, 1];

/** Session-scoped cache of already-decoded frame URLs to prevent duplicate downloads across resizes/navigation. */
const decodedCache = new Map<string, Frame>();
const MAX_CACHE_DESKTOP = 240;
const MAX_CACHE_MOBILE = 64;

function rememberDecoded(url: string, img: Frame, cap: number) {
  if (decodedCache.has(url)) {
    decodedCache.delete(url);
  }
  decodedCache.set(url, img);
  while (decodedCache.size > cap) {
    const oldestKey = decodedCache.keys().next().value;
    if (oldestKey === undefined) break;
    decodedCache.delete(oldestKey);
  }
}

export function createFrameSequence(
  urls: readonly string[],
  canvas: HTMLCanvasElement,
  {
    onReady,
    concurrency = 4,
    singleFrameOnly = false,
    startEngaged = false,
    initialFrame0 = null,
    fetchWindowRadius = 28,
    maxResidentFrames = 0,
  }: Options = {},
): FrameSequence {
  const n = urls.length;
  const frames: (Frame | undefined)[] = new Array(n);
  const requested = new Set<number>();
  const resident = new Set<number>();
  const coarse = new Set(
    Array.from({ length: n }, (_, i) => i).filter((i) => i % PASSES[0] === 0 || i === n - 1),
  );
  const cacheCap = maxResidentFrames > 0 ? Math.min(MAX_CACHE_MOBILE, maxResidentFrames) : MAX_CACHE_DESKTOP;
  // Guarantee eviction cap can never collide with coarse anchors + active fetch window
  const effectiveRadius =
    maxResidentFrames > 0
      ? Math.max(8, Math.min(fetchWindowRadius, Math.floor((maxResidentFrames - coarse.size - 2) / 2)))
      : fetchWindowRadius;

  let coarseLoaded = 0;
  let current = 0;
  let drawnIndex = -1;
  let drawnSize = '';
  let inFlight = 0;
  let disposed = false;
  let active = true;
  let engaged = startEngaged;
  const ctx = canvas.getContext('2d');

  // Cache CSS size via ResizeObserver to eliminate forced synchronous layouts during scroll/load
  let cssW = canvas.clientWidth;
  let cssH = canvas.clientHeight;
  const ro =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          if (rect && rect.width > 0 && rect.height > 0) {
            cssW = rect.width;
            cssH = rect.height;
            paint();
          }
        })
      : null;
  ro?.observe(canvas);

  function nearestLoadedIndex(idx: number): number {
    for (let d = 0; d < n; d++) {
      if (idx - d >= 0 && frames[idx - d]?.ok) return idx - d;
      if (idx + d < n && frames[idx + d]?.ok) return idx + d;
    }
    return -1;
  }

  function evictDistantFramesIfNeeded() {
    if (!maxResidentFrames || resident.size <= maxResidentFrames) return;
    // Never evict coarse anchors, frame 0, final frame, drawn frame, or active fetch window
    const candidates: number[] = [];
    for (const idx of resident) {
      if (
        idx === drawnIndex ||
        idx === current ||
        idx === 0 ||
        idx === n - 1 ||
        coarse.has(idx) ||
        Math.abs(idx - current) <= effectiveRadius + 2
      ) {
        continue;
      }
      candidates.push(idx);
    }
    candidates.sort((a, b) => Math.abs(b - current) - Math.abs(a - current));
    const excess = resident.size - maxResidentFrames;
    for (let k = 0; k < excess && k < candidates.length; k++) {
      const idx = candidates[k];
      const img = frames[idx];
      if (img) {
        img.onload = img.onerror = null;
      }
      // Drop reference cleanly for GC without mutating img.src = '' (which can trigger spurious requests)
      frames[idx] = undefined;
      resident.delete(idx);
      requested.delete(idx);
      // Remove from session cache too if no other resident index shares the same deduplicated URL
      const evictedUrl = urls[idx];
      let shared = false;
      for (const other of resident) {
        if (urls[other] === evictedUrl) {
          shared = true;
          break;
        }
      }
      if (!shared) decodedCache.delete(evictedUrl);
    }
  }

  function paint(force = false) {
    if (!ctx) return;
    const idx = nearestLoadedIndex(current);
    if (idx < 0) return;
    const img = frames[idx];
    if (!img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rawCw = Math.round((cssW || canvas.clientWidth) * dpr);
    const rawCh = Math.round((cssH || canvas.clientHeight) * dpr);
    if (!rawCw || !rawCh) return;
    // Never allocate a canvas backing store larger than the source frame's native pixels (saves GPU RAM on 2x iPads with zero quality loss)
    const down = Math.min(1, img.naturalWidth / rawCw, img.naturalHeight / rawCh);
    const cw = Math.max(1, Math.round(rawCw * down));
    const ch = Math.max(1, Math.round(rawCh * down));
    const size = cw + 'x' + ch;
    if (!force && idx === drawnIndex && size === drawnSize) return;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const sc = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
    const w = img.naturalWidth * sc;
    const h = img.naturalHeight * sc;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
    drawnIndex = idx;
    drawnSize = size;
    canvas.dataset.frame = String(idx + 1);
  }

  /** Next frame to fetch: coarse anchors first, then fine detail strictly inside the sliding window around `current`. */
  function pick(): number {
    for (const step of PASSES) {
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < n; i += step) {
        if (requested.has(i)) continue;
        if (effectiveRadius > 0 && step < PASSES[0] && Math.abs(i - current) > effectiveRadius) {
          continue;
        }
        const d = Math.abs(i - current);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (step === PASSES[0] && !requested.has(n - 1) && Math.abs(n - 1 - current) < bestD) {
        best = n - 1;
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  function markLoaded(i: number, img: Frame, then?: () => void) {
    img.ok = img.naturalWidth > 0;
    if (img.ok) {
      resident.add(i);
      rememberDecoded(urls[i], img, cacheCap);
      evictDistantFramesIfNeeded();
    }
    if (coarse.has(i)) {
      coarseLoaded++;
      onReady?.(Math.min(100, Math.round((coarseLoaded / coarse.size) * 100)));
    }
    if (drawnIndex < 0 || Math.abs(i - current) < Math.abs(drawnIndex - current)) {
      paint();
    }
    then?.();
  }

  function load(i: number, then?: () => void, highPriority = false) {
    if (requested.has(i)) {
      then?.();
      return;
    }
    requested.add(i);

    // 1. Reuse already-decoded session cache hit with zero network requests
    const cached = decodedCache.get(urls[i]);
    if (cached && cached.ok && cached.naturalWidth > 0) {
      frames[i] = cached;
      markLoaded(i, cached, then);
      return;
    }

    // 2. Reuse already-rendered Frame 0 poster <img> element (eliminates duplicate hero-0001 fetch)
    if (i === 0 && initialFrame0 && initialFrame0.getAttribute('src') === urls[0]) {
      const reused = initialFrame0 as Frame;
      frames[0] = reused;
      if (reused.complete && reused.naturalWidth > 0) {
        markLoaded(0, reused, then);
        return;
      }
      inFlight++;
      const done = () => {
        inFlight--;
        if (disposed) return;
        markLoaded(0, reused, then);
      };
      reused.addEventListener('load', done, { once: true });
      reused.addEventListener('error', done, { once: true });
      return;
    }

    inFlight++;
    const img = new Image() as Frame;
    img.decoding = 'async';
    if (highPriority) {
      (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'high';
    }
    img.onload = img.onerror = () => {
      inFlight--;
      if (disposed) return;
      markLoaded(i, img, then);
    };
    img.src = urls[i];
    frames[i] = img;
  }

  const pump = () => {
    if (!engaged || singleFrameOnly) return;
    while (!disposed && inFlight < concurrency) {
      if (!active && coarseLoaded >= coarse.size) return;
      const i = pick();
      if (i < 0) return;
      load(i, pump);
    }
  };

  if (n) {
    if (singleFrameOnly) {
      current = n - 1;
      load(n - 1, () => onReady?.(100), true);
    } else {
      load(0, engaged ? pump : undefined, true);
    }
  }

  return {
    draw(t: number) {
      if (!n) return;
      const idx = Math.max(0, Math.min(n - 1, Math.round(t * (n - 1))));
      if (idx !== current) {
        current = idx;
        if (idx > 0 && !engaged) {
          engaged = true;
        }
        if (engaged) pump();
      }
      paint();
    },
    engage() {
      if (engaged || singleFrameOnly || disposed) return;
      engaged = true;
      pump();
    },
    setActive(on: boolean) {
      active = on;
      if (on && engaged) pump();
    },
    dispose() {
      disposed = true;
      ro?.disconnect();
      frames.forEach((f) => {
        if (f && f !== initialFrame0) {
          f.onload = f.onerror = null;
        }
      });
      frames.fill(undefined);
      resident.clear();
      requested.clear();
      // Release GPU canvas backing store immediately when navigating away from the hero
      canvas.width = 0;
      canvas.height = 0;
      // On memory-constrained viewports (phone / iPad portrait), release cached frames on unmount except frame 0 & final frame
      if (maxResidentFrames > 0 && n > 0) {
        const keepFirst = urls[0];
        const keepLast = urls[n - 1];
        for (const key of Array.from(decodedCache.keys())) {
          if (key !== keepFirst && key !== keepLast) {
            decodedCache.delete(key);
          }
        }
      }
    },
  };
}

/**
 * Selects the appropriate resolution set (full 1080×1080 on desktop, 540×540 on phones/save-data)
 * while preserving all 235 animation frames intact (zero frames removed).
 */
export function chooseFrames(
  full: readonly string[],
  small: readonly string[],
  canvasCssWidth: number,
  isPhone: boolean,
): { urls: string[]; isFullRes: boolean } {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  const saveData = !!conn?.saveData;
  const needPx = canvasCssWidth * Math.min(window.devicePixelRatio || 1, 2);
  const hasSmall = small.length > 0 && small.length === full.length;
  const useSmall = hasSmall && (needPx <= 540 || saveData || isPhone);
  const urls = useSmall ? [...small] : [...full];
  return { urls, isFullRes: !useSmall };
}

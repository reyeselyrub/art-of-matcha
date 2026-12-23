import { useEffect, type RefObject } from 'react';
import { SITE } from '../../config/site';
import { patchUi, uiStore } from '../../store/ui';
import { applyHero, clamp01, frameAt, type HeroEls } from './heroTimeline';
import { chooseFrames, createFrameSequence, type FrameSequence } from './frameSequence';

/**
 * Drives the hero from scroll position — forwards when scrolling down, backwards when scrolling up.
 * - Progress follows the scroll with a short smoothing lag (like GSAP's `scrub: 0.6`), so the
 *   animation glides instead of stepping, in both directions.
 * - With frames, the 235-frame image sequence is scrubbed on a canvas using engagement-gated
 *   sliding-window progressive loading (zero duplicate Frame 0 fetches, zero unnecessary downloads
 *   on clicks or breakpoint resizes).
 * - With reduced motion, only the finished frame is loaded and displayed immediately.
 * Also toggles the solid header once the hero has scrolled past.
 */
const SMOOTHING = 0.18; // seconds (time constant) — ~95% caught up after 0.55s

export interface HeroFrameSets {
  full: readonly string[];
  small: readonly string[];
}

export type HeroLayoutMode = 'phone' | 'tablet-portrait' | 'split';

export function useHeroScroll(
  sectionRef: RefObject<HTMLElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  posterRef: RefObject<HTMLImageElement | null>,
  loadFrameSets: (() => Promise<HeroFrameSets>) | null,
  reduced: boolean,
  layoutMode: HeroLayoutMode,
) {
  const isPhone = layoutMode === 'phone';
  const isTabletPortrait = layoutMode === 'tablet-portrait';
  const isStacked = isPhone || isTabletPortrait;
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    let disposed = false;
    const H: HeroEls = {};
    el.querySelectorAll<HTMLElement>('[data-h]').forEach((n) => {
      const k = n.dataset.h!;
      (H[k] = H[k] ?? []).push(n);
    });
    const getStages = () => el.querySelectorAll<HTMLElement>('[data-stage]');

    const stickyEl = H.sticky?.[0];
    const seqEl = H.seq?.[0];
    const t1El = H.t1?.[0];
    const t6El = H.t6?.[0];
    const indEl = H.ind?.[0];
    let lastFramedWidth = -1;
    let lastEndHeight = -1;
    const syncStackedEndFraming = (vw: number, vh: number, scrollSize: number) => {
      if (!stickyEl) return;
      const copyEl = t6El?.parentElement;
      const t6RestBottom =
        copyEl && t6El ? copyEl.offsetTop + t6El.offsetTop + t6El.offsetHeight : Math.round(vh * 0.37);
      if (isTabletPortrait) {
        // Tablet portrait ending: center finished cup below centered CTA with clear breathing room above foam & at sides
        const foamMinY = t6RestBottom + Math.max(16, Math.round(vh * 0.018));
        const bottomMargin = Math.max(20, Math.round(vh * 0.024));
        const availEnd = Math.max(260, vh - bottomMargin - foamMinY);
        const targetRimSize = vw * 0.78;
        const maxSizeForHeight = availEnd / 0.9;
        const endSize = Math.min(scrollSize * 0.94, targetRimSize, maxSizeForHeight);
        const scale1 = Math.max(0.62, Math.min(0.95, endSize / Math.max(1, scrollSize)));
        const slack = Math.max(0, availEnd - endSize * 0.9);
        const foamY = foamMinY + Math.min(64, slack * 0.36);
        const topEdge1 = foamY - endSize * 0.08;
        const centerY1 = topEdge1 + endSize / 2;
        const ty1 = Math.round(centerY1 - vh / 2);
        stickyEl.style.setProperty('--hero-scale1', scale1.toFixed(4));
        stickyEl.style.setProperty('--hero-ty1', `${ty1}px`);
        return;
      }
      // Phone ending (preserved verbatim)
      const foamMinY = t6RestBottom + Math.max(8, Math.round(vh * 0.014));
      const bottomMargin = Math.max(12, Math.round(vh * 0.025));
      const availEnd = Math.max(180, vh - bottomMargin - foamMinY);
      const targetRimSize = vw * 0.805;
      const maxSizeForHeight = availEnd / 0.92;
      const endSize = Math.min(scrollSize * 0.88, targetRimSize, maxSizeForHeight);
      const scale1 = Math.max(0.5, Math.min(0.88, endSize / Math.max(1, scrollSize)));
      const slack = Math.max(0, availEnd - endSize * 0.92);
      const foamY = foamMinY + Math.min(56, slack * 0.38);
      const topEdge1 = foamY - endSize * 0.08;
      const centerY1 = topEdge1 + endSize / 2;
      const ty1 = Math.round(centerY1 - vh / 2);
      stickyEl.style.setProperty('--hero-scale1', scale1.toFixed(4));
      stickyEl.style.setProperty('--hero-ty1', `${ty1}px`);
    };
    const syncStackedIntroFraming = () => {
      if (!stickyEl) return;
      if (!isStacked) {
        stickyEl.style.removeProperty('--hero-scale0');
        stickyEl.style.removeProperty('--hero-ty0');
        stickyEl.style.removeProperty('--hero-scale1');
        stickyEl.style.removeProperty('--hero-ty1');
        return;
      }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const scrollSize = seqEl?.offsetWidth || (isTabletPortrait ? Math.min(vw * 0.88, vh * 0.66) : Math.min(vw * 1.12, vh * 0.84));
      if (vw !== lastFramedWidth) {
        lastFramedWidth = vw;
        const stickyRect = stickyEl.getBoundingClientRect();
        const t1Bottom = t1El ? t1El.getBoundingClientRect().bottom - stickyRect.top : Math.round(vh * 0.36);
        const indTop = indEl ? indEl.getBoundingClientRect().top - stickyRect.top : vh - 83;
        const avail = Math.max(180, indTop - t1Bottom);
        if (isTabletPortrait) {
          // Tablet portrait opening: large centered cup comfortably framed between centered intro text and scroll indicator
          const initialSize = Math.min(scrollSize * 0.96, vw * 0.84, avail * 0.98);
          const scale0 = Math.max(0.68, Math.min(0.98, initialSize / Math.max(1, scrollSize)));
          const centerY0 = t1Bottom + avail * 0.52;
          const ty0 = Math.round(centerY0 - vh / 2);
          stickyEl.style.setProperty('--hero-scale0', scale0.toFixed(4));
          stickyEl.style.setProperty('--hero-ty0', `${ty0}px`);
        } else {
          // Phone opening (preserved verbatim)
          const initialSize = Math.min(scrollSize * 0.92, vw * 1.02, avail * 1.05);
          const scale0 = Math.max(0.62, Math.min(0.95, initialSize / Math.max(1, scrollSize)));
          const bottomEdge0 = Math.min(indTop - 4, t1Bottom + avail * 0.96);
          const centerY0 = bottomEdge0 - initialSize / 2;
          const ty0 = Math.round(centerY0 - vh / 2);
          stickyEl.style.setProperty('--hero-scale0', scale0.toFixed(4));
          stickyEl.style.setProperty('--hero-ty0', `${ty0}px`);
        }
        lastEndHeight = vh;
        syncStackedEndFraming(vw, vh, scrollSize);
      } else if (vh !== lastEndHeight) {
        lastEndHeight = vh;
        syncStackedEndFraming(vw, vh, scrollSize);
      }
    };
    syncStackedIntroFraming();
    if (isStacked && typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (disposed || !stickyEl) return;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const scrollSize = seqEl?.offsetWidth || (isTabletPortrait ? Math.min(vw * 0.88, vh * 0.66) : Math.min(vw * 1.12, vh * 0.84));
        lastFramedWidth = -1;
        lastEndHeight = vh;
        syncStackedIntroFraming();
        syncStackedEndFraming(vw, vh, scrollSize);
      });
    }

    let seq: FrameSequence | null = null;
    let seqBooting = false;
    let heroActive = true;
    const canvas = canvasRef.current;
    const scrolledAtMount = window.scrollY > 0;
    const initialProgress = scrolledAtMount
      ? clamp01(-el.getBoundingClientRect().top / Math.max(1, el.offsetHeight - window.innerHeight))
      : 0;
    let current = reduced ? 1 : initialProgress;

    const ensureSequence = () => {
      if (seq) {
        seq.engage();
        return;
      }
      if (seqBooting || disposed || !loadFrameSets || !canvas) return;
      seqBooting = true;
      void loadFrameSets().then((frameSets) => {
        if (disposed || !frameSets.full.length) return;
        const approxCanvasWidth = isPhone
          ? 0
          : isTabletPortrait
            ? Math.min(900, Math.round(window.innerWidth * 0.88))
            : Math.min(620, Math.round(window.innerWidth * 0.44));
        const { urls } = chooseFrames(frameSets.full, frameSets.small, approxCanvasWidth, isPhone);
        const loader = H.loader?.[0];
        seq = createFrameSequence(urls, canvas, {
          concurrency: 4,
          singleFrameOnly: reduced,
          startEngaged: true,
          initialFrame0: posterRef.current,
          fetchWindowRadius: isPhone ? 18 : isTabletPortrait ? 14 : 28,
          maxResidentFrames: isPhone ? 64 : isTabletPortrait ? 52 : 0,
          onReady: (pct) => {
            if (loader) loader.textContent = pct < 100 ? `Loading · ${pct}%` : '';
          },
        });
        seq.setActive(heroActive);
        seq.draw(frameAt(current, SITE.heroFrameTimeline));
      });
    };

    const draw = loadFrameSets ? (p: number) => seq?.draw(frameAt(p, SITE.heroFrameTimeline)) : undefined;
    const onEngageIntent = () => ensureSequence();

    // Load the 235-frame manifest lazily ONLY on actual scroll intent (scroll / wheel / touchmove),
    // never on plain clicks/taps (e.g. clicking "Menu") or idle resize at scrollY === 0.
    if (loadFrameSets && (reduced || initialProgress > 0.005)) {
      ensureSequence();
    } else if (loadFrameSets) {
      window.addEventListener('wheel', onEngageIntent, { passive: true, once: true });
      window.addEventListener('touchmove', onEngageIntent, { passive: true, once: true });
    }

    // Keep loading frames only while the hero is on (or near) the screen
    const io =
      loadFrameSets && 'IntersectionObserver' in window
        ? new IntersectionObserver(
            ([e]) => {
              heroActive = e.isIntersecting;
              seq?.setActive(heroActive);
            },
            { rootMargin: '50% 0px' },
          )
        : null;
    io?.observe(el);

    const target = () => {
      const r = el.getBoundingClientRect();
      return clamp01(-r.top / Math.max(1, r.height - window.innerHeight));
    };
    const updateNav = () => {
      const solid = el.getBoundingClientRect().bottom < 90;
      if (solid !== uiStore.get().navSolid) patchUi({ navSolid: solid });
    };

    if (reduced) {
      applyHero(H, getStages(), 1, draw);
      updateNav();
      const onScroll = () => updateNav();
      window.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        disposed = true;
        window.removeEventListener('scroll', onScroll);
        io?.disconnect();
        seq?.dispose();
      };
    }

    let raf = 0;
    let last = 0;
    applyHero(H, getStages(), current, draw);

    const tick = (t: number) => {
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60;
      last = t;
      const goal = target();
      current += (goal - current) * (1 - Math.exp(-dt / SMOOTHING));
      if (Math.abs(goal - current) < 0.0005) current = goal;
      applyHero(H, getStages(), current, draw);
      raf = current === goal ? 0 : requestAnimationFrame(tick);
      if (!raf) last = 0;
    };
    const onScroll = () => {
      updateNav();
      if (window.scrollY > 0) ensureSequence();
      if (!raf) raf = requestAnimationFrame(tick);
    };
    const onResize = () => {
      syncStackedIntroFraming();
      updateNav();
      if (window.scrollY > 0 && !raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    if (scrolledAtMount) updateNav();
    else if (uiStore.get().navSolid) patchUi({ navSolid: false });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('wheel', onEngageIntent);
      window.removeEventListener('touchmove', onEngageIntent);
      io?.disconnect();
      seq?.dispose();
    };
  }, [sectionRef, canvasRef, posterRef, loadFrameSets, reduced, layoutMode]);
}

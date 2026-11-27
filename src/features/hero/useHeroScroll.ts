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

export function useHeroScroll(
  sectionRef: RefObject<HTMLElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  posterRef: RefObject<HTMLImageElement | null>,
  loadFrameSets: (() => Promise<HeroFrameSets>) | null,
  reduced: boolean,
  isPhone: boolean,
) {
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
        const approxCanvasWidth = isPhone ? 0 : Math.min(620, Math.round(window.innerWidth * 0.44));
        const { urls } = chooseFrames(frameSets.full, frameSets.small, approxCanvasWidth, isPhone);
        const loader = H.loader?.[0];
        seq = createFrameSequence(urls, canvas, {
          concurrency: 4,
          singleFrameOnly: reduced,
          startEngaged: true,
          initialFrame0: posterRef.current,
          fetchWindowRadius: isPhone ? 18 : 28,
          maxResidentFrames: isPhone ? 64 : 0,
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
  }, [sectionRef, canvasRef, posterRef, loadFrameSets, reduced, isPhone]);
}

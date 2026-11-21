import { useEffect, type RefObject } from 'react';
import { SITE } from '../../config/site';
import { patchUi, uiStore } from '../../store/ui';
import { applyHero, clamp01, frameAt, type HeroEls } from './heroTimeline';
import { chooseFrames, createFrameSequence, type FrameSequence } from './frameSequence';

/**
 * Drives the hero from scroll position — forwards when scrolling down, backwards when scrolling up.
 * - Progress follows the scroll with a short smoothing lag (like GSAP's `scrub: 0.6`), so the
 *   animation glides instead of stepping, in both directions.
 * - With frames, the image sequence is scrubbed on the canvas; otherwise the CSS cup animates.
 * - With reduced motion, the finished state is shown immediately.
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
  frameSets: HeroFrameSets,
  reduced: boolean,
  isPhone: boolean,
  /** re-run setup when the hero's markup changes (e.g. stage list shown/hidden) */
  layoutKey: unknown,
) {
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const H: HeroEls = {};
    el.querySelectorAll<HTMLElement>('[data-h]').forEach((n) => {
      const k = n.dataset.h!;
      (H[k] = H[k] ?? []).push(n);
    });
    const stages = el.querySelectorAll<HTMLElement>('[data-stage]');

    let seq: FrameSequence | null = null;
    const canvas = canvasRef.current;
    if (frameSets.full.length && canvas) {
      const urls = chooseFrames(frameSets.full, frameSets.small, canvas.clientWidth, isPhone);
      const loader = H.loader?.[0];
      seq = createFrameSequence(urls, canvas, {
        concurrency: urls === frameSets.full ? 4 : 6,
        onReady: (pct) => {
          if (loader) loader.textContent = pct < 100 ? `Loading · ${pct}%` : '';
        },
      });
    }
    const draw = seq ? (p: number) => seq!.draw(frameAt(p, SITE.heroFrameTimeline)) : undefined;
    // keep loading frames only while the hero is on (or near) the screen
    const io =
      seq && 'IntersectionObserver' in window
        ? new IntersectionObserver(([e]) => seq!.setActive(e.isIntersecting), { rootMargin: '50% 0px' })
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
      applyHero(H, stages, 1, draw);
      updateNav();
      const onScroll = () => updateNav();
      window.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        window.removeEventListener('scroll', onScroll);
        io?.disconnect();
        seq?.dispose();
      };
    }

    let current = target();
    let raf = 0;
    let last = 0;
    applyHero(H, stages, current, draw);

    const tick = (t: number) => {
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60;
      last = t;
      const goal = target();
      current += (goal - current) * (1 - Math.exp(-dt / SMOOTHING));
      if (Math.abs(goal - current) < 0.0005) current = goal;
      applyHero(H, stages, current, draw);
      raf = current === goal ? 0 : requestAnimationFrame(tick);
      if (!raf) last = 0;
    };
    const onScroll = () => {
      updateNav();
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    updateNav();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      io?.disconnect();
      seq?.dispose();
    };
  }, [sectionRef, canvasRef, frameSets, reduced, isPhone, layoutKey]);
}

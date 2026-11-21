import { useEffect, type RefObject } from 'react';
import { patchUi, uiStore } from '../../store/ui';
import { applyHero, clamp01, type HeroEls } from './heroTimeline';
import { createFrameSequence, type FrameSequence } from './frameSequence';

/**
 * Drives the hero from scroll position.
 * - Progress follows the scroll with a short smoothing lag (like GSAP's `scrub: 0.6`).
 * - With `frames`, an image sequence is scrubbed on the canvas; otherwise the CSS cup animates.
 * - With reduced motion, the finished state is shown immediately.
 * Also toggles the solid header once the hero has scrolled past.
 */
const SMOOTHING = 0.18; // seconds (time constant) — ~95% caught up after 0.55s

export function useHeroScroll(
  sectionRef: RefObject<HTMLElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  frames: readonly string[],
  reduced: boolean,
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
    if (frames.length && canvasRef.current) {
      const loader = H.loader?.[0];
      seq = createFrameSequence(frames, canvasRef.current, (pct) => {
        if (loader) loader.textContent = pct < 100 ? `Loading frames · ${pct}%` : '';
      });
    }
    const draw = seq ? (p: number) => seq!.draw(p) : undefined;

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
      seq?.dispose();
    };
  }, [sectionRef, canvasRef, frames, reduced, layoutKey]);
}

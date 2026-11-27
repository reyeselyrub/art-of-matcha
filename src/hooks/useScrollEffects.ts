import { useEffect, type RefObject } from 'react';
import { prefersReducedMotion } from './useReducedMotion';

/**
 * Design scroll effects inside `root`:
 * - [data-reveal]  clip-path opens when 20% visible
 * - [data-parallax="0.06"]  element drifts against scroll by that factor
 */
export function useScrollEffects(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduced = prefersReducedMotion();

    const reveals = el.querySelectorAll<HTMLElement>('[data-reveal]');
    const show = (n: HTMLElement) => (n.style.clipPath = 'inset(0% 0 0 0 round 28px)');
    let io: IntersectionObserver | null = null;
    if (reduced || !('IntersectionObserver' in window)) reveals.forEach(show);
    else {
      io = new IntersectionObserver(
        (entries) =>
          entries.forEach((e) => {
            if (e.isIntersecting) {
              show(e.target as HTMLElement);
              io?.unobserve(e.target);
            }
          }),
        { threshold: 0.2 },
      );
      reveals.forEach((n) => io!.observe(n));
    }

    const layers = el.querySelectorAll<HTMLElement>('[data-parallax]');
    let raf = 0;
    const update = () => {
      raf = 0;
      layers.forEach((n) => {
        const r = n.getBoundingClientRect();
        if (r.bottom < -200 || r.top > window.innerHeight + 200) return;
        const c = r.top + r.height / 2 - window.innerHeight / 2;
        n.style.transform = `translate3d(0,${(-c * parseFloat(n.dataset.parallax || '0')).toFixed(1)}px,0)`;
      });
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    if (!reduced && layers.length) {
      // Avoid forcing synchronous full-page layout at scrollY === 0 on initial mount;
      // parallax elements sit well below the fold until the user begins scrolling.
      if (window.scrollY > 0) raf = requestAnimationFrame(update);
      window.addEventListener('scroll', onScroll, { passive: true });
    }
    return () => {
      io?.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
    };
  }, [root]);
}

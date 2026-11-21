import { prefersReducedMotion } from '../../hooks/useReducedMotion';

/**
 * Elements the "fly to basket" animation aims at. The menu dock takes priority
 * over the header basket button when it is on screen (as in the design).
 */
export const basketTargets: { header: HTMLElement | null; dock: HTMLElement | null } = { header: null, dock: null };

const target = () => basketTargets.dock ?? basketTargets.header;

/** Squash-and-stretch bump on the basket after a drop. */
export function bumpBasket() {
  const t = target();
  if (!t?.animate || prefersReducedMotion()) return;
  t.animate(
    [
      { transform: 'translateY(0) scale(1)' },
      { transform: 'translateY(-6px) scale(1.08, .94)' },
      { transform: 'translateY(2px) scale(.97, 1.03)' },
      { transform: 'translateY(0) scale(1)' },
    ],
    { duration: 560, easing: 'ease-out', composite: 'add' },
  );
}

/** Little confetti burst where an item was dropped. */
export function sparkle(x: number, y: number) {
  if (prefersReducedMotion() || !document.body.animate) return;
  ['#E8B7BC', '#DDE5C9', '#FFF9F1', '#718C45', '#E8B7BC', '#DDE5C9'].forEach((c, i) => {
    const d = document.createElement('div');
    const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
    const r = 36 + Math.random() * 26;
    Object.assign(d.style, {
      position: 'fixed', left: x - 4 + 'px', top: y - 4 + 'px', width: '8px', height: '8px', borderRadius: '50%',
      background: c, zIndex: '401', pointerEvents: 'none', boxShadow: '0 0 0 1px rgba(48,43,40,.08)',
    });
    document.body.appendChild(d);
    d.animate(
      [
        { transform: 'translate(0,0) scale(.4)', opacity: 1 },
        { transform: `translate(${Math.cos(a) * r}px,${Math.sin(a) * r}px) scale(1)`, opacity: 1, offset: 0.6 },
        { transform: `translate(${Math.cos(a) * r * 1.2}px,${Math.sin(a) * r * 1.2 + 8}px) scale(0)`, opacity: 0 },
      ],
      { duration: 620, easing: 'cubic-bezier(.2,.7,.2,1)' },
    ).onfinish = () => d.remove();
  });
}

/** A tinted dot arcs from the clicked button into the basket, which then wobbles. */
export function flyToBasket(source: Element | null | undefined, tint: string) {
  const tgt = target();
  if (!tgt) return;
  const wobble = () =>
    tgt.animate?.(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.14) rotate(-5deg)' }, { transform: 'scale(.97) rotate(2deg)' }, { transform: 'scale(1)' }],
      { duration: 520, easing: 'ease-out' },
    );
  const src = source?.getBoundingClientRect?.();
  if (prefersReducedMotion() || !src || !document.body.animate) {
    wobble();
    return;
  }
  const t = tgt.getBoundingClientRect();
  const x0 = src.left + src.width / 2 - 18;
  const y0 = src.top + src.height / 2 - 18;
  const dx = t.left + t.width / 2 - 18 - x0;
  const dy = t.top + t.height / 2 - 18 - y0;
  const d = document.createElement('div');
  Object.assign(d.style, {
    position: 'fixed', left: x0 + 'px', top: y0 + 'px', width: '36px', height: '36px', borderRadius: '50%', background: tint,
    border: '3px solid #FFF9F1', boxShadow: '0 8px 18px -8px rgba(48,43,40,.5)', zIndex: '9999', pointerEvents: 'none',
  });
  document.body.appendChild(d);
  d.animate(
    [
      { transform: 'translate(0,0) scale(.6)', opacity: 0 },
      { transform: `translate(${dx * 0.35}px,${dy * 0.35 - 140}px) scale(1.15)`, opacity: 1, offset: 0.4 },
      { transform: `translate(${dx}px,${dy}px) scale(.35)`, opacity: 0.8 },
    ],
    { duration: 820, easing: 'cubic-bezier(.45,0,.25,1)' },
  ).onfinish = () => {
    d.remove();
    wobble();
  };
}

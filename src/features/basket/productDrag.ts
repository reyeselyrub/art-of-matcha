import type { PointerEvent as ReactPointerEvent } from 'react';
import { clamp01 } from '../../domain/minis';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { patchUi, uiStore } from '../../store/ui';
import { addToBasket } from './addToBasket';
import { basketTargets, sparkle } from './effects';

/**
 * Drag a product from the menu into the basket dock (bottom centre of the menu page).
 * Mouse: drag the photo or the "Drag" handle. Touch/pen: the handle only, so the page still scrolls.
 */

interface DragSession {
  pid: string;
  pointerId: number;
  sx: number;
  sy: number;
  x: number;
  y: number;
  active: boolean;
  /** centre of the source element, for the snap-back animation */
  ox: number;
  oy: number;
}

const START_THRESHOLD = 6; // px before a press becomes a drag
const GHOST_HALF_W = 48;
const GHOST_OFFSET_Y = 60;

let session: DragSession | null = null;
let suppressClick = false;
export const ghost: { el: HTMLElement | null } = { el: null };

/** Click handlers call this so a drag doesn't also count as a click. */
export const wasDragging = () => suppressClick;

const ghostTransform = (x: number, y: number) => `translate(${x - GHOST_HALF_W}px,${y - GHOST_OFFSET_Y}px)`;

export function startProductDrag(e: ReactPointerEvent<HTMLElement>, pid: string, source: 'img' | 'handle') {
  if (e.button) return;
  if (source === 'img' && e.pointerType !== 'mouse') return;
  if (e.pointerType === 'mouse') e.preventDefault();
  const r = e.currentTarget.getBoundingClientRect();
  stop();
  session = { pid, pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, active: false, ox: r.left + r.width / 2, oy: r.top + r.height / 2 };
  window.addEventListener('pointermove', onMove, { passive: false });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function stop() {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
}

function onMove(e: PointerEvent) {
  const d = session;
  if (!d || e.pointerId !== d.pointerId) return;
  d.x = e.clientX;
  d.y = e.clientY;
  if (!d.active) {
    if (Math.hypot(d.x - d.sx, d.y - d.sy) < START_THRESHOLD) return;
    d.active = true;
    suppressClick = true;
    patchUi({ drag: { pid: d.pid, x: d.x, y: d.y }, dockMin: false, toast: null });
  }
  if (e.cancelable) e.preventDefault();
  if (ghost.el) ghost.el.style.transform = ghostTransform(d.x, d.y);
  const dock = basketTargets.dock;
  let over = false;
  let near = false;
  if (dock) {
    const r = dock.getBoundingClientRect();
    const pad = 28;
    over = d.x > r.left - pad && d.x < r.right + pad && d.y > r.top - pad - 30 && d.y < r.bottom + pad;
    near = Math.hypot(d.x - (r.left + r.width / 2), d.y - (r.top + r.height / 2)) < Math.max(r.width, r.height) * 1.7;
  }
  const ui = uiStore.get();
  if (over !== ui.dragOver || near !== ui.dragNear) patchUi({ dragOver: over, dragNear: near });
}

function onUp(e: PointerEvent) {
  const d = session;
  if (!d || e.pointerId !== d.pointerId) return;
  stop();
  session = null;
  if (!d.active) return;
  setTimeout(() => (suppressClick = false), 60);
  const over = e.type === 'pointerup' && uiStore.get().dragOver;
  const g = ghost.el;
  const instant = prefersReducedMotion() || !g || !g.animate;
  const finish = () => patchUi({ drag: null, dragOver: false, dragNear: false });

  if (over) {
    const layer = basketTargets.dock?.querySelector<HTMLElement>('[data-layer]');
    let drop = { x: 0.5, y: 0.5 };
    if (layer) {
      const r = layer.getBoundingClientRect();
      drop = { x: clamp01(((d.x - r.left) / r.width - 0.06) / 0.88), y: clamp01(((d.y - r.top) / r.height - 0.64) / 0.36) };
    }
    addToBasket(d.pid, { drop });
    sparkle(d.x, d.y);
    if (instant) finish();
    else
      g.animate(
        [{ transform: g.style.transform, opacity: 1 }, { transform: `translate(${d.x - GHOST_HALF_W}px,${d.y - 24}px) scale(.35)`, opacity: 0 }],
        { duration: 220, easing: 'ease-in', fill: 'forwards' },
      ).onfinish = finish;
  } else if (instant) {
    finish();
  } else {
    g.animate(
      [{ transform: g.style.transform, opacity: 1 }, { transform: `${ghostTransform(d.ox, d.oy)} scale(.6)`, opacity: 0 }],
      { duration: 320, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' },
    ).onfinish = finish;
  }
}

export const initialGhostTransform = ghostTransform;

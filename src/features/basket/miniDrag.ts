import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { clamp01, topZ } from '../../domain/minis';
import { cartStore, moveMini } from '../../store/cart';
import { openBasket, patchUi } from '../../store/ui';

/**
 * Moving the miniature illustrations around inside the basket.
 * The loading area maps x across 88% of the width (from 6%) and y across the
 * bottom 36% (from 64%), with items scaled up slightly as they come forward.
 */

export const miniLeft = (x: number) => `${6 + 88 * x}%`;
export const miniTop = (y: number) => `${64 + 36 * y}%`;
export const miniDepth = (y: number) => (0.86 + 0.24 * y).toFixed(3);

interface MiniSession {
  id: string;
  pointerId: number;
  sx: number;
  sy: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  rect: DOMRect;
  btn: HTMLElement;
  layer: HTMLElement;
  moved: boolean;
  z: number;
}

let s: MiniSession | null = null;

function lift(btn: HTMLElement, on: boolean) {
  const art = btn.querySelector<HTMLElement>('[data-art]');
  const sh = btn.querySelector<HTMLElement>('[data-shadow]');
  if (art) art.style.transform = on ? 'translateY(-12%) scale(1.12) rotate(-3deg)' : '';
  if (sh) sh.style.opacity = on ? '1' : '0';
  btn.style.cursor = on ? 'grabbing' : '';
}

function select(id: string, layer: string | undefined) {
  const m = cartStore.get().minis.find((x) => x.id === id);
  if (!m) return;
  if (layer === 'dock') openBasket(m.key);
  else patchUi((u) => ({ selKey: u.selKey === m.key ? null : m.key }));
}

export function miniPointerDown(e: ReactPointerEvent<HTMLElement>, id: string) {
  if (e.button) return;
  const m = cartStore.get().minis.find((x) => x.id === id);
  if (!m) return;
  if (e.pointerType === 'mouse') e.preventDefault();
  const btn = e.currentTarget;
  const layer = btn.parentElement as HTMLElement;
  end();
  s = { id, pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, x0: m.x, y0: m.y, x: m.x, y: m.y, rect: layer.getBoundingClientRect(), btn, layer, moved: false, z: topZ(cartStore.get().minis) };
  window.addEventListener('pointermove', onMove, { passive: false });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function end() {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
}

function onMove(e: PointerEvent) {
  const d = s;
  if (!d || e.pointerId !== d.pointerId) return;
  const dx = e.clientX - d.sx;
  const dy = e.clientY - d.sy;
  if (!d.moved) {
    if (Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    d.btn.style.zIndex = String(d.z);
    d.layer.style.zIndex = '3';
    lift(d.btn, true);
  }
  if (e.cancelable) e.preventDefault();
  d.x = clamp01(d.x0 + dx / (d.rect.width * 0.88));
  d.y = clamp01(d.y0 + dy / (d.rect.height * 0.36));
  // direct DOM updates while dragging keep it at 60fps; state is committed on release
  d.btn.style.left = miniLeft(d.x);
  d.btn.style.top = miniTop(d.y);
  d.btn.style.transform = `translate(-50%,-100%) scale(${miniDepth(d.y)})`;
}

function onUp(e: PointerEvent) {
  const d = s;
  if (!d || e.pointerId !== d.pointerId) return;
  end();
  s = null;
  if (!d.moved) {
    select(d.id, d.layer.dataset.layer);
    return;
  }
  lift(d.btn, false);
  d.layer.style.zIndex = '1';
  moveMini(d.id, d.x, d.y);
}

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] };

export function miniKeyDown(e: ReactKeyboardEvent<HTMLElement>, id: string) {
  const step = NUDGE[e.key];
  if (step) {
    e.preventDefault();
    const m = cartStore.get().minis.find((x) => x.id === id);
    if (m) moveMini(id, m.x + step[0], m.y + step[1]);
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    select(id, (e.currentTarget.parentElement as HTMLElement).dataset.layer);
  }
}

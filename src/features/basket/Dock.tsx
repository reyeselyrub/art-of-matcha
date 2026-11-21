import { useCallback } from 'react';
import { formatPrice } from '../../domain/money';
import { useCart } from '../../store/cart';
import { openBasket, patchUi, useUi } from '../../store/ui';
import { BasketIllustration } from './BasketIllustration';
import s from './Dock.module.css';
import { basketTargets } from './effects';

/**
 * Basket drop zone fixed at the bottom centre of the menu page.
 * Products are dragged in from the menu; the minis inside can be rearranged,
 * and tapping one opens the expanded basket with that item highlighted.
 */
export function Dock() {
  const { count, totals } = useCart();
  const dockMin = useUi((u) => u.dockMin);
  const dragging = useUi((u) => u.drag !== null);
  const dragOver = useUi((u) => u.dragOver);
  const dragNear = useUi((u) => u.dragNear);
  const full = !dockMin || dragging;

  const registerDock = useCallback((el: HTMLDivElement | null) => {
    basketTargets.dock = el;
  }, []);

  return (
    <div className={s.zone} role="region" aria-label="Basket drop zone">
      {full && (
        <div className={s.wrap}>
          <div className={s.glow} aria-hidden="true" style={{ opacity: dragOver ? 1 : dragNear ? 0.45 : 0 }} />
          <BasketIllustration
            ref={registerDock}
            variant="dock"
            className={s.basket}
            style={{ transform: dragOver ? 'scale(1.16)' : dragNear ? 'scale(1.06) rotate(-2deg)' : 'scale(1)' }}
          >
            {count === 0 && <p className={s.emptyHint} aria-hidden="true">drag treats in here</p>}
          </BasketIllustration>
        </div>
      )}
      <div className={s.pill}>
        <span className={s.summary}>{count ? `${count} item${count === 1 ? '' : 's'} · ${formatPrice(totals.subtotal)}` : 'Your basket'}</span>
        <button className={s.open} onClick={() => openBasket()}>Open basket</button>
        <button className={s.toggle} onClick={() => patchUi((u) => ({ dockMin: !u.dockMin }))} aria-label={dockMin ? 'Show basket' : 'Minimize basket'}>
          <svg className={s.chevron} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ transform: dockMin ? 'rotate(180deg)' : 'none' }}>
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>
    </div>
  );
}

import { useRef } from 'react';
import { isDrink } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useBasketNavigation, useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { changeQty, MAX_QTY_PER_LINE, removeLine, useCart, useMinis } from '../../store/cart';
import { usePublicDemoMode } from '../../store/demoMode';
import { patchUi, useUi } from '../../store/ui';
import { BasketIllustration, MAX_VISIBLE_MINIS } from './BasketIllustration';
import s from './BasketDrawer.module.css';
import { MiniArt } from './MiniArt';

/** Full-screen basket: illustrated picnic basket on the left, editable order on the right. */
export function BasketDrawer() {
  const open = useUi((u) => u.basketOpen);
  return open ? <BasketDialog /> : null;
}

function BasketDialog() {
  const navigate = useNavigate();
  const { backLabel, closeBasketClean, returnFromBasket } = useBasketNavigation();
  const publicDemoMode = usePublicDemoMode();
  const { lines, count, totals } = useCart();
  const minis = useMinis();
  const selKey = useUi((u) => u.selKey);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(dialogRef, true, closeRef);

  const sel = selKey ? lines.find((l) => l.key === selKey) : undefined;
  const toggleSel = (key: string) => patchUi((u) => ({ selKey: u.selKey === key ? null : key }));
  const close = () => closeBasketClean();
  const empty = lines.length === 0;

  return (
    <div ref={dialogRef} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="bk-h">
      <div className={s.layout}>
        <section className={s.visualPanel} aria-label="Illustrated basket">
          <div className={s.visualHead}>
            <p className={s.script}>your little picnic</p>
            <p className={s.hint}>Drag to rearrange · arrow keys nudge · tap to inspect</p>
          </div>
          <div className={s.stage}>
            {empty && (
              <div className={s.empty}>
                <p className={s.emptyTitle}>Your basket looks a little lonely.</p>
                <p className={s.emptyText}>Pick something delicious to fill it up.</p>
              </div>
            )}
            <BasketIllustration variant="big" className={s.basket} />
            {sel && (
              <div className={s.inspect} role="status">
                <span className={s.inspectLabel}>Inspecting</span>
                <span className={s.inspectText}>
                  <span className={s.inspectName}>{sel.name}</span>
                  <span className={s.inspectOpts}>
                    {sel.opts || 'As made'} · {formatPrice(sel.unit)} each · ×{sel.qty}
                  </span>
                </span>
              </div>
            )}
            {minis.length > MAX_VISIBLE_MINIS && <p className={s.more}>+{minis.length - MAX_VISIBLE_MINIS} more listed in your order</p>}
          </div>
        </section>

        <section className={s.listPanel} aria-labelledby="bk-h">
          <div className={s.listHead}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <button
                type="button"
                onClick={returnFromBasket}
                style={{
                  alignSelf: 'flex-start',
                  background: 'none',
                  border: 0,
                  padding: '2px 0',
                  cursor: 'pointer',
                  fontSize: '13px',
                  fontWeight: 500,
                  color: 'var(--aom-matcha)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span aria-hidden="true">←</span> Back to {backLabel}
              </button>
              <h2 className={s.title} id="bk-h">Your Basket</h2>
            </div>
            <button className={s.close} ref={closeRef} onClick={close} aria-label="Close basket">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <span className={s.count}>{count ? `${count} item${count === 1 ? '' : 's'}` : 'Empty'}</span>
          {empty && (
            <button className={s.browse} onClick={() => navigate(paths.menu())}>Browse the menu</button>
          )}
          <ul className={s.list}>
            {lines.map((c) => {
              const selected = selKey === c.key;
              return (
                <li key={c.key} className={s.row} style={{ background: selected ? '#DDE5C9' : 'rgba(255,249,241,0)' }}>
                  <button className={s.thumb} onClick={() => toggleSel(c.key)} aria-label={`Show ${c.name} in the basket`} aria-pressed={selected}>
                    <span className={s.thumbArt}><MiniArt productId={c.pid} /></span>
                  </button>
                  <div className={s.rowBody}>
                    <div className={s.rowTop}>
                      <button className={s.rowName} onClick={() => toggleSel(c.key)}>{c.name}</button>
                      <span className={s.rowTotal}>{formatPrice(c.lineTotal)}</span>
                    </div>
                    <p className={s.rowOpts}>{c.opts || 'As made'}</p>
                    <div className={s.rowControls}>
                      <div className={s.qtyGroup} role="group" aria-label={`Quantity of ${c.name}`}>
                        <button className={s.qtyBtn} onClick={() => changeQty(c.key, -1)} aria-label="Decrease">−</button>
                        <span className={s.qtyValue} aria-live="polite">{c.qty}</span>
                        <button className={s.qtyBtn} onClick={() => changeQty(c.key, 1)} aria-label="Increase" disabled={c.qty >= MAX_QTY_PER_LINE}>+</button>
                      </div>
                      <span className={s.unit}>{formatPrice(c.unit)} each</span>
                      <span className={s.lineActions}>
                        {isDrink(c.product) && (
                          <button className={s.linkBtn} onClick={() => navigate(paths.product(c.pid, c.key))} aria-label={`Edit options for ${c.name}`}>Edit</button>
                        )}
                        <button className={s.linkBtn} onClick={() => removeLine(c.key)} aria-label={`Remove ${c.name}`}>Remove</button>
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {!empty && (
            <div className={s.footer}>
              <div className={s.subtotalRow}>
                <span className={s.subtotalLabel}>Subtotal</span>
                <span className={s.subtotalValue}>{formatPrice(totals.subtotal)}</span>
              </div>
              <button className={s.checkout} onClick={() => navigate(paths.checkout())}>Checkout</button>
              <p className={s.note}>
                {publicDemoMode
                  ? 'Taxes calculated at checkout · demo, no payment taken'
                  : 'Taxes finalized at Square hosted checkout (Sandbox)'}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

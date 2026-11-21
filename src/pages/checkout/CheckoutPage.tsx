import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { PICKUP_CAFE } from '../../data/content';
import { formatPrice } from '../../domain/money';
import { pickupOptions } from '../../domain/pickup';
import { validateCheckout, type CheckoutErrors, type CheckoutFields } from '../../domain/validation';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { orderService, saveLastOrder } from '../../services/orderService';
import { clearCart, useCart } from '../../store/cart';
import s from './CheckoutPage.module.css';

const EMPTY: CheckoutFields = { name: '', email: '', phone: '', time: '', notes: '' };
const newKey = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

/** Simulated checkout — validates details, "places" a demo order, never takes payment. */
export function CheckoutPage() {
  const navigate = useNavigate();
  const cart = useCart();
  const [fields, setFields] = useState<CheckoutFields>(EMPTY);
  const [errors, setErrors] = useState<CheckoutErrors>({});
  const [loading, setLoading] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const idempotencyKey = useRef(newKey());
  const times = useMemo(() => pickupOptions(new Date(), PICKUP_CAFE.hours), []);
  const [attempt, setAttempt] = useState(0);

  // after a failed submit, move focus to the first field that needs attention (right after render)
  useLayoutEffect(() => {
    if (attempt) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempt]);

  const set = (k: keyof CheckoutFields) => (e: { target: { value: string } }) => {
    const v = e.target.value;
    setFields((f) => ({ ...f, [k]: v }));
    setErrors((er) => ({ ...er, [k]: '' }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading || !cart.lines.length) return;
    const err = validateCheckout(fields);
    if (Object.keys(err).length) {
      setErrors(err);
      setAttempt((n) => n + 1);
      return;
    }
    setErrors({});
    setLoading(true);
    try {
      const order = await orderService.submit({ customer: fields, lines: cart.lines, totals: cart.totals }, idempotencyKey.current);
      saveLastOrder(order);
      clearCart(); // only after the order succeeded
      navigate(paths.order(order.no));
    } finally {
      setLoading(false);
    }
  };

  const field = (k: 'name' | 'email' | 'phone', label: string, type: string, auto: string, ph = '') => (
    <label key={k} className={s.field}>
      {label}{' '}
      <input
        className={s.input}
        type={type}
        value={fields[k]}
        onChange={set(k)}
        autoComplete={auto}
        aria-invalid={errors[k] ? 'true' : 'false'}
        placeholder={ph}
        style={{ borderBottom: `1px solid ${errors[k] ? '#A3434F' : 'rgba(48,43,40,.35)'}` }}
      />{' '}
      <span className={s.error} role="alert">{errors[k] || ''}</span>
    </label>
  );

  const total = cart.totals.total;
  return (
    <main className={s.main}>
      <div className={s.inner}>
        <p className={s.eyebrow}>Demo checkout</p>
        <h1 className={s.title}>Almost <em className={s.accent}>Yours.</em></h1>
        <p className={s.notice}>This checkout is a simulation. No payment is taken and no card details are collected.</p>
        {!cart.lines.length ? (
          <div className={s.empty}>
            <p className={s.emptyTitle}>Your basket is feeling a little light.</p>
            <button className={s.primaryBtn} onClick={() => navigate(paths.menu())}>Browse the menu</button>
          </div>
        ) : (
          <form ref={formRef} className={s.form} onSubmit={submit} noValidate>
            <div className={s.fields}>
              <fieldset className={s.section}>
                <legend className={s.legend}><span className={s.step}>01</span>Your details</legend>
                {field('name', 'Full name', 'text', 'name')}
                {field('email', 'Email', 'email', 'email', 'For your demo receipt')}
                {field('phone', 'Phone (optional)', 'tel', 'tel')}
              </fieldset>
              <fieldset className={s.section}>
                <legend className={s.legend}><span className={s.step}>02</span>Pickup</legend>
                <p className={s.cafe}>
                  {PICKUP_CAFE.name} <span className={s.mono}>fictional location</span>
                </p>
                <label className={s.field}>
                  Pickup time{' '}
                  <select
                    className={s.select}
                    value={fields.time}
                    onChange={set('time')}
                    aria-invalid={errors.time ? 'true' : 'false'}
                    style={{ borderBottom: `1px solid ${errors.time ? '#A3434F' : 'rgba(48,43,40,.35)'}` }}
                  >
                    <option value="">Choose a time</option>
                    {times.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>{' '}
                  <span className={s.error} role="alert">{errors.time || ''}</span>
                </label>
                <label className={s.field}>
                  Notes for the barista (optional) <textarea className={s.textarea} value={fields.notes} onChange={set('notes')} rows={2} />
                </label>
              </fieldset>
              <fieldset className={s.paySection}>
                <legend className={s.legend}><span className={s.step}>03</span>Payment</legend>
                <div className={s.payBox}>
                  <p className={s.payTitle}>Secure payment would open here</p>
                  <p className={s.payText}>
                    In production this step hands off to a hosted payment page (e.g. Stripe Checkout) created on the server. Card details never touch this site. Disabled in the demo.
                  </p>
                </div>
              </fieldset>
            </div>
            <aside className={s.summary} aria-label="Order summary">
              <h2 className={s.summaryTitle}>Order summary</h2>
              <ul className={s.lines}>
                {cart.lines.map((c) => (
                  <li key={c.key} className={s.line}>
                    <span className={s.lineQty} style={{ backgroundColor: c.product.tint }}>×{c.qty}</span>
                    <span className={s.lineText}>
                      <span className={s.lineName}>{c.name}</span>
                      <span className={s.lineOpts}>{c.opts || 'As made'}</span>
                    </span>
                    <span className={s.lineTotal}>{formatPrice(c.lineTotal)}</span>
                  </li>
                ))}
              </ul>
              <div className={s.totals}>
                <div className={s.totalsRow}>
                  <span>Subtotal</span>
                  <span>{formatPrice(cart.totals.subtotal)}</span>
                </div>
                <div className={s.totalsRow}>
                  <span>Estimated tax (8%, demo)</span>
                  <span>{formatPrice(cart.totals.tax)}</span>
                </div>
                <div className={s.grandRow}>
                  <span className={s.grandLabel}>Total</span>
                  <span className={s.grandValue}>{formatPrice(total)}</span>
                </div>
              </div>
              <button className={s.submit} type="submit" disabled={loading} aria-busy={loading}>
                {loading && <span className={s.spinner} aria-hidden="true" />} {loading ? 'Creating demo order…' : `Place Demo Order · ${formatPrice(total)}`}
              </button>
              {Object.values(errors).some(Boolean) && (
                <p className={s.formError} role="alert">A few details need a look before we can continue.</p>
              )}
            </aside>
          </form>
        )}
      </div>
    </main>
  );
}

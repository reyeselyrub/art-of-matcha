import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { LOCATIONS, PICKUP_CAFE } from '../../data/content';
import { formatPrice, totalsOf } from '../../domain/money';
import { pickupOptions, type PickupOption } from '../../domain/pickup';
import { validateCheckout, type CheckoutErrors, type CheckoutFields } from '../../domain/validation';
import { useBackLabel, useGoBack, useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { quoteBasket, type CartQuote } from '../../services/menuService';
import {
  clearPendingCheckoutSession,
  confirmationToOrder,
  fetchOrderConfirmation,
  fetchPickupConfig,
  loadPendingCheckoutSession,
  saveLastOrder,
  type PickupAvailability,
  type PickupInput,
} from '../../services/orderService';
import { executeCheckoutSubmission } from './checkoutFlow';
import { clearCart, useCart } from '../../store/cart';
import { usePublicDemoMode } from '../../store/demoMode';
import { loadLiveMenu, useLiveMenu } from '../../store/menu';
import s from './CheckoutPage.module.css';

const EMPTY: CheckoutFields = { name: '', email: '', phone: '', time: '', notes: '' };
const makeIdemKey = () =>
  'aom-' + Math.random().toString(36).slice(2, 12) + '-' + Date.now().toString(36);

/**
 * Checkout page — preserves the exact approved Art of Matcha design while connecting
 * the custom shopping basket and pickup selector to Square-hosted Checkout (`POST /api/checkout`).
 */
export function CheckoutPage() {
  const navigate = useNavigate();
  const goBack = useGoBack();
  const backLabel = useBackLabel();
  const cart = useCart();
  const liveMenu = useLiveMenu();
  const publicDemoMode = usePublicDemoMode();
  const [fields, setFields] = useState<CheckoutFields>(EMPTY);
  const [locationId, setLocationId] = useState<string>(LOCATIONS[0].id);
  const [errors, setErrors] = useState<CheckoutErrors>({});
  const [apiError, setApiError] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [pickupConfig, setPickupConfig] = useState<PickupAvailability | null>(null);
  const [liveQuote, setLiveQuote] = useState<CartQuote | null>(null);
  const [quoteUnavailable, setQuoteUnavailable] = useState(false);
  const [quoteVersion, setQuoteVersion] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const idempotencyKey = useRef(makeIdemKey());
  const [attempt, setAttempt] = useState(0);

  // Fetch authoritative server-side Square pricing quote whenever the basket changes
  const cartQuoteSig = useMemo(
    () => JSON.stringify(cart.lines.map((l) => [l.key, l.qty])),
    [cart.lines],
  );
  useEffect(() => {
    if (!cart.lines.length) {
      setLiveQuote(null);
      setQuoteUnavailable(false);
      return;
    }
    let cancelled = false;
    quoteBasket(cart.lines)
      .then((q) => {
        if (cancelled) return;
        if (q.ok) {
          setLiveQuote(q);
          setQuoteUnavailable(false);
        } else {
          setLiveQuote(null);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLiveQuote(null);
        setQuoteUnavailable(true);
      });
    return () => {
      cancelled = true;
    };
  }, [cartQuoteSig, quoteVersion]);

  // Rotate the client idempotency key whenever the basket or selected pickup details change
  const draftSignature = useMemo(
    () =>
      JSON.stringify({
        lines: cart.lines.map((l) => [l.key, l.qty]),
        locationId,
        time: fields.time,
        name: fields.name.trim(),
        email: fields.email.trim().toLowerCase(),
      }),
    [cart.lines, locationId, fields.time, fields.name, fields.email],
  );
  useEffect(() => {
    idempotencyKey.current = makeIdemKey();
  }, [draftSignature]);

  // Recovery: if the customer already paid on Square in this tab and returned to /checkout
  // (e.g. redirect interrupted), reconcile automatically and route to confirmation.
  useEffect(() => {
    const pending = loadPendingCheckoutSession();
    if (!pending) return;
    let cancelled = false;
    fetchOrderConfirmation(pending.orderNo, pending.accessToken, { reconcile: true })
      .then((conf) => {
        if (cancelled) return;
        if (conf.paymentVerified) {
          saveLastOrder(confirmationToOrder(conf, pending.accessToken));
          clearPendingCheckoutSession();
          clearCart();
          navigate(`${paths.order(conf.orderNo)}?token=${encodeURIComponent(pending.accessToken)}`);
        }
      })
      .catch(() => {
        /* keep current checkout form if session wasn't paid */
      });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  // Load backend pickup availability slots when the Worker API is running
  useEffect(() => {
    let cancelled = false;
    fetchPickupConfig({ locationId, itemCount: Math.max(1, cart.count) })
      .then((cfg) => {
        if (!cancelled) setPickupConfig(cfg);
      })
      .catch(() => {
        if (!cancelled) setPickupConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [locationId, cart.count]);

  const times: PickupOption[] = useMemo(() => {
    if (pickupConfig) {
      const opts: PickupOption[] = [];
      if (pickupConfig.asap.available && pickupConfig.asap.slot) {
        opts.push({
          value: 'asap',
          label: pickupConfig.asap.slot.label,
        });
      }
      for (const slot of pickupConfig.scheduledSlots) {
        opts.push({
          value: slot.pickupAt,
          label: slot.label,
        });
      }
      if (opts.length > 0) return opts;
    }
    return pickupOptions(new Date(), PICKUP_CAFE.hours);
  }, [pickupConfig]);

  // after a failed submit, move focus to the first field that needs attention (right after render)
  useLayoutEffect(() => {
    if (attempt) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempt]);

  const set = (k: keyof CheckoutFields) => (e: { target: { value: string } }) => {
    const v = e.target.value;
    setFields((f) => ({ ...f, [k]: v }));
    setErrors((er) => ({ ...er, [k]: '' }));
    setApiError('');
  };

  const selectedLocation = LOCATIONS.find((l) => l.id === locationId) ?? LOCATIONS[0];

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
    setApiError('');
    setLoading(true);

    const rawTime = fields.time.trim();
    const isIsoSlot = /(Z|[+-]\d{2}:\d{2})$/i.test(rawTime) && Number.isFinite(Date.parse(rawTime));
    const pickup: PickupInput = isIsoSlot
      ? { mode: 'scheduled', pickupAt: rawTime, locationId }
      : { mode: 'asap', locationId };

    try {
      const displayTimeLabel = times.find((t) => t.value === rawTime)?.label ?? (rawTime || 'As soon as possible');
      const result = await executeCheckoutSubmission(
        {
          publicDemoMode,
          fields,
          lines: cart.lines,
          displayTotals,
          authoritativeSubtotal: liveQuote?.subtotal ?? cart.totals.subtotal,
          displayTimeLabel,
          pickup,
          locationName: selectedLocation.name,
          locationArea: selectedLocation.area,
          idempotencyKey: idempotencyKey.current,
        },
        { clearBasket: clearCart },
      );

      if (result.kind === 'demo_confirmed') {
        navigate(paths.order(result.orderNo));
        return;
      }
      if (result.kind === 'redirect') {
        window.location.assign(result.checkoutUrl);
        return;
      }
      if (result.kind === 'navigate_order') {
        navigate(`${paths.order(result.orderNo)}?token=${encodeURIComponent(result.accessToken)}`);
        return;
      }
      if (result.kind === 'price_mismatch') {
        void loadLiveMenu(true);
        setQuoteVersion((v) => v + 1);
        idempotencyKey.current = makeIdemKey();
        setApiError(result.message);
        return;
      }
      setApiError(result.message);
      if (result.rotateIdempotencyKey) {
        idempotencyKey.current = makeIdemKey();
      }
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

  const displaySubtotal = liveQuote?.subtotal ?? cart.totals.subtotal;
  const displayTotals = totalsOf(displaySubtotal);
  const total = displayTotals.total;
  const pricingOffline = liveMenu.status === 'unavailable' && quoteUnavailable;
  return (
    <main className={s.main}>
      <div className={s.inner}>
        <button
          type="button"
          onClick={() => goBack(paths.menu())}
          style={{
            background: 'none',
            border: 0,
            padding: '0 0 12px',
            cursor: 'pointer',
            fontSize: '13.5px',
            fontWeight: 500,
            color: 'var(--aom-matcha)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <span aria-hidden="true">←</span> Back to {backLabel}
        </button>
        <p className={s.eyebrow}>Pickup checkout</p>
        <h1 className={s.title}>Almost <em className={s.accent}>Yours.</em></h1>
        <p className={s.notice}>
          Your drink and pastry prices are verified on the server, and payment completes on Square’s secure hosted checkout (Square Sandbox). Card details never touch this site.
        </p>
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
                {field('email', 'Email', 'email', 'email', 'For your pickup receipt')}
                {field('phone', 'Phone (optional)', 'tel', 'tel')}
              </fieldset>
              <fieldset className={s.section}>
                <legend className={s.legend}><span className={s.step}>02</span>Pickup</legend>
                <label className={s.field}>
                  Pickup café{' '}
                  <select
                    className={s.select}
                    value={locationId}
                    onChange={(e) => {
                      setLocationId(e.target.value);
                      setFields((f) => ({ ...f, time: '' }));
                      setApiError('');
                    }}
                    style={{ borderBottom: '1px solid rgba(48,43,40,.35)' }}
                  >
                    {LOCATIONS.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name} · {loc.area} ({loc.short})
                      </option>
                    ))}
                  </select>
                </label>
                <p className={s.cafe}>
                  {selectedLocation.name} · {selectedLocation.area}{' '}
                  <span className={s.mono}>{publicDemoMode ? 'Demo Mode' : 'Square Pickup'}</span>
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
                <legend className={s.legend}><span className={s.step}>03</span>{publicDemoMode ? 'Demo Confirmation' : 'Payment'}</legend>
                <div className={s.payBox}>
                  {publicDemoMode ? (
                    <>
                      <p className={s.payTitle}>Demo — No payment processed</p>
                      <p className={s.payText}>
                        Art of Matcha is a fictional portfolio demonstration. No card details are collected, no merchant order is created, and no real payment or email is sent. Clicking below previews the simulated pickup confirmation in your browser.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className={s.payTitle}>Square-hosted secure checkout</p>
                      <p className={s.payText}>
                        Clicking below validates your items and pickup slot, then redirects you to Square’s hosted payment page (supporting cards, Apple Pay, Google Pay, Cash App Pay, and eligible Square Marketing coupons). Card details never touch this site.
                      </p>
                    </>
                  )}
                </div>
              </fieldset>
            </div>
            <aside className={s.summary} aria-label="Order summary">
              <h2 className={s.summaryTitle}>Order summary</h2>
              <ul className={s.lines}>
                {cart.lines.map((c, idx) => {
                  const quotedLine = liveQuote?.lines?.[idx];
                  const lineTotal =
                    quotedLine && quotedLine.pid === c.pid && quotedLine.qty === c.qty
                      ? quotedLine.lineTotal
                      : c.lineTotal;
                  return (
                    <li key={c.key} className={s.line}>
                      <span className={s.lineQty} style={{ backgroundColor: c.product.tint }}>×{c.qty}</span>
                      <span className={s.lineText}>
                        <span className={s.lineName}>{c.name}</span>
                        <span className={s.lineOpts}>{c.opts || 'As made'}</span>
                      </span>
                      <span className={s.lineTotal}>{formatPrice(lineTotal)}</span>
                    </li>
                  );
                })}
              </ul>
              <div className={s.totals}>
                <div className={s.totalsRow}>
                  <span>Subtotal</span>
                  <span>{formatPrice(displayTotals.subtotal)}</span>
                </div>
                <div className={s.totalsRow}>
                  <span>Estimated tax (finalized at Square checkout)</span>
                  <span>{formatPrice(displayTotals.tax)}</span>
                </div>
                <div className={s.grandRow}>
                  <span className={s.grandLabel}>Total</span>
                  <span className={s.grandValue}>{formatPrice(total)}</span>
                </div>
              </div>
              {pricingOffline && (
                <p className={s.payText} role="status">
                  Live Square pricing is temporarily unavailable — final prices are always verified at Square checkout.
                </p>
              )}
              <button className={s.submit} type="submit" disabled={loading} aria-busy={loading}>
                {loading && <span className={s.spinner} aria-hidden="true" />}{' '}
                {loading
                  ? publicDemoMode
                    ? 'Creating demo confirmation…'
                    : 'Preparing Square checkout…'
                  : publicDemoMode
                    ? `Preview Demo Order · ${formatPrice(total)}`
                    : `Continue to Square Checkout · ${formatPrice(total)}`}
              </button>
              {(Object.values(errors).some(Boolean) || apiError) && (
                <p className={s.formError} role="alert">
                  {apiError || 'A few details need a look before we can continue.'}
                </p>
              )}
            </aside>
          </form>
        )}
      </div>
    </main>
  );
}

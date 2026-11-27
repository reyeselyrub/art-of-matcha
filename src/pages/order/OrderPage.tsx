import { useCallback, useEffect, useState } from 'react';
import { useBusinessContact } from '../../config/businessContact';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import {
  clearPendingCheckoutSession,
  confirmationToOrder,
  fetchOrderConfirmation,
  loadLastOrder,
  loadPendingCheckoutSession,
  reconcileOrderPayment,
  saveLastOrder,
  type Order,
} from '../../services/orderService';
import { clearCart } from '../../store/cart';
import { usePublicDemoMode } from '../../store/demoMode';
import { resolveOrderPageState } from './orderVerification';
import s from './OrderPage.module.css';

function readUrlToken(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const t = new URLSearchParams(window.location.search).get('token')?.trim();
  return t || undefined;
}

/**
 * Order confirmation, live status tracking & payment verification page (Phase 3 & Phase 4).
 *
 * Security & operational rules:
 *   - Payment success is established ONLY from a live backend verification response
 *     (`GET /api/checkout/:orderNo` or `POST /api/checkout/:orderNo/reconcile`).
 *   - Never trusts frontend `sessionStorage` `isDemo` or `paymentVerified` flags as proof of payment.
 *   - Demo previews render ONLY when `PUBLIC_DEMO_MODE` is explicitly active.
 */
export function OrderPage({ orderNo }: { orderNo: string }) {
  const navigate = useNavigate();
  const publicDemoMode = usePublicDemoMode();
  const contact = useBusinessContact();
  const [cachedOrder, setCachedOrder] = useState<Order | null>(() => loadLastOrder(orderNo));
  const [backendOrder, setBackendOrder] = useState<Order | null>(null);
  const token =
    readUrlToken() ??
    loadPendingCheckoutSession(orderNo)?.accessToken ??
    cachedOrder?.accessToken;
  const [verifying, setVerifying] = useState<boolean>(() => Boolean(token) && !publicDemoMode);
  const [reconcileError, setReconcileError] = useState<string>('');

  const verifyWithBackend = useCallback(
    async (explicitReconcile = false) => {
      if (!token) return;
      setVerifying(true);
      setReconcileError('');
      try {
        const conf = explicitReconcile
          ? await reconcileOrderPayment(orderNo, token)
          : await fetchOrderConfirmation(orderNo, token, { reconcile: true });
        const mapped = confirmationToOrder(conf, token);
        saveLastOrder(mapped);
        setCachedOrder(mapped);
        setBackendOrder(mapped);
        if (conf.paymentVerified === true) {
          clearPendingCheckoutSession();
          clearCart();
        }
      } catch (e) {
        setReconcileError((e as Error)?.message || 'Could not verify order status with Square right now.');
      } finally {
        setVerifying(false);
      }
    },
    [orderNo, token],
  );

  useEffect(() => {
    if (!token || publicDemoMode) return;
    verifyWithBackend(false);
  }, [token, publicDemoMode, verifyWithBackend]);

  // Poll every 20 seconds while a backend-verified order is actively being prepared in the café
  useEffect(() => {
    if (!token || publicDemoMode || !backendOrder?.paymentVerified) return;
    if (backendOrder.status !== 'paid' && backendOrder.status !== 'preparing') return;
    const id = window.setInterval(() => {
      verifyWithBackend(false);
    }, 20_000);
    return () => window.clearInterval(id);
  }, [token, publicDemoMode, backendOrder?.paymentVerified, backendOrder?.status, verifyWithBackend]);

  const { mode, displayOrder: order } = resolveOrderPageState({
    orderNo,
    cachedOrder,
    backendOrder,
    publicDemoMode,
    verifying,
    hasToken: Boolean(token),
  });

  const baseActions = (
    <div className={s.actions}>
      <button className={s.primaryBtn} onClick={() => navigate(paths.menu())}>Back to the menu</button>
      <button className={s.outlineBtn} onClick={() => navigate(paths.home())}>Home</button>
    </div>
  );

  // 1. Verifying payment status with the backend
  if (mode === 'verifying') {
    return (
      <main className={s.main}>
        <div className={s.inner}>
          <p className={s.thanks}>one moment…</p>
          <h1 className={s.title}>Verifying Your <em className={s.accent}>Payment.</em></h1>
          <p className={s.lede}>
            Confirming your payment with Square for reference <strong className={s.ref}>{orderNo}</strong>. Your order will enter our preparation queue as soon as payment is verified.
          </p>
        </div>
      </main>
    );
  }

  // 2. Order not found or missing access token
  if (mode === 'not_found' || !order) {
    return (
      <main className={s.main}>
        <div className={s.inner}>
          <p className={s.thanks}>hmm, where did it go?</p>
          <h1 className={s.title}>We Can't Find That <em className={s.accent}>Order.</em></h1>
          <p className={s.lede}>
            {reconcileError
              ? reconcileError
              : (
                <>
                  Orders require a valid confirmation link from the browser tab where they were placed. Reference <strong className={s.ref}>{orderNo}</strong> isn't available here.
                </>
              )}
          </p>
          {baseActions}
        </div>
      </main>
    );
  }

  const isDemo = mode === 'demo_preview';
  const isPaid = mode === 'verified_paid';

  // 3. Pending / Awaiting Payment or Declined Payment State (never shown as confirmed!)
  if (mode === 'awaiting_payment' || (!isDemo && !isPaid)) {
    const failed = order.lastPaymentStatus === 'FAILED' || order.lastPaymentStatus === 'CANCELED';
    return (
      <main className={s.main}>
        <div className={s.inner}>
          <p className={s.thanks}>{verifying ? 'checking with Square…' : failed ? 'payment not completed' : 'almost there'}</p>
          <h1 className={s.title}>
            {verifying ? (
              <>Verifying Your <em className={s.accent}>Payment.</em></>
            ) : (
              <>Awaiting <em className={s.accent}>Payment.</em></>
            )}
          </h1>
          <p className={s.lede}>
            Reference <strong className={s.ref}>{order.no}</strong>
            {order.locationName ? ` · ${order.locationName}` : ''} · pickup {order.time}.{' '}
            {failed
              ? `The last payment attempt was not approved (${order.lastFailureReason ?? 'card declined'}). Your card has not been charged and the order has not been sent to the baristas yet.`
              : 'Payment has not been verified yet. This order will only enter the café preparation queue once payment completes on Square.'}
          </p>
          {reconcileError && (
            <p className={s.lede} role="alert">{reconcileError}</p>
          )}
          <ul className={s.items}>
            {order.items.map((c, i) => (
              <li key={i} className={s.item}>
                <span>
                  {c.qty} × {c.name} <span className={s.opts}>{c.opts}</span>
                </span>
                <span>{c.lineStr}</span>
              </li>
            ))}
          </ul>
          <div className={s.totalRow}>
            <span>Amount Due</span>
            <span className={s.total}>{order.totalStr}</span>
          </div>
          <div className={s.actions}>
            {order.checkoutUrl && (
              <button
                className={s.primaryBtn}
                onClick={() => window.location.assign(order.checkoutUrl!)}
              >
                Complete Payment on Square
              </button>
            )}
            <button
              className={s.outlineBtn}
              disabled={verifying}
              onClick={() => verifyWithBackend(true)}
            >
              {verifying ? 'Checking status…' : 'Check Payment Status'}
            </button>
            <button className={s.outlineBtn} onClick={() => navigate(paths.checkout())}>
              Back to checkout
            </button>
          </div>
        </div>
      </main>
    );
  }

  // 4. Verified Paid Confirmation & Live Order Tracking
  // Never fall back to a hardcoded/fictional address — only show Get Directions when the
  // selected pickup location has an owner-approved Google Maps Directions URL.
  const directionsUrl = order.directionsUrl ?? null;

  const isReady = order.status === 'ready_for_pickup';
  const isCompleted = order.status === 'completed';

  const formatEmailStatusNote = (
    label: string,
    info?: { status: string; provider?: string },
  ): string | null => {
    if (!info || info.status === 'none' || info.status === 'skipped') return null;
    if (info.status === 'failed') return `${label} email failed`;
    if (info.status === 'delivered') return `${label} email delivered`;
    if (info.status === 'sent') {
      return info.provider === 'sandbox_sink'
        ? `${label} email preview generated (Sandbox Sink — inspect in /staff → Email Previews)`
        : `${label} email accepted by provider`;
    }
    return null;
  };

  const emailNote =
    formatEmailStatusNote('Ready-for-pickup', order.notifications?.readyEmail) ??
    formatEmailStatusNote('Confirmation', order.notifications?.confirmationEmail);

  return (
    <main className={s.main}>
      <div className={s.inner}>
        <p className={s.thanks}>
          {isDemo ? 'demo — no payment processed' : isReady ? `ready on the counter, ${order.name}` : `thank you, ${order.name}`}
        </p>
        {isDemo && (
          <div
            role="status"
            style={{
              display: 'inline-block',
              marginBottom: '16px',
              padding: '7px 14px',
              borderRadius: '999px',
              background: '#3A5A40',
              color: '#FFF9F1',
              fontSize: '12px',
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              fontWeight: 600,
            }}
          >
            Demo — No payment processed
          </div>
        )}
        <h1 className={s.title}>
          {isDemo ? (
            <>Your Demo Order Is <em className={s.accent}>Whisked.</em></>
          ) : isReady ? (
            <>Your Matcha Is <em className={s.accent}>Ready.</em></>
          ) : isCompleted ? (
            <>Order <em className={s.accent}>Completed.</em></>
          ) : (
            <>Your Order Is <em className={s.accent}>Whisked.</em></>
          )}
        </h1>
        <p className={s.lede}>
          Reference <strong className={s.ref}>{order.no}</strong>
          {order.statusLabel ? (
            <> · status <strong className={s.ref}>{order.statusLabel}</strong></>
          ) : null}
          {order.locationName ? (
            <> · pickup at <strong className={s.ref}>{order.locationName}{order.locationAddress ? ` · ${order.locationAddress}` : order.locationArea ? ` (${order.locationArea})` : ''}</strong></>
          ) : null}{' '}
          · pickup {order.time}.{' '}
          {isDemo
            ? 'This was a simulated order. No payment was taken and nothing will be prepared.'
            : isReady
              ? 'Our baristas have finished preparing your order — it is waiting for you at the pickup counter.'
              : isCompleted
                ? 'This order has been picked up. Enjoy your matcha!'
                : 'Payment verified. Your order is in our barista preparation queue.'}
          {!isDemo && emailNote ? (
            <>
              {' '}
              ({emailNote}.)
            </>
          ) : null}
        </p>
        <ul className={s.items}>
          {order.items.map((c, i) => (
            <li key={i} className={s.item}>
              <span>
                {c.qty} × {c.name} <span className={s.opts}>{c.opts}</span>
              </span>
              <span>{c.lineStr}</span>
            </li>
          ))}
          {order.subtotalStr && (
            <li className={s.item}>
              <span className={s.opts}>Subtotal</span>
              <span className={s.opts}>{order.subtotalStr}</span>
            </li>
          )}
          {order.discountStr && (
            <li className={s.item}>
              <span className={s.opts}>Coupon / Discount</span>
              <span className={s.opts}>{order.discountStr}</span>
            </li>
          )}
          {order.taxStr && (
            <li className={s.item}>
              <span className={s.opts}>Sales tax</span>
              <span className={s.opts}>{order.taxStr}</span>
            </li>
          )}
        </ul>
        <div className={s.totalRow}>
          <span>{isDemo ? 'Total (demo)' : 'Total Paid'}</span>
          <span className={s.total}>{order.totalStr}</span>
        </div>
        {!directionsUrl && (
          <div
            role="note"
            style={{
              margin: '0 0 20px',
              padding: '12px 16px',
              borderRadius: '14px',
              background: 'var(--aom-pink)',
              fontSize: '13.5px',
              lineHeight: 1.55,
              color: 'var(--aom-ink)',
            }}
          >
            <strong>Simulated Pickup Location:</strong>{' '}
            {order.locationName || 'Selected Café'} is a fictional demonstration café with no physical storefront.
            The Directions Demo link below opens Google Maps to <strong>Klyde Warren Park, Dallas, TX</strong> (a public Dallas landmark, not a café address).
          </div>
        )}
        <div className={s.actions}>
          {directionsUrl ? (
            <a
              className={s.primaryBtn}
              href={directionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
            >
              Get Directions to {order.locationName || 'Café'}
            </a>
          ) : (
            <a
              className={s.outlineBtn}
              href="https://www.google.com/maps/dir/?api=1&destination=Klyde+Warren+Park%2C+Dallas%2C+TX"
              target="_blank"
              rel="noopener noreferrer"
              title="Demonstration only — routes to Klyde Warren Park, Dallas, TX (public landmark, not a café address)"
              style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
            >
              Directions Demo (Public Landmark)
            </a>
          )}
          {!isDemo && token && (
            <button
              className={s.outlineBtn}
              disabled={verifying}
              onClick={() => verifyWithBackend(true)}
            >
              {verifying ? 'Refreshing…' : 'Refresh Status'}
            </button>
          )}
          <button className={s.outlineBtn} onClick={() => navigate(paths.menu())}>Back to the menu</button>
          <button className={s.outlineBtn} onClick={() => navigate(paths.home())}>Home</button>
        </div>
        <p style={{ margin: '18px 0 0', fontSize: '13px', opacity: 0.78, lineHeight: 1.5 }}>
          Need help with your order?{' '}
          {contact.supportEmailVerified ? (
            <a href={`mailto:${contact.supportEmail}`}>{contact.supportEmail}</a>
          ) : (
            <span>Customer support: {contact.supportEmail} (demo placeholder)</span>
          )}
          {contact.phoneVerified && contact.phoneHref ? (
            <>
              {' · '}
              <a href={contact.phoneHref}>{contact.phoneDisplay}</a>
            </>
          ) : null}
        </p>
      </div>
    </main>
  );
}

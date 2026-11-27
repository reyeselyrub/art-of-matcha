import type { Order } from '../../services/orderService';

export type OrderViewMode =
  | 'verifying'
  | 'not_found'
  | 'demo_preview'
  | 'awaiting_payment'
  | 'verified_paid';

export interface OrderVerificationInput {
  orderNo: string;
  /** Cached sessionStorage order (untrusted — never proof of payment). */
  cachedOrder: Order | null;
  /** Live order returned directly from the backend checkout verification endpoint. */
  backendOrder: Order | null;
  publicDemoMode: boolean;
  verifying: boolean;
  hasToken: boolean;
}

/**
 * Pure state resolver for `/order/:orderNo`.
 *
 * Security invariants:
 *   1. Payment success (`verified_paid`) is granted ONLY when `backendOrder` came directly from
 *      trusted backend verification (`GET /api/checkout/:orderNo` or `POST .../reconcile`) with
 *      `paymentVerified === true` and matching `orderNo`.
 *   2. Frontend `sessionStorage` flags (`isDemo`, `paymentVerified`) are NEVER trusted as proof
 *      of payment when `publicDemoMode === false`.
 *   3. Demo order preview (`demo_preview`) is permitted ONLY when `publicDemoMode === true`.
 */
export function resolveOrderPageState(input: OrderVerificationInput): {
  mode: OrderViewMode;
  displayOrder: Order | null;
} {
  const { orderNo, cachedOrder, backendOrder, publicDemoMode, verifying, hasToken } = input;

  // Demo preview ONLY when PUBLIC_DEMO_MODE is explicitly enabled
  if (
    publicDemoMode &&
    cachedOrder &&
    cachedOrder.no === orderNo &&
    (cachedOrder.isDemo === true || cachedOrder.no.startsWith('AOM-DEMO-'))
  ) {
    return { mode: 'demo_preview', displayOrder: cachedOrder };
  }

  // Authoritative backend verification result (only trusted source of paymentVerified)
  if (backendOrder && backendOrder.no === orderNo) {
    if (backendOrder.paymentVerified === true) {
      return { mode: 'verified_paid', displayOrder: backendOrder };
    }
    return { mode: 'awaiting_payment', displayOrder: backendOrder };
  }

  // While actively verifying with the backend, show verification state
  if (verifying && hasToken) {
    return { mode: 'verifying', displayOrder: null };
  }

  // Never trust an unverified/tampered cached demo or paid order without a live token
  if (!hasToken) {
    return { mode: 'not_found', displayOrder: null };
  }

  // Token exists, but backend verification failed or hasn't completed — never show as paid
  if (
    cachedOrder &&
    cachedOrder.no === orderNo &&
    !cachedOrder.isDemo &&
    !cachedOrder.no.startsWith('AOM-DEMO-')
  ) {
    return {
      mode: 'awaiting_payment',
      displayOrder: { ...cachedOrder, paymentVerified: false, isDemo: false },
    };
  }

  return { mode: 'not_found', displayOrder: null };
}

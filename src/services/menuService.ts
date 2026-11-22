import type { CartQuote, PublicMenu, QuoteLineRequest } from '../../worker/catalog/types';
import type { CartLine } from '../store/cart';

/**
 * Client for the Worker's menu API (Square-backed prices and availability).
 *
 * Not wired into the UI yet: the website still displays its own menu (src/data/catalog.ts)
 * until the café owner approves Square prices and a sold-out presentation is designed.
 * Photos, copy and colours always stay in the website — the API only supplies price/availability.
 */

export type { CartQuote, MenuGroup, MenuOption, MenuProduct, PublicMenu } from '../../worker/catalog/types';

export class MenuApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MenuApiError';
  }
}

async function call<T>(path: string, init: RequestInit | undefined, fetchFn: typeof fetch, okStatuses: number[] = [200]): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(path, { ...init, headers: { Accept: 'application/json', ...(init?.headers ?? {}) } });
  } catch {
    throw new MenuApiError(0, 'network_error', 'Could not reach the menu service.');
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!okStatuses.includes(res.status) || !body) {
    throw new MenuApiError(res.status, body?.error?.code ?? 'bad_response', body?.error?.message ?? 'Unexpected response from the menu service.');
  }
  return body;
}

/** GET /api/menu */
export const fetchMenu = (fetchFn: typeof fetch = fetch) => call<PublicMenu>('/api/menu', undefined, fetchFn);

/** Basket lines → the quote request (ids, options and quantities only; never prices). */
export const toQuoteLines = (lines: Pick<CartLine, 'pid' | 'qty' | 'config'>[]): QuoteLineRequest[] =>
  lines.map((l) => ({ pid: l.pid, qty: l.qty, config: l.config ? { milk: l.config.milk, sweet: l.config.sweet, extras: { ...l.config.extras } as Record<string, boolean> } : null }));

/** POST /api/cart/quote — 200 when every line is valid, 422 with `issues` otherwise. */
export const quoteBasket = (lines: Pick<CartLine, 'pid' | 'qty' | 'config'>[], fetchFn: typeof fetch = fetch) =>
  call<CartQuote>('/api/cart/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: toQuoteLines(lines) }) }, fetchFn, [200, 422]);

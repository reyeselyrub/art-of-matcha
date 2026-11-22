/**
 * Loads the menu from Square with a short in-memory cache (per Worker isolate).
 *
 * - Fresh for 60 s; concurrent requests share one Square call.
 * - If Square fails, the last good menu is served (marked `stale: true`) for up to 30 minutes,
 *   so a brief Square outage doesn't take the menu down. After that the error surfaces.
 */

import type { AppConfig } from '../env';
import { SquareClient } from '../square/client';
import { buildMenu } from './menu';
import { loadCatalogIndex } from './squareCatalog';
import type { PublicMenu } from './types';

export const MENU_TTL_MS = 60_000;
export const MENU_STALE_MS = 30 * 60_000;

interface Entry {
  key: string;
  menu: PublicMenu;
  at: number;
}

let cached: Entry | null = null;
let inflight: { key: string; promise: Promise<PublicMenu> } | null = null;
const currencyByLocation = new Map<string, string>();

export function clearMenuCache() {
  cached = null;
  inflight = null;
  currencyByLocation.clear();
}

export async function locationCurrency(square: SquareClient, locationId: string): Promise<string> {
  const hit = currencyByLocation.get(locationId);
  if (hit) return hit;
  const loc = await square.retrieveLocation(locationId);
  const currency = loc.currency ?? 'USD';
  currencyByLocation.set(locationId, currency);
  return currency;
}

export async function getMenu(config: AppConfig, fetchFn: typeof fetch, now: () => number = Date.now): Promise<PublicMenu> {
  const { environment, accessToken, locationId } = config.square;
  const key = `${environment}:${locationId}`;
  const t = now();
  if (cached && cached.key === key && t - cached.at < MENU_TTL_MS) return cached.menu;
  if (inflight && inflight.key === key) return inflight.promise;

  const promise = (async () => {
    const square = new SquareClient({ environment, accessToken: accessToken!, fetch: fetchFn });
    const [index, currency] = await Promise.all([loadCatalogIndex(square), locationCurrency(square, locationId!)]);
    const menu = buildMenu(index, { locationId: locationId!, currency, environment, now: new Date(now()) });
    cached = { key, menu, at: now() };
    return menu;
  })();
  inflight = { key, promise };
  try {
    return await promise;
  } catch (e) {
    if (cached && cached.key === key && t - cached.at < MENU_STALE_MS) return { ...cached.menu, stale: true };
    throw e;
  } finally {
    if (inflight?.promise === promise) inflight = null;
  }
}

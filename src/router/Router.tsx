import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { closeOverlays, patchUi, uiStore } from '../store/ui';
import { parseRoute, paths, type Route } from './routes';

/**
 * History-API router with:
 *   - Per-history-entry scroll restoration (Back / Forward / Product Back / Basket Back)
 *   - Resilient scroll settle loop (handles delayed images & async lists without fragile fixed delays)
 *   - Reliable fixed-header-offset anchor scrolling (works across route transitions & reduced motion)
 *   - Basket overlay history integration so Browser Back closes Basket without kicking users to Home
 */

export interface NavigateOptions {
  replace?: boolean;
  /** Keep the current scroll position (e.g. switching menu category filters). */
  scroll?: boolean;
}

interface HistoryEntryState {
  aomKey: string;
  aomIdx: number;
  aomBasket?: boolean;
  aomBrowseUrl?: string;
  aomBrowseLabel?: string;
}

interface RouterValue {
  route: Route;
  pathname: string;
  search: string;
  hash: string;
  /** Label describing where Back will return (e.g. "Menu" or "Home"). */
  backLabel: string;
  /** Navigate to a new route or anchor. */
  navigate: (to: string, options?: NavigateOptions) => void;
  /** Return to the previous history entry (restoring exact scroll & filters), or fallback URL. */
  goBack: (fallback?: string) => void;
  /** Close Basket cleanly, popping its history marker if present. */
  closeBasketClean: () => void;
  /** From Basket (or Product), return directly to the previous browsing page (Menu or Home). */
  returnFromBasket: () => void;
}

const RouterContext = createContext<RouterValue | null>(null);

const base = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
const strip = (p: string) => (base && p.startsWith(base) ? p.slice(base.length) || '/' : p);
const prefersReduced = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const HEADER_OFFSET = 84;
const SCROLL_STORAGE_KEY = 'aom_scroll_positions_v1';

const memoryScrolls = new Map<string, number>();

function makeKey(): string {
  return `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function readStoredScrolls(): Record<string, number> {
  if (typeof sessionStorage === 'undefined') return {};
  try {
    const raw = sessionStorage.getItem(SCROLL_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function saveScrollForKey(key: string, y: number): void {
  if (!key || !Number.isFinite(y)) return;
  const clamped = Math.max(0, Math.round(y));
  memoryScrolls.set(key, clamped);
  if (typeof sessionStorage === 'undefined') return;
  try {
    const all = readStoredScrolls();
    all[key] = clamped;
    // Keep the most recent 60 keys to stay tiny
    const keys = Object.keys(all);
    if (keys.length > 60) {
      for (const old of keys.slice(0, keys.length - 60)) delete all[old];
    }
    sessionStorage.setItem(SCROLL_STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* private mode / quota */
  }
}

function loadScrollForKey(key: string | undefined): number | null {
  if (!key) return null;
  if (memoryScrolls.has(key)) return memoryScrolls.get(key)!;
  const stored = readStoredScrolls()[key];
  return typeof stored === 'number' && Number.isFinite(stored) ? stored : null;
}

function readHistoryState(): HistoryEntryState | null {
  if (typeof history === 'undefined') return null;
  const st = history.state as Partial<HistoryEntryState> | null;
  if (st && typeof st.aomKey === 'string' && typeof st.aomIdx === 'number') {
    return st as HistoryEntryState;
  }
  return null;
}

function isBrowsingRoute(route: Route): boolean {
  return route.name === 'home' || route.name === 'menu' || route.name === 'locations';
}

function labelForRoute(route: Route): string {
  switch (route.name) {
    case 'menu':
      return 'Menu';
    case 'home':
      return 'Home';
    case 'locations':
      return 'Locations';
    default:
      return 'Menu';
  }
}

export function scrollToAnchor(
  id: string,
  behavior: ScrollBehavior = prefersReduced() ? 'auto' : 'smooth',
): boolean {
  if (typeof document === 'undefined' || !id) return false;
  const el = document.getElementById(id);
  if (!el) return false;
  const top = Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY - HEADER_OFFSET));
  window.scrollTo({ top, behavior });
  return true;
}

/** Waits for an anchored element to mount (handles async pages/images) and scrolls cleanly to it. */
function scrollToAnchorWhenReady(id: string, samePage = false): () => void {
  if (!id || typeof window === 'undefined') return () => {};
  let cancelled = false;
  let rafId = 0;
  let settleTimer1: number | undefined;
  let settleTimer2: number | undefined;
  let observer: MutationObserver | null = null;
  const startedAt = performance.now();
  // Smooth scroll on the same page; instant jump across pages so tall sections (like the 600vh hero)
  // never overshoot or fight layout settling mid-animation.
  const behavior: ScrollBehavior = samePage && !prefersReduced() ? 'smooth' : 'auto';

  const stop = () => {
    cancelled = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (settleTimer1) clearTimeout(settleTimer1);
    if (settleTimer2) clearTimeout(settleTimer2);
    observer?.disconnect();
    observer = null;
  };

  const tryScroll = (): boolean => {
    if (cancelled) return true;
    const el = document.getElementById(id);
    if (!el) return false;
    scrollToAnchor(id, behavior);
    if (behavior === 'auto') {
      // Re-align cleanly after async layout/images settle on newly mounted pages
      settleTimer1 = window.setTimeout(() => {
        if (!cancelled) scrollToAnchor(id, 'auto');
      }, 150);
      settleTimer2 = window.setTimeout(() => {
        if (!cancelled) scrollToAnchor(id, 'auto');
        stop();
      }, 420);
    } else {
      settleTimer1 = window.setTimeout(stop, 700);
    }
    return true;
  };

  rafId = requestAnimationFrame(() => {
    if (tryScroll()) return;
    observer = new MutationObserver(() => {
      if (tryScroll() || performance.now() - startedAt > 1200) {
        observer?.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    settleTimer1 = window.setTimeout(stop, 1200);
  });

  return stop;
}

/**
 * Restores an exact saved scroll position across delayed image loads & dynamic content renders,
 * cancelling immediately if the user starts scrolling manually.
 */
function restoreScrollPosition(targetY: number, onDone?: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  let cancelled = false;
  let rafId = 0;
  let resizeObs: ResizeObserver | null = null;
  let deadlineTimer: number | undefined;
  const startedAt = performance.now();

  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    resizeObs?.disconnect();
    resizeObs = null;
    window.removeEventListener('wheel', stop);
    window.removeEventListener('touchstart', stop);
    window.removeEventListener('pointerdown', stop);
    window.removeEventListener('keydown', onKey);
    onDone?.();
  };

  const onKey = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
      stop();
    }
  };

  window.addEventListener('wheel', stop, { passive: true });
  window.addEventListener('touchstart', stop, { passive: true });
  window.addEventListener('pointerdown', stop, { passive: true });
  window.addEventListener('keydown', onKey);

  const apply = () => {
    if (cancelled) return;
    window.scrollTo({ top: targetY, behavior: 'auto' });
    const reached = Math.abs(window.scrollY - targetY) <= 2;
    const maxScrollable = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (reached && maxScrollable >= targetY && performance.now() - startedAt > 120) {
      stop();
    }
  };

  // Immediate + next frame + ResizeObserver for dynamic images/API data
  apply();
  rafId = requestAnimationFrame(() => {
    apply();
    rafId = requestAnimationFrame(apply);
  });

  if (typeof ResizeObserver !== 'undefined' && document.body) {
    resizeObs = new ResizeObserver(() => {
      if (!cancelled) apply();
    });
    resizeObs.observe(document.body);
  }

  deadlineTimer = window.setTimeout(stop, 850);
  return stop;
}

interface LocationSnapshot {
  pathname: string;
  search: string;
  hash: string;
  key: string;
  idx: number;
  action: 'init' | 'push' | 'replace' | 'pop';
  basketMarker: boolean;
  browseUrl?: string;
  browseLabel?: string;
}

function readLocation(action: LocationSnapshot['action']): LocationSnapshot {
  const pathname = strip(window.location.pathname);
  const search = window.location.search;
  const hash = window.location.hash;
  let st = readHistoryState();
  if (!st) {
    st = { aomKey: makeKey(), aomIdx: 0 };
    try {
      history.replaceState(st, '', window.location.href);
    } catch {
      /* ignore restricted history */
    }
  }
  return {
    pathname,
    search,
    hash,
    key: st.aomKey,
    idx: st.aomIdx,
    action,
    basketMarker: Boolean(st.aomBasket),
    browseUrl: st.aomBrowseUrl,
    browseLabel: st.aomBrowseLabel,
  };
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState<LocationSnapshot>(() => readLocation('init'));
  const locRef = useRef(loc);
  locRef.current = loc;

  const skipScrollRef = useRef(false);
  const restoringRef = useRef(false);
  const pendingBackActionRef = useRef<(() => void) | null>(null);
  const lastBrowseRef = useRef<{ url: string; label: string }>({
    url: paths.menu(),
    label: 'Menu',
  });

  // Track last real browsing page (Home / Menu / Locations) including query params & hash
  const currentRoute = useMemo(() => parseRoute(loc.pathname, loc.search), [loc.pathname, loc.search]);
  useEffect(() => {
    if (isBrowsingRoute(currentRoute)) {
      const fullUrl = loc.pathname + loc.search + loc.hash;
      lastBrowseRef.current = { url: fullUrl, label: labelForRoute(currentRoute) };
    }
  }, [currentRoute, loc.pathname, loc.search, loc.hash]);

  // Continuously save scrollY for the active non-basket history entry
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    let scrollRaf = 0;
    const onScroll = () => {
      if (restoringRef.current || uiStore.get().basketOpen) return;
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (!restoringRef.current && !uiStore.get().basketOpen && !locRef.current.basketMarker) {
          saveScrollForKey(locRef.current.key, window.scrollY);
        }
      });
    };

    const onPop = () => {
      const prevLoc = locRef.current;
      const next = readLocation('pop');

      // Closing the Basket overlay via Browser Back keeps exact page & scroll untouched!
      if (prevLoc.basketMarker && !next.basketMarker && prevLoc.pathname === next.pathname && prevLoc.search === next.search && prevLoc.hash === next.hash) {
        if (uiStore.get().basketOpen) {
          patchUi({ basketOpen: false, selKey: null });
        }
        skipScrollRef.current = true;
        setLoc(next);
        const followUp = pendingBackActionRef.current;
        pendingBackActionRef.current = null;
        if (followUp) followUp();
        return;
      }

      // If navigating back into a basket marker entry, open the basket cleanly
      if (next.basketMarker) {
        patchUi({ basketOpen: true });
        skipScrollRef.current = true;
        setLoc(next);
        return;
      }

      // Normal Back/Forward between pages: close any open overlay
      if (uiStore.get().basketOpen || uiStore.get().searchOpen || uiStore.get().menuOpen) {
        closeOverlays();
      }
      setLoc(next);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('popstate', onPop);
    return () => {
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('popstate', onPop);
    };
  }, []);

  // Push a lightweight same-URL history marker whenever Basket opens so Browser Back closes Basket
  // instead of navigating away to Home.
  useEffect(() => {
    let prevOpen = uiStore.get().basketOpen;
    return uiStore.subscribe(() => {
      const nowOpen = uiStore.get().basketOpen;
      if (nowOpen === prevOpen) return;
      prevOpen = nowOpen;
      const st = readHistoryState();
      if (nowOpen && !st?.aomBasket) {
        // Persist underlying page scroll right before Basket overlay opens
        if (st?.aomKey) saveScrollForKey(st.aomKey, window.scrollY);
        const nextState: HistoryEntryState = {
          aomKey: makeKey(),
          aomIdx: (st?.aomIdx ?? locRef.current.idx) + 1,
          aomBasket: true,
          aomBrowseUrl: st?.aomBrowseUrl ?? lastBrowseRef.current.url,
          aomBrowseLabel: st?.aomBrowseLabel ?? lastBrowseRef.current.label,
        };
        try {
          history.pushState(nextState, '', window.location.href);
        } catch {
          /* ignore */
        }
        skipScrollRef.current = true;
        setLoc({
          ...locRef.current,
          key: nextState.aomKey,
          idx: nextState.aomIdx,
          action: 'push',
          basketMarker: true,
          browseUrl: nextState.aomBrowseUrl,
          browseLabel: nextState.aomBrowseLabel,
        });
      }
    });
  }, []);

  const prevPathnameRef = useRef(loc.pathname);

  // Perform scroll restoration (on popstate) or anchor/top scroll (on forward navigation)
  useEffect(() => {
    const samePage = prevPathnameRef.current === loc.pathname;
    prevPathnameRef.current = loc.pathname;

    if (skipScrollRef.current) {
      skipScrollRef.current = false;
      return;
    }

    if (loc.action === 'pop') {
      const savedY = loadScrollForKey(loc.key);
      if (savedY !== null) {
        restoringRef.current = true;
        return restoreScrollPosition(savedY, () => {
          restoringRef.current = false;
        });
      }
      if (loc.hash.length > 1) {
        return scrollToAnchorWhenReady(loc.hash.slice(1), samePage);
      }
      return;
    }

    const anchor = loc.hash.slice(1);
    if (anchor) {
      return scrollToAnchorWhenReady(anchor, samePage);
    }

    if (loc.action !== 'init') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [loc]);

  const navigate = useCallback((to: string, options: NavigateOptions = {}) => {
    const cur = locRef.current;
    const st = readHistoryState();
    // Save current page scroll before leaving (unless we're currently inside the basket marker)
    if (!cur.basketMarker && !uiStore.get().basketOpen) {
      saveScrollForKey(cur.key, window.scrollY);
    }

    const wasBasketMarker = Boolean(st?.aomBasket);
    closeOverlays();
    skipScrollRef.current = options.scroll === false;

    const url = new URL(to, window.location.origin);
    const destPath = strip(url.pathname);
    const destRoute = parseRoute(destPath, url.search);
    const full = base + url.pathname + url.search + url.hash;

    // Remember the last browsing context when moving into product or checkout
    const curRoute = parseRoute(cur.pathname, cur.search);
    const browseUrl = isBrowsingRoute(curRoute)
      ? cur.pathname + cur.search + cur.hash
      : (cur.browseUrl ?? lastBrowseRef.current.url);
    const browseLabel = isBrowsingRoute(curRoute)
      ? labelForRoute(curRoute)
      : (cur.browseLabel ?? lastBrowseRef.current.label);

    const replace = Boolean(options.replace || wasBasketMarker);
    const nextState: HistoryEntryState = {
      aomKey: replace && !wasBasketMarker ? cur.key : makeKey(),
      aomIdx: replace ? cur.idx : cur.idx + 1,
      aomBasket: false,
      ...(destRoute.name === 'product' || destRoute.name === 'checkout'
        ? { aomBrowseUrl: browseUrl, aomBrowseLabel: browseLabel }
        : {}),
    };

    if (replace) {
      history.replaceState(nextState, '', full);
    } else {
      history.pushState(nextState, '', full);
    }

    setLoc({
      pathname: destPath,
      search: url.search,
      hash: url.hash,
      key: nextState.aomKey,
      idx: nextState.aomIdx,
      action: replace ? 'replace' : 'push',
      basketMarker: false,
      browseUrl: nextState.aomBrowseUrl,
      browseLabel: nextState.aomBrowseLabel,
    });
  }, []);

  const goBack = useCallback(
    (fallback?: string) => {
      const st = readHistoryState();
      if (st && st.aomIdx > 0) {
        if (st.aomBasket) {
          // Pop basket marker + current entry cleanly
          history.go(-2);
        } else {
          history.back();
        }
        return;
      }
      navigate(fallback ?? locRef.current.browseUrl ?? lastBrowseRef.current.url);
    },
    [navigate],
  );

  const closeBasketClean = useCallback(() => {
    const st = readHistoryState();
    if (st?.aomBasket) {
      history.back();
    } else {
      patchUi({ basketOpen: false, selKey: null });
    }
  }, []);

  const returnFromBasket = useCallback(() => {
    const cur = locRef.current;
    const curRoute = parseRoute(cur.pathname, cur.search);
    const st = readHistoryState();

    // If customer opened Basket from Menu, Home, or Locations -> simply close Basket and stay right there!
    if (isBrowsingRoute(curRoute)) {
      if (st?.aomBasket) {
        history.back();
      } else {
        patchUi({ basketOpen: false, selKey: null });
      }
      return;
    }

    // Customer is on Product (e.g. Menu -> Product -> Basket -> Back, or Home -> Product -> Basket -> Back)
    if (st && st.aomBasket && st.aomIdx >= 2) {
      // Pop both Basket marker AND Product page in one atomic back jump so exact Menu/Home scroll & filters restore!
      patchUi({ basketOpen: false, selKey: null });
      history.go(-2);
      return;
    }
    if (st && !st.aomBasket && st.aomIdx >= 1) {
      patchUi({ basketOpen: false, selKey: null });
      history.back();
      return;
    }

    navigate(cur.browseUrl ?? lastBrowseRef.current.url);
  }, [navigate]);

  const backLabel = useMemo(() => {
    if (isBrowsingRoute(currentRoute)) return labelForRoute(currentRoute);
    return loc.browseLabel ?? lastBrowseRef.current.label ?? 'Menu';
  }, [currentRoute, loc.browseLabel]);

  const value = useMemo<RouterValue>(
    () => ({
      route: currentRoute,
      pathname: loc.pathname,
      search: loc.search,
      hash: loc.hash,
      backLabel,
      navigate,
      goBack,
      closeBasketClean,
      returnFromBasket,
    }),
    [currentRoute, loc.pathname, loc.search, loc.hash, backLabel, navigate, goBack, closeBasketClean, returnFromBasket],
  );

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter must be used inside <RouterProvider>');
  return ctx;
}

export const useRoute = () => useRouter().route;
export const useSearch = () => useRouter().search;
export const useNavigate = () => useRouter().navigate;
export const useGoBack = () => useRouter().goBack;
export const useBackLabel = () => useRouter().backLabel;
export const useBasketNavigation = () => {
  const r = useRouter();
  return {
    backLabel: r.backLabel,
    closeBasketClean: r.closeBasketClean,
    returnFromBasket: r.returnFromBasket,
  };
};

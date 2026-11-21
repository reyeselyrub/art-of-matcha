import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { closeOverlays } from '../store/ui';
import { parseRoute, type Route } from './routes';

/**
 * Small history-API router (the site has seven pages; no extra dependency needed).
 * Navigation closes open overlays and restores scroll the way the design prototype did:
 * to the top, or smoothly to a home-page anchor offset by the fixed header.
 */

interface NavigateOptions {
  replace?: boolean;
  /** keep the current scroll position (e.g. switching menu filters) */
  scroll?: boolean;
}

interface RouterValue {
  route: Route;
  pathname: string;
  search: string;
  navigate: (to: string, options?: NavigateOptions) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

const base = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
const strip = (p: string) => (base && p.startsWith(base) ? p.slice(base.length) || '/' : p);
const prefersReduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const HEADER_OFFSET = 64;

export function scrollToAnchor(id: string, behavior: ScrollBehavior = prefersReduced() ? 'auto' : 'smooth') {
  const el = document.getElementById(id);
  if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - HEADER_OFFSET, behavior });
}

const read = () => ({ pathname: strip(window.location.pathname), search: window.location.search, hash: window.location.hash });

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState(read);
  const skipScroll = useRef(false);

  useEffect(() => {
    const onPop = () => setLoc(read());
    window.addEventListener('popstate', onPop);
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Scroll after every location change (anchor or top), once the new page has rendered.
  useEffect(() => {
    if (skipScroll.current) {
      skipScroll.current = false;
      return;
    }
    const anchor = loc.hash.slice(1);
    const t = setTimeout(() => (anchor ? scrollToAnchor(anchor) : window.scrollTo(0, 0)), anchor ? 90 : 0);
    return () => clearTimeout(t);
  }, [loc]);

  const navigate = useCallback((to: string, options: NavigateOptions = {}) => {
    closeOverlays();
    skipScroll.current = options.scroll === false;
    const url = new URL(to, window.location.origin);
    const full = base + url.pathname + url.search + url.hash;
    if (options.replace) history.replaceState(null, '', full);
    else history.pushState(null, '', full);
    setLoc(read());
  }, []);

  const value = useMemo<RouterValue>(
    () => ({ route: parseRoute(loc.pathname, loc.search), pathname: loc.pathname, search: loc.search, navigate }),
    [loc, navigate],
  );
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter must be used inside <RouterProvider>');
  return ctx;
}

export const useRoute = () => useRouter().route;
export const useNavigate = () => useRouter().navigate;

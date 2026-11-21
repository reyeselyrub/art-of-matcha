import { useSyncExternalStore } from 'react';
import { SITE } from '../config/site';

const subscribe = (cb: () => void) => {
  window.addEventListener('resize', cb);
  return () => window.removeEventListener('resize', cb);
};

export const useViewportWidth = () => useSyncExternalStore(subscribe, () => window.innerWidth, () => 1280);
export const useViewportHeight = () => useSyncExternalStore(subscribe, () => window.innerHeight, () => 800);

/** true below the design's 820px mobile breakpoint */
export const useIsMobile = () => useViewportWidth() < SITE.mobileBreakpoint;

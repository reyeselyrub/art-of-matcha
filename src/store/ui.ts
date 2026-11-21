import { createStore, useStore } from '../lib/createStore';

/** Transient interface state (overlays, toast, drag) — never persisted. */
export interface UiState {
  basketOpen: boolean;
  /** basket line currently highlighted ("inspecting") */
  selKey: string | null;
  searchOpen: boolean;
  accountOpen: boolean;
  menuOpen: boolean;
  /** title of the placeholder info dialog (FAQs, Privacy, Terms) */
  info: string | null;
  toast: string | null;
  /** header becomes solid once the hero has scrolled away */
  navSolid: boolean;
  /** menu dock collapsed to its summary pill */
  dockMin: boolean;
  /** product currently being dragged toward the dock */
  drag: { pid: string; x: number; y: number } | null;
  dragOver: boolean;
  dragNear: boolean;
}

const initialDockMin = typeof window !== 'undefined' && window.innerHeight < 720;

export const uiStore = createStore<UiState>({
  basketOpen: false,
  selKey: null,
  searchOpen: false,
  accountOpen: false,
  menuOpen: false,
  info: null,
  toast: null,
  navSolid: false,
  dockMin: initialDockMin,
  drag: null,
  dragOver: false,
  dragNear: false,
});

export const useUi = <U,>(selector: (s: UiState) => U): U => useStore(uiStore, selector);

export const patchUi = (patch: Partial<UiState> | ((s: UiState) => Partial<UiState>)) =>
  uiStore.set((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) }));

export const closeOverlays = () =>
  patchUi({ basketOpen: false, searchOpen: false, accountOpen: false, menuOpen: false, info: null, selKey: null });

export const openBasket = (selKey: string | null = null) =>
  patchUi((s) => ({ basketOpen: true, toast: null, accountOpen: false, selKey: selKey ?? s.selKey }));

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(message: string, ms = 3400) {
  clearTimeout(toastTimer);
  patchUi({ toast: message });
  toastTimer = setTimeout(() => patchUi({ toast: null }), ms);
}

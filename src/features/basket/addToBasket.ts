import { findProduct } from '../../data/catalog';
import type { DrinkConfig } from '../../domain/drinkConfig';
import { addItem, MAX_QTY_PER_LINE } from '../../store/cart';
import { showToast } from '../../store/ui';
import { bumpBasket, flyToBasket } from './effects';

interface AddOptions {
  config?: DrinkConfig | null;
  qty?: number;
  /** element the fly-to-basket animation starts from */
  source?: Element | null;
  /** normalised drop position inside the dock (drag & drop) */
  drop?: { x: number; y: number };
}

/** Add to basket with the design's feedback: fly/bump animation and a toast. */
export function addToBasket(pid: string, { config = null, qty = 1, source, drop }: AddOptions = {}) {
  const product = findProduct(pid);
  if (!product) return;
  const res = addItem(pid, config, qty, drop);
  if (!res) return;
  if (res.added === 0) {
    showToast(`You already have ${MAX_QTY_PER_LINE} × ${product.name} — that's our limit`);
    return;
  }
  if (drop) bumpBasket();
  else flyToBasket(source, product.tint);
  showToast(`${res.added > 1 ? res.added + ' × ' : ''}${product.name} added`);
}

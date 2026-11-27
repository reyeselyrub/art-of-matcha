import { STORAGE_KEYS } from '../src/config/site';
import { findProduct, type DrinkProduct } from '../src/data/catalog';
import { defaultConfig, lineKey } from '../src/domain/drinkConfig';
import { addItem, cartStore, changeQty, clearCart, loadCart, MAX_QTY_PER_LINE, removeLine, summarise, updateLineConfig } from '../src/store/cart';
import { MemoryStorage } from './helpers';

const strawberry = findProduct('strawberry-cloud') as DrinkProduct;

beforeEach(() => clearCart());

describe('cart actions', () => {
  it('merges identical items into one line', () => {
    addItem('strawberry-cloud', null);
    addItem('strawberry-cloud', defaultConfig(strawberry), 2);
    const { lines } = cartStore.get();
    expect(lines).toHaveLength(1);
    expect(lines[0].qty).toBe(3);
  });

  it('keeps differently customised drinks on separate lines', () => {
    addItem('strawberry-cloud', null);
    addItem('strawberry-cloud', { ...defaultConfig(strawberry), milk: 'oat' });
    expect(cartStore.get().lines).toHaveLength(2);
  });

  it('caps a line at the maximum quantity and reports what was added', () => {
    const first = addItem('melt-cookie', null, 18);
    expect(first?.added).toBe(18);
    const second = addItem('melt-cookie', null, 5);
    expect(second?.added).toBe(MAX_QTY_PER_LINE - 18);
    expect(cartStore.get().lines[0].qty).toBe(MAX_QTY_PER_LINE);
    expect(addItem('melt-cookie', null)?.added).toBe(0);
  });

  it('ignores unknown products', () => {
    expect(addItem('not-a-product', null)).toBeNull();
    expect(cartStore.get().lines).toHaveLength(0);
  });

  it('removes a line when quantity reaches zero', () => {
    const r = addItem('melt-cookie', null, 1)!;
    changeQty(r.key, -1);
    expect(cartStore.get().lines).toHaveLength(0);
  });

  it('removeLine deletes the line and its illustrations', () => {
    const r = addItem('melt-cookie', null, 3)!;
    expect(cartStore.get().minis).toHaveLength(3);
    removeLine(r.key);
    expect(cartStore.get()).toEqual({ lines: [], minis: [] });
  });

  it('keeps one miniature illustration per unit', () => {
    const r = addItem('strawberry-mochi', null, 2)!;
    addItem('everyday', null, 1);
    expect(cartStore.get().minis).toHaveLength(3);
    changeQty(r.key, -1);
    expect(cartStore.get().minis).toHaveLength(2);
  });

  it('places a dropped item where it was dropped', () => {
    addItem('melt-cookie', null, 1, { x: 0.25, y: 0.75 });
    const [m] = cartStore.get().minis;
    expect(m.x).toBe(0.25);
    expect(m.y).toBe(0.75);
  });
});

describe('editing a line', () => {
  it('changes options and carries the illustrations over', () => {
    const r = addItem('strawberry-cloud', null, 2)!;
    const before = cartStore.get().minis.map((m) => m.id);
    const key = updateLineConfig(r.key, { ...defaultConfig(strawberry), milk: 'oat' })!;
    const { lines, minis } = cartStore.get();
    expect(lines).toHaveLength(1);
    expect(lines[0].key).toBe(key);
    expect(lines[0].config?.milk).toBe('oat');
    expect(minis.map((m) => m.id)).toEqual(before);
    expect(minis.every((m) => m.key === key)).toBe(true);
  });

  it('merges into an existing identical line', () => {
    addItem('strawberry-cloud', { ...defaultConfig(strawberry), milk: 'oat' }, 1);
    const r = addItem('strawberry-cloud', null, 2)!;
    updateLineConfig(r.key, { ...defaultConfig(strawberry), milk: 'oat' });
    const { lines } = cartStore.get();
    expect(lines).toHaveLength(1);
    expect(lines[0].qty).toBe(3);
  });
});

describe('summary', () => {
  it('derives names and prices from the catalogue', () => {
    addItem('strawberry-cloud', { ...defaultConfig(strawberry), milk: 'oat' }, 2); // 7.75 x 2 = 1550
    addItem('melt-cookie', null, 1); // 4.50
    const s = summarise(cartStore.get().lines);
    expect(s.count).toBe(3);
    expect(s.totals.subtotal).toBe(2000);
    expect(s.totals.tax).toBe(160);
    expect(s.lines[0].opts).toBe('Oat Milk');
  });
});

describe('persistence', () => {
  it('migrates a prototype basket (aom_cart_v1) and ignores stored prices', () => {
    const storage = new MemoryStorage();
    const key = lineKey('strawberry-cloud', defaultConfig(strawberry));
    storage.setItem(
      STORAGE_KEYS.legacyCart,
      JSON.stringify([
        { key, pid: 'strawberry-cloud', name: 'Hacked', opts: 'x', unit: 0.01, qty: 2, cfg: { pid: 'strawberry-cloud', milk: 'whole', sweet: 'Regular', extras: {} } },
        { key: 'melt-cookie|', pid: 'melt-cookie', unit: 3.75, qty: 1, cfg: null },
        { pid: 'deleted-product', qty: 1 },
      ]),
    );
    storage.setItem(STORAGE_KEYS.legacyMinis, JSON.stringify([{ id: 'm1', key, x: 0.1, y: 0.2, z: 1 }]));
    const state = loadCart(storage);
    expect(state.lines.map((l) => [l.pid, l.qty])).toEqual([['strawberry-cloud', 2], ['melt-cookie', 1]]);
    expect(summarise(state.lines).totals.subtotal).toBe(700 * 2 + 450);
    expect(state.minis).toHaveLength(3);
    expect(state.minis.find((m) => m.id === 'm1')).toMatchObject({ x: 0.1, y: 0.2 });
    expect(storage.getItem(STORAGE_KEYS.legacyCart)).toBeNull();
    expect(storage.getItem(STORAGE_KEYS.cart)).not.toBeNull();
  });

  it('survives corrupt storage', () => {
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEYS.cart, '{not json');
    expect(loadCart(storage)).toEqual({ lines: [], minis: [] });
    storage.setItem(STORAGE_KEYS.cart, JSON.stringify({ version: 2, lines: [{ pid: 'everyday', qty: 'many' }, null, { pid: 'everyday', qty: 99 }], minis: 'x' }));
    const s = loadCart(storage);
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0].qty).toBe(MAX_QTY_PER_LINE);
  });
});

import { EXTRAS, MILKS, findProduct } from '../../src/data/catalog';
import { defaultConfig } from '../../src/domain/drinkConfig';
import { addItem, cartStore, clearCart, summarise } from '../../src/store/cart';
import {
  liveProductPrice,
  liveUnitPrice,
  loadLiveMenu,
  menuStore,
  resetLiveMenu,
} from '../../src/store/menu';
import { clearMenuCache } from '../../worker/catalog/menuService';
import {
  APPROVED_SANDBOX_PRICE_UPDATES,
  EXCLUDED_SANDBOX_PRODUCTS,
} from '../../worker/catalog/priceSync';
import { fakeSquareApi, importedCatalog, item } from './catalogHelpers';
import { devEnv, setup, TEST_DIAG } from './helpers';

// Original pre-sync prices to simulate live Square Sandbox before synchronization
const PRE_SYNC_PRICES: Record<string, number> = {
  'strawberry-cloud': 750,
  'blueberry-dream': 775,
  'vanilla-cloud': 725,
  everyday: 575,
  'honey-glow': 625,
  'coconut-kiss': 675,
  'dirty-little': 700,
  'melt-cookie': 375,
  'strawberry-mochi': 450,
  'matcha-cheesecake': 650,
  'pink-croissant': 525,
};

async function preSyncCatalog() {
  const objs = await importedCatalog();
  for (const [pid, cents] of Object.entries(PRE_SYNC_PRICES)) {
    item(objs, pid).item_data!.variations![0].item_variation_data!.price_money!.amount = cents;
  }
  return objs;
}

describe('Approved Square Sandbox Price Synchronization & Frontend Live Pricing', () => {
  beforeEach(() => {
    clearMenuCache();
    resetLiveMenu();
    clearCart();
  });

  it('1. previews and applies ONLY the 8 approved price updates in-place with version checks, leaving 3 excluded products and all modifiers untouched', async () => {
    const objs = await preSyncCatalog();
    const api = fakeSquareApi({ objects: objs });
    const { call } = setup({ fetch: api.fetch });

    // Record exact pre-sync IDs and versions for all 11 products
    const beforeSnapshot = Object.keys(PRE_SYNC_PRICES).map((pid) => {
      const it = item(objs, pid);
      const v = it.item_data!.variations![0];
      return { pid, itemId: it.id, varId: v.id, version: v.version!, name: it.item_data!.name };
    });

    // Prime GET /api/menu cache with pre-sync prices first
    const menuBefore = await call('/api/menu');
    expect(menuBefore.res.status).toBe(200);
    expect(menuBefore.body.products.find((p: any) => p.id === 'strawberry-cloud').price).toBe(750);

    // Step 1: Preview (read-only)
    const preview = await call('/api/dev/catalog/prices/preview', {
      headers: { Authorization: `Bearer ${TEST_DIAG}` },
    });
    expect(preview.res.status).toBe(200);
    expect(preview.body.environment).toBe('sandbox');
    expect(preview.body.pendingUpdatesCount).toBe(8);
    expect(preview.body.excluded).toHaveLength(3);
    expect(preview.body.hash).toMatch(/^[a-f0-9]{64}$/);

    // Outdated / mismatched hash is rejected with 409 without calling batch-upsert
    const badConfirm = await call('/api/dev/catalog/prices/apply', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_DIAG}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: '0'.repeat(64) }),
    });
    expect(badConfirm.res.status).toBe(409);
    expect(badConfirm.body.error.code).toBe('plan_changed');
    expect(api.calls.filter((c) => c.path === '/v2/catalog/batch-upsert')).toHaveLength(0);

    // Step 2: Apply using the exact fresh hash
    const applied = await call('/api/dev/catalog/prices/apply', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_DIAG}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: preview.body.hash }),
    });
    expect(applied.res.status).toBe(200);
    expect(applied.body.updatedCount).toBe(8);

    // Verify batch-upsert sent ONLY the 8 existing ITEM_VARIATION objects (zero new IDs, zero excluded items)
    const upsertCalls = api.calls.filter((c) => c.path === '/v2/catalog/batch-upsert');
    expect(upsertCalls).toHaveLength(1);
    const sentObjects = upsertCalls[0].body.batches[0].objects;
    expect(sentObjects).toHaveLength(8);
    for (const o of sentObjects) {
      expect(o.type).toBe('ITEM_VARIATION');
      expect(o.id.startsWith('#')).toBe(false);
      expect(typeof o.version).toBe('number');
    }

    // Verify all 8 approved products have new prices, SAME object IDs, SAME names, bumped version
    for (const spec of APPROVED_SANDBOX_PRICE_UPDATES) {
      const before = beforeSnapshot.find((b) => b.pid === spec.aomId)!;
      const afterItem = item(api.state.objects, spec.aomId);
      const afterVar = afterItem.item_data!.variations![0];
      expect(afterItem.id).toBe(before.itemId);
      expect(afterItem.item_data!.name).toBe(before.name);
      expect(afterVar.id).toBe(before.varId);
      expect(afterVar.item_variation_data!.price_money!.amount).toBe(spec.targetPriceCents);
      expect(afterVar.version).toBe(before.version + 1);
    }

    // Verify all 3 excluded products were NEVER modified (exact same ID, version, name, and price)
    for (const excl of EXCLUDED_SANDBOX_PRODUCTS) {
      const before = beforeSnapshot.find((b) => b.pid === excl.aomId)!;
      const afterItem = item(api.state.objects, excl.aomId);
      const afterVar = afterItem.item_data!.variations![0];
      expect(afterItem.id).toBe(before.itemId);
      expect(afterItem.item_data!.name).toBe(before.name);
      expect(afterVar.id).toBe(before.varId);
      expect(afterVar.version).toBe(before.version);
      expect(afterVar.item_variation_data!.price_money!.amount).toBe(excl.expectedPriceCents);
    }

    // Cache was cleared on apply → GET /api/menu and POST /api/cart/quote immediately return new Square prices
    const menuAfter = await call('/api/menu');
    expect(menuAfter.res.status).toBe(200);
    expect(menuAfter.body.products.find((p: any) => p.id === 'strawberry-cloud').price).toBe(700);
    expect(menuAfter.body.products.find((p: any) => p.id === 'everyday').price).toBe(650);
    expect(menuAfter.body.products.find((p: any) => p.id === 'blueberry-dream').price).toBe(775);
    expect(menuAfter.body.products.find((p: any) => p.id === 'matcha-cheesecake').price).toBe(650);

    const quote = await call('/api/cart/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lines: [
          { pid: 'strawberry-cloud', qty: 1 },
          { pid: 'pink-croissant', qty: 1 },
          { pid: 'blueberry-dream', qty: 1 },
        ],
      }),
    });
    expect(quote.res.status).toBe(200);
    expect(quote.body.subtotal).toBe(700 + 600 + 775);

    // Re-running preview now reports 0 pending updates (idempotent)
    const secondPreview = await call('/api/dev/catalog/prices/preview', {
      headers: { Authorization: `Bearer ${TEST_DIAG}` },
    });
    expect(secondPreview.res.status).toBe(200);
    expect(secondPreview.body.pendingUpdatesCount).toBe(0);
    expect(secondPreview.body.alreadyMatchedCount).toBe(8);
  });

  it('2. aborts on missing/duplicate mappings and hard-disables price sync routes (404) in production', async () => {
    const objs = await preSyncCatalog();
    // Duplicate aom_id conflict
    objs.push(JSON.parse(JSON.stringify({ ...item(objs, 'everyday'), id: 'SQ_DUPLICATE_ITEM' })));
    const api = fakeSquareApi({ objects: objs });
    const { call } = setup({ fetch: api.fetch });

    const conflictRes = await call('/api/dev/catalog/prices/preview', {
      headers: { Authorization: `Bearer ${TEST_DIAG}` },
    });
    expect(conflictRes.res.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('catalog_mapping_conflict');

    // Hard-disabled in production (404)
    const prodEnv = devEnv({ APP_ENV: 'production' });
    const prodPreview = await call(
      '/api/dev/catalog/prices/preview',
      { headers: { Authorization: `Bearer ${TEST_DIAG}` } },
      prodEnv,
    );
    expect(prodPreview.res.status).toBe(404);
  });

  it('3. frontend runtime menu store overlays live Square prices over local fallbacks in products, drink options, and basket summary', async () => {
    const objs = await importedCatalog();
    // Simulate a future Square price edit ($7.00 -> $7.35 on Strawberry Cloud)
    item(objs, 'strawberry-cloud').item_data!.variations![0].item_variation_data!.price_money!.amount = 735;
    const api = fakeSquareApi({ objects: objs });
    const { worker } = setup({ fetch: api.fetch });
    const env = devEnv();
    const workerFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      worker.fetch(new Request(new URL(String(input), 'https://aom.example').toString(), init), env)) as typeof fetch;

    const strawberry = findProduct('strawberry-cloud')!;
    expect(liveProductPrice(strawberry)).toBe(700); // local synced default before API load

    await loadLiveMenu(true, workerFetch);
    expect(menuStore.get().status).toBe('live');
    expect(liveProductPrice(strawberry)).toBe(735); // live Square price wins!

    // Basket summary and drink builder unitPrice both reflect the authoritative Square price
    addItem('strawberry-cloud', { ...defaultConfig(strawberry as any), milk: 'oat' }, 2);
    expect(liveUnitPrice(strawberry, { ...defaultConfig(strawberry as any), milk: 'oat' }, MILKS, EXTRAS)).toBe(735 + 75);
    const summary = summarise(cartStore.get().lines);
    expect(summary.totals.subtotal).toBe((735 + 75) * 2);

    // Offline graceful fallback marks status = 'unavailable' without throwing
    resetLiveMenu();
    await loadLiveMenu(true, (async () => {
      throw new TypeError('offline');
    }) as typeof fetch);
    expect(menuStore.get().status).toBe('unavailable');
    expect(liveProductPrice(strawberry)).toBe(700);
  });
});

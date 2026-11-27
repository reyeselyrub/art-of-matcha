import { DRINKS, PRODUCTS } from '../../src/data/catalog';
import { applyImport, PlanChangedError } from '../../worker/catalog/importer';
import { buildPlan } from '../../worker/catalog/plan';
import { buildProposal, keys, parseModifierKey } from '../../worker/catalog/proposal';
import { indexCatalog } from '../../worker/catalog/squareCatalog';
import type { SquareCatalogObject } from '../../worker/catalog/types';
import { SquareClient } from '../../worker/square/client';
import { TEST_LOCATION, TEST_TOKEN } from './helpers';
import { fakeSquareApi, importedCatalog, indexOf, item, modifierList, simulateImport } from './catalogHelpers';

const plan = (objects: SquareCatalogObject[]) => buildPlan(indexCatalog(objects), { locationId: TEST_LOCATION, currency: 'USD' });
const allIds = (objs: unknown) => (JSON.stringify(objs).match(/"id":"[^"]+"/g) ?? []).map((s) => s.slice(6, -1));

describe('catalog proposal (website menu → Square shape)', () => {
  it('covers every website product with a stable key and one Regular variation', () => {
    const p = buildProposal();
    expect(p.items.map((i) => i.pid)).toEqual(PRODUCTS.map((x) => x.id));
    expect(p.categories).toHaveLength(3);
    for (const i of p.items) {
      expect(i.key).toBe(`product:${i.pid}`);
      expect(i.variations).toEqual([{ key: `variation:${i.pid}:regular`, id: 'regular', name: 'Regular', price: PRODUCTS.find((x) => x.id === i.pid)!.price }]);
    }
  });

  it('uses one milk list per base milk so the recipe milk is always free', () => {
    const p = buildProposal();
    const milkLists = p.modifierLists.filter((l) => l.kind === 'milk');
    expect(milkLists.map((l) => l.key).sort()).toEqual(['modlist:milk:coconut-base', 'modlist:milk:oat-base', 'modlist:milk:whole-base']);
    for (const l of milkLists) {
      const base = l.key.split(':')[2].replace('-base', '');
      expect(l.modifiers.find((m) => m.optionId === base)).toMatchObject({ price: 0, onByDefault: true });
      expect(l.min).toBe(1);
      expect(l.max).toBe(1);
    }
    for (const d of DRINKS) expect(p.items.find((i) => i.pid === d.id)!.modifierListKeys).toEqual([keys.milkList(d.baseMilk), 'modlist:sweetness', 'modlist:extras']);
    for (const i of p.items.filter((x) => !DRINKS.some((d) => d.id === x.pid))) expect(i.modifierListKeys).toEqual([]);
  });

  it('has unique keys that round-trip to website option ids', () => {
    const p = buildProposal();
    const all = [...p.categories.map((c) => c.key), ...p.items.flatMap((i) => [i.key, ...i.variations.map((v) => v.key)]), ...p.modifierLists.flatMap((l) => [l.key, ...l.modifiers.map((m) => m.key)])];
    expect(new Set(all).size).toBe(all.length);
    for (const l of p.modifierLists) for (const m of l.modifiers) expect(parseModifierKey(m.key)).toEqual({ kind: l.kind, optionId: m.optionId });
  });
});

describe('import preview (plan)', () => {
  it('proposes creating everything in an empty catalog, using only new (#) ids', async () => {
    const p = await plan([]);
    expect(p.summary).toEqual({ create: 1 + 3 + 5 + 22 + 11 + 11, mapped: 0, review: 0, blocked: 0 });
    expect(p.objects[0].type).toBe('CUSTOM_ATTRIBUTE_DEFINITION');
    expect(allIds(p.objects).every((id) => id.startsWith('#'))).toBe(true);
    expect(p.hash).toMatch(/^[a-f0-9]{64}$/);
    expect((await plan([])).hash).toBe(p.hash); // deterministic
    const def = p.objects[0] as any;
    expect(def.custom_attribute_definition_data).toMatchObject({ key: 'aom_id', type: 'STRING', seller_visibility: 'SELLER_VISIBILITY_HIDDEN' });
  });

  it('maps everything and creates nothing after an import', async () => {
    const p = await plan(await importedCatalog());
    expect(p.summary).toEqual({ create: 0, mapped: 53, review: 0, blocked: 0 });
    expect(p.objects).toHaveLength(0);
    expect(p.priceDifferences).toHaveLength(0);
  });

  it('reports Square price changes but never sends updates (Square is authoritative)', async () => {
    const objs = await importedCatalog();
    item(objs, 'everyday').item_data!.variations![0].item_variation_data!.price_money!.amount = 600;
    const oat = modifierList(objs, 'modlist:milk:whole-base').modifier_list_data!.modifiers!.find((m) => m.modifier_data?.name === 'Oat Milk')!;
    oat.modifier_data!.price_money!.amount = 100;
    item(objs, 'everyday').item_data!.name = 'Everyday Matcha (renamed)';
    const p = await plan(objs);
    expect(p.objects).toHaveLength(0);
    expect(p.priceDifferences.map((e) => [e.key, e.proposedPrice, e.squarePrice])).toEqual([
      ['milk:whole-base:oat', 75, 100],
      ['variation:everyday:regular', 650, 600],
    ]);
  });

  it('never duplicates an unlinked Square item with the same name', async () => {
    const existing = [{ type: 'ITEM', id: 'OWNER1', item_data: { name: 'strawberry cloud matcha', variations: [] } }] as SquareCatalogObject[];
    const p = await plan(existing);
    const e = p.entries.find((x) => x.key === 'product:strawberry-cloud')!;
    expect(e.action).toBe('review');
    expect(e.note).toContain('OWNER1');
    expect(p.entries.find((x) => x.key === 'variation:strawberry-cloud:regular')!.action).toBe('blocked');
    expect(JSON.stringify(p.objects).includes('product:strawberry-cloud')).toBe(false);
    expect(p.summary.create).toBe(53 - 2);
  });

  it('blocks drinks whose modifier list needs review, but still creates pastries', async () => {
    const existing = [{ type: 'MODIFIER_LIST', id: 'OWNERLIST', modifier_list_data: { name: 'Add-ons', modifiers: [] } }] as SquareCatalogObject[];
    const p = await plan(existing);
    expect(p.entries.find((x) => x.key === 'modlist:extras')!.action).toBe('review');
    for (const d of DRINKS) expect(p.entries.find((x) => x.key === `product:${d.id}`)!.action).toBe('blocked');
    expect(p.entries.find((x) => x.key === 'product:melt-cookie')!.action).toBe('create');
    expect(p.entries.filter((x) => x.key.startsWith('extra:')).every((x) => x.action === 'blocked')).toBe(true);
  });

  it('adds a missing modifier to an existing list as a new object (no list update)', async () => {
    const objs = await importedCatalog();
    const list = modifierList(objs, 'modlist:extras');
    list.modifier_list_data!.modifiers = list.modifier_list_data!.modifiers!.filter((m) => m.custom_attribute_values?.aom_id?.string_value !== 'extra:shot');
    const p = await plan(objs);
    expect(p.objects).toHaveLength(1);
    expect(p.objects[0]).toMatchObject({ type: 'MODIFIER', modifier_data: { name: 'Extra Matcha Shot', modifier_list_id: list.id, price_money: { amount: 150, currency: 'USD' } } });
    expect(String(p.objects[0].id).startsWith('#')).toBe(true);
  });

  it('flags a website id found on two Square objects', async () => {
    const objs = await importedCatalog();
    const copy = JSON.parse(JSON.stringify(item(objs, 'everyday')));
    copy.id = 'DUPLICATE_ITEM';
    objs.push(copy);
    const idx = indexOf(objs);
    expect(idx.conflicts.has('product:everyday')).toBe(true);
    const p = await plan(objs);
    expect(p.entries.find((x) => x.key === 'product:everyday')!.action).toBe('review');
    expect(p.objects).toHaveLength(0);
  });
});

describe('import (apply)', () => {
  const client = (fetchFn: typeof fetch) => new SquareClient({ environment: 'sandbox', accessToken: TEST_TOKEN, fetch: fetchFn });

  it('applies exactly the previewed objects in one all-or-nothing batch, idempotently', async () => {
    const api = fakeSquareApi({ objects: [] });
    const preview = await plan([]);
    const result = await applyImport(client(api.fetch), TEST_LOCATION, 'USD', preview.hash);
    const upserts = api.calls.filter((c) => c.path === '/v2/catalog/batch-upsert');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].body.idempotency_key).toBe(`aom-catalog-import-${preview.hash.slice(0, 40)}`);
    expect(upserts[0].body.batches).toHaveLength(1);
    expect(JSON.stringify(upserts[0].body.batches[0].objects)).toBe(JSON.stringify(preview.objects));
    expect(result.created).toBeGreaterThan(50);
    // second run: everything mapped, nothing sent
    const again = await plan(api.state.objects);
    expect(again.objects).toHaveLength(0);
    await applyImport(client(api.fetch), TEST_LOCATION, 'USD', again.hash);
    expect(api.calls.filter((c) => c.path === '/v2/catalog/batch-upsert')).toHaveLength(1);
  });

  it('refuses when the catalog changed since the preview', async () => {
    const api = fakeSquareApi({ objects: [] });
    const preview = await plan([]);
    api.state.objects = simulateImport([{ type: 'CATEGORY', id: '#X', category_data: { name: 'The Cloud Collection' } }]);
    let err: unknown;
    try {
      await applyImport(client(api.fetch), TEST_LOCATION, 'USD', preview.hash);
    } catch (e) {
      err = e;
    }
    expect(err instanceof PlanChangedError).toBe(true);
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('reads every page of the catalog', async () => {
    const api = fakeSquareApi({ objects: await importedCatalog(), pageSize: 4 });
    const p = await buildPlan(indexCatalog(await client(api.fetch).listCatalog(['ITEM', 'MODIFIER_LIST', 'CATEGORY', 'CUSTOM_ATTRIBUTE_DEFINITION'])), { locationId: TEST_LOCATION, currency: 'USD' });
    expect(p.summary.mapped).toBe(53);
    expect(api.calls.filter((c) => c.path.startsWith('/v2/catalog/list')).length).toBeGreaterThan(3);
  });
});

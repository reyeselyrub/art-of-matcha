import { DRINKS, EXTRAS, MILKS, PRODUCTS, SWEETNESS, findProduct } from '../../src/data/catalog';
import { unitPrice } from '../../src/domain/drinkConfig';
import { buildMenu } from '../../worker/catalog/menu';
import { quoteCart } from '../../worker/catalog/pricing';
import type { PublicMenu, SquareCatalogObject } from '../../worker/catalog/types';
import { TEST_LOCATION } from './helpers';
import { importedCatalog, indexOf, item, modifier, modifierList } from './catalogHelpers';

const ctx = { locationId: TEST_LOCATION, currency: 'USD', environment: 'sandbox' as const, now: new Date('2026-11-21T12:00:00Z') };
const menuOf = (objs: SquareCatalogObject[]) => buildMenu(indexOf(objs), ctx);
const product = (m: PublicMenu, id: string) => m.products.find((p) => p.id === id)!;
const line = (pid: string, config: Record<string, unknown> | null = null, qty = 1) => ({ pid, qty, config: config as any });

describe('menu from Square', () => {
  it('lists every website product with Square prices and modifier groups', async () => {
    const m = menuOf(await importedCatalog());
    expect(m.products.map((p) => p.id)).toEqual(PRODUCTS.map((p) => p.id));
    for (const p of PRODUCTS) expect(product(m, p.id)).toMatchObject({ available: true, price: p.price });
    const sc = product(m, 'vanilla-cloud');
    expect(sc.groups.map((g) => [g.kind, g.min, g.max])).toEqual([
      ['milk', 1, 1],
      ['sweetness', 1, 1],
      ['extras', 0, 0],
    ]);
    expect(sc.groups[0].options.find((o) => o.onByDefault)!.id).toBe('oat');
    expect(sc.groups[0].options.map((o) => [o.id, o.price])).toEqual([['whole', 0], ['oat', 0], ['almond', 75], ['coconut', 75]]);
    expect(product(m, 'melt-cookie').groups).toEqual([]);
  });

  it('matches the website price for every drink, milk, sweetness and add-on combination', async () => {
    const m = menuOf(await importedCatalog());
    let checked = 0;
    for (const d of DRINKS)
      for (const milk of MILKS)
        for (const sweet of SWEETNESS)
          for (let mask = 0; mask < 1 << EXTRAS.length; mask++) {
            const extras: Record<string, boolean> = {};
            EXTRAS.forEach((e, i) => mask & (1 << i) && (extras[e.id] = true));
            const config = { pid: d.id, milk: milk.id, sweet, extras };
            const q = quoteCart(m, [line(d.id, config, 2)]);
            expect(q.ok).toBe(true);
            expect(q.lines[0].unitPrice).toBe(unitPrice(d, config as never));
            expect(q.lines[0].lineTotal).toBe(2 * unitPrice(d, config as never));
            checked++;
          }
    expect(checked).toBe(DRINKS.length * 4 * 4 * 64);
    const pastry = quoteCart(m, [line('pink-croissant', null, 3)]);
    expect(pastry.subtotal).toBe(3 * findProduct('pink-croissant')!.price);
  });

  it('uses Square prices, including location overrides, once the owner changes them', async () => {
    const objs = await importedCatalog();
    const v = item(objs, 'everyday').item_data!.variations![0].item_variation_data!;
    v.price_money!.amount = 600;
    v.location_overrides = [{ location_id: 'OTHER_LOC', price_money: { amount: 999, currency: 'USD' } }];
    const cookie = item(objs, 'melt-cookie').item_data!.variations![0].item_variation_data!;
    cookie.location_overrides = [{ location_id: TEST_LOCATION, price_money: { amount: 400, currency: 'USD' } }];
    modifier(objs, 'modlist:extras', 'extra:shot').modifier_data!.location_overrides = [{ location_id: TEST_LOCATION, price_money: { amount: 200, currency: 'USD' } }];
    const m = menuOf(objs);
    expect(product(m, 'everyday').price).toBe(600);
    expect(product(m, 'melt-cookie').price).toBe(400);
    const q = quoteCart(m, [line('everyday', { milk: 'oat', sweet: 'Light', extras: { shot: true } }), line('melt-cookie')]);
    expect(q.lines.map((l) => l.unitPrice)).toEqual([600 + 75 + 200, 400]);
    expect(q.subtotal).toBe(1275);
  });

  it('marks sold-out products unavailable and refuses to price them', async () => {
    const objs = await importedCatalog();
    item(objs, 'strawberry-mochi').item_data!.variations![0].item_variation_data!.location_overrides = [{ location_id: TEST_LOCATION, sold_out: true }];
    const m = menuOf(objs);
    expect(product(m, 'strawberry-mochi')).toMatchObject({ available: false, reason: 'sold_out', price: null });
    const q = quoteCart(m, [line('strawberry-mochi'), line('melt-cookie')]);
    expect(q.ok).toBe(false);
    expect(q.issues).toEqual([{ line: 0, pid: 'strawberry-mochi', code: 'unavailable', message: 'Strawberry Mochi is not available right now (sold out).' }]);
    expect(q.subtotal).toBe(0);
  });

  it('ignores a sold-out flag whose sold_out_valid_until has passed', async () => {
    const objs = await importedCatalog();
    item(objs, 'strawberry-mochi').item_data!.variations![0].item_variation_data!.location_overrides = [
      { location_id: TEST_LOCATION, sold_out: true, sold_out_valid_until: '2026-11-21T11:00:00Z' },
    ];
    expect(product(menuOf(objs), 'strawberry-mochi').available).toBe(true);
  });

  it('handles sold-out and hidden modifiers per option', async () => {
    const objs = await importedCatalog();
    modifier(objs, 'modlist:milk:whole-base', 'milk:whole-base:oat').modifier_data!.location_overrides = [{ location_id: TEST_LOCATION, sold_out: true }];
    modifier(objs, 'modlist:extras', 'extra:bfoam').modifier_data!.hidden_online = true;
    const m = menuOf(objs);
    const milk = product(m, 'everyday').groups[0];
    expect(milk.options.find((o) => o.id === 'oat')).toMatchObject({ available: false, reason: 'sold_out' });
    expect(product(m, 'vanilla-cloud').groups[0].options.find((o) => o.id === 'oat')!.available).toBe(true); // different list
    expect(product(m, 'everyday').available).toBe(true);
    const q = quoteCart(m, [line('everyday', { milk: 'oat' }), line('everyday', { milk: 'almond', extras: { bfoam: true } })]);
    expect(q.issues.map((i) => [i.line, i.code])).toEqual([[0, 'option_unavailable'], [1, 'option_unavailable']]);
    expect(quoteCart(m, [line('everyday', { milk: 'almond' })]).ok).toBe(true);
  });

  it('treats archived, absent-at-location, unpriced and unimported items as unavailable', async () => {
    const objs = await importedCatalog();
    item(objs, 'honey-glow').item_data!.is_archived = true;
    item(objs, 'coconut-kiss').absent_at_location_ids = [TEST_LOCATION];
    const dl = item(objs, 'dirty-little').item_data!.variations![0].item_variation_data!;
    dl.pricing_type = 'VARIABLE_PRICING';
    delete dl.price_money;
    const without = objs.filter((o) => o !== item(objs, 'matcha-cheesecake'));
    const m = menuOf(without);
    expect(product(m, 'honey-glow').reason).toBe('archived');
    expect(product(m, 'coconut-kiss').reason).toBe('not_at_location');
    expect(product(m, 'dirty-little').reason).toBe('no_price');
    expect(product(m, 'matcha-cheesecake')).toMatchObject({ available: false, reason: 'not_in_square' });
    expect(product(m, 'everyday').available).toBe(true);
  });

  it('marks a product with duplicated mapping as unavailable rather than guessing', async () => {
    const objs = await importedCatalog();
    const copy = JSON.parse(JSON.stringify(item(objs, 'everyday')));
    copy.id = 'DUP';
    objs.push(copy);
    expect(product(menuOf(objs), 'everyday')).toMatchObject({ available: false, reason: 'mapping_conflict' });
  });

  it('only allows the recipe milk when the owner disables the milk list for an item', async () => {
    const objs = await importedCatalog();
    item(objs, 'everyday').item_data!.modifier_list_info![0].enabled = false;
    const m = menuOf(objs);
    expect(product(m, 'everyday').groups.map((g) => g.kind)).toEqual(['sweetness', 'extras']);
    expect(quoteCart(m, [line('everyday', { milk: 'whole' })]).ok).toBe(true);
    expect(quoteCart(m, [line('everyday', { milk: 'oat' })]).issues[0].code).toBe('invalid_option');
  });

  it('keeps a fixed group and option order whatever order Square returns', async () => {
    const objs = await importedCatalog();
    item(objs, 'everyday').item_data!.modifier_list_info!.reverse();
    modifierList(objs, 'modlist:milk:whole-base').modifier_list_data!.modifiers!.reverse();
    const p = product(menuOf(objs), 'everyday');
    expect(p.groups.map((g) => g.kind)).toEqual(['milk', 'sweetness', 'extras']);
    expect(p.groups[0].options.map((o) => o.id)).toEqual(['whole', 'oat', 'almond', 'coconut']);
  });

  it('ignores modifier lists the website does not know about', async () => {
    const objs = await importedCatalog();
    objs.push({ type: 'MODIFIER_LIST', id: 'OWNER_TEMP', modifier_list_data: { name: 'Temperature', modifiers: [] } } as SquareCatalogObject);
    item(objs, 'everyday').item_data!.modifier_list_info!.push({ modifier_list_id: 'OWNER_TEMP' });
    expect(product(menuOf(objs), 'everyday').groups).toHaveLength(3);
    expect(modifierList(objs, 'modlist:sweetness')).toBeTruthy();
  });
});

describe('server-side basket validation', () => {
  it('rejects unknown products, bad quantities and invalid options', async () => {
    const m = menuOf(await importedCatalog());
    const q = quoteCart(m, [
      line('not-a-drink'),
      line('everyday', null, 0),
      line('everyday', null, 21),
      line('everyday', null, 1.5),
      line('everyday', { milk: 'soy' }),
      line('everyday', { sweet: 'Very' }),
      line('everyday', { extras: { gold: true } }),
    ]);
    expect(q.issues.map((i) => i.code)).toEqual(['unknown_product', 'invalid_quantity', 'invalid_quantity', 'invalid_quantity', 'invalid_option', 'invalid_option', 'invalid_option']);
    expect(q.ok).toBe(false);
    expect(q.lines).toEqual([]);
  });

  it('defaults missing drink options to the recipe and refuses empty or oversized baskets', async () => {
    const m = menuOf(await importedCatalog());
    expect(quoteCart(m, [line('vanilla-cloud')]).lines[0].unitPrice).toBe(725);
    expect(quoteCart(m, []).ok).toBe(false);
    expect(quoteCart(m, Array.from({ length: 51 }, () => line('everyday'))).issues[0].line).toBe(-1);
  });

  it('never trusts a price sent by the browser', async () => {
    const m = menuOf(await importedCatalog());
    const q = quoteCart(m, [{ ...line('everyday'), unitPrice: 1, price: 1 } as any]);
    expect(q.lines[0].unitPrice).toBe(575);
  });
});

import { findProduct, type DrinkProduct } from '../src/data/catalog';
import { defaultConfig, lineKey, optionsLabel, sanitizeConfig, unitPrice } from '../src/domain/drinkConfig';
import { formatPrice, totalsOf } from '../src/domain/money';

const drink = (id: string) => findProduct(id) as DrinkProduct;

describe('money', () => {
  it('formats cents as dollars', () => {
    expect(formatPrice(750)).toBe('$7.50');
    expect(formatPrice(0)).toBe('$0.00');
    expect(formatPrice(1234)).toBe('$12.34');
  });

  it('computes 8% tax rounded to the cent, without float drift', () => {
    expect(totalsOf(750)).toEqual({ subtotal: 750, tax: 60, total: 810 });
    expect(totalsOf(1055)).toEqual({ subtotal: 1055, tax: 84, total: 1139 }); // 84.4 -> 84
    expect(totalsOf(1063)).toEqual({ subtotal: 1063, tax: 85, total: 1148 }); // 85.04 -> 85
  });
});

describe('drink pricing', () => {
  it('uses the base price for the recipe defaults', () => {
    const p = drink('strawberry-cloud');
    expect(unitPrice(p, defaultConfig(p))).toBe(750);
  });

  it('charges plant milk only when it differs from the recipe milk', () => {
    const strawberry = drink('strawberry-cloud');
    expect(unitPrice(strawberry, { ...defaultConfig(strawberry), milk: 'oat' })).toBe(825);
    const vanilla = drink('vanilla-cloud'); // recipe uses oat milk
    expect(unitPrice(vanilla, defaultConfig(vanilla))).toBe(725);
    expect(unitPrice(vanilla, { ...defaultConfig(vanilla), milk: 'whole' })).toBe(725);
    expect(unitPrice(vanilla, { ...defaultConfig(vanilla), milk: 'almond' })).toBe(800);
  });

  it('adds extras, including extra portions of included toppings', () => {
    const p = drink('strawberry-cloud');
    const c = { ...defaultConfig(p), milk: 'oat' as const, extras: { shot: true, sfoam: true } };
    expect(unitPrice(p, c)).toBe(750 + 75 + 150 + 125);
  });

  it('pastries ignore configuration', () => {
    const cookie = findProduct('melt-cookie')!;
    expect(unitPrice(cookie, null)).toBe(375);
  });
});

describe('options label', () => {
  it('matches the prototype wording', () => {
    const p = drink('strawberry-cloud');
    expect(optionsLabel(p, defaultConfig(p))).toBe('Whole Milk');
    expect(optionsLabel(p, { ...defaultConfig(p), milk: 'oat', sweet: 'Light', extras: { sfoam: true, shot: true } })).toBe(
      'Oat Milk · Light sweetness · Extra portion of Strawberry Cold Foam · + Extra Matcha Shot',
    );
    expect(optionsLabel(p, { ...defaultConfig(p), sweet: 'Unsweetened' })).toBe('Whole Milk · Unsweetened');
  });
});

describe('line key', () => {
  it('keeps the prototype format so saved baskets migrate', () => {
    const p = drink('strawberry-cloud');
    expect(lineKey(p.id, defaultConfig(p))).toBe('strawberry-cloud|{"m":"whole","s":"Regular","e":[]}');
    expect(lineKey(p.id, { ...defaultConfig(p), extras: { shot: true, sfoam: true } })).toBe(
      'strawberry-cloud|{"m":"whole","s":"Regular","e":["sfoam","shot"]}',
    );
    expect(lineKey('melt-cookie', null)).toBe('melt-cookie|');
  });

  it('treats the same options as the same line regardless of extra order', () => {
    const p = drink('everyday');
    const a = lineKey(p.id, { ...defaultConfig(p), extras: { puree: true, shot: true } });
    const b = lineKey(p.id, { ...defaultConfig(p), extras: { shot: true, puree: true, vfoam: false } });
    expect(a).toBe(b);
  });
});

describe('sanitizeConfig', () => {
  it('rejects unknown values and products', () => {
    expect(sanitizeConfig('nope', {})).toBeNull();
    expect(sanitizeConfig('melt-cookie', {})).toBeNull();
    const c = sanitizeConfig('everyday', { milk: 'unicorn', sweet: 'Very', extras: { shot: true, gold: true, puree: 'yes' } });
    expect(c).toEqual({ pid: 'everyday', milk: 'whole', sweet: 'Regular', extras: { shot: true } });
  });
});

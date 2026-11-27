import { DRINKS, findProduct, type DrinkProduct } from '../src/data/catalog';
import { defaultConfig, optionsLabel, unitPrice } from '../src/domain/drinkConfig';
import { cupLayers } from '../src/features/customize/cupLayers';

const drink = (id: string) => findProduct(id) as DrinkProduct;
const layers = (id: string, extras: Record<string, boolean> = {}, milk?: 'whole' | 'oat' | 'almond' | 'coconut') => {
  const p = drink(id);
  return cupLayers(p, { ...defaultConfig(p), ...(milk ? { milk } : {}), extras });
};
const signature = (id: string) => {
  const l = layers(id);
  return JSON.stringify([l.milk, l.matcha.color, l.foams.map((f) => f.id), l.bottoms.map((b) => b.id)]);
};

describe('builder cup illustration', () => {
  it('draws every base drink differently', () => {
    const all = DRINKS.map((d) => signature(d.id));
    expect(new Set(all).size).toBe(DRINKS.length);
  });

  it('shows each recipe’s signature layers', () => {
    expect(layers('honey-glow').bottoms.map((b) => b.id)).toEqual(['honey']);
    expect(layers('dirty-little').bottoms.map((b) => b.id)).toEqual(['espresso']);
    expect(layers('blueberry-dream').bottoms.map((b) => b.id)).toEqual(['bpuree']);
    expect(layers('blueberry-dream').foams.map((f) => f.id)).toEqual(['bfoam']);
    expect(layers('strawberry-cloud').bottoms.map((b) => b.id)).toEqual(['puree']);
    expect(layers('strawberry-cloud').foams.map((f) => f.id)).toEqual(['sfoam']);
    expect(layers('vanilla-cloud').foams[0].specks).toBeTruthy();
    expect(layers('everyday').foams).toHaveLength(0);
    expect(layers('everyday').bottoms).toHaveLength(0);
  });

  it('puts foams on top and purées at the bottom when added as extras', () => {
    const l = layers('everyday', { bfoam: true, sfoam: true, puree: true, bpuree: true });
    expect(l.foams.map((f) => f.id)).toEqual(['sfoam', 'bfoam']);
    expect(l.bottoms.map((b) => b.id)).toEqual(['puree', 'bpuree']);
  });

  it('keeps the drink’s own foam as the crown', () => {
    expect(layers('blueberry-dream', { sfoam: true }).foams.map((f) => f.id)).toEqual(['bfoam', 'sfoam']);
  });

  it('makes an extra portion of an included layer bigger', () => {
    expect(layers('strawberry-cloud', { sfoam: true }).foams[0].height).toBeGreaterThan(layers('strawberry-cloud').foams[0].height);
    expect(layers('blueberry-dream', { bpuree: true }).bottoms[0].height).toBeGreaterThan(layers('blueberry-dream').bottoms[0].height);
  });

  it('caps the total foam so the drink stays visible', () => {
    const l = layers('strawberry-cloud', { sfoam: true, vfoam: true, bfoam: true });
    expect(l.foams.reduce((a, f) => a + f.height, 0) <= 0.3401).toBe(true);
  });

  it('deepens and extends the matcha with an extra shot', () => {
    const plain = layers('everyday');
    const shot = layers('everyday', { shot: true });
    expect(shot.matcha.color === plain.matcha.color).toBe(false);
    expect(shot.matcha.bottom < plain.matcha.bottom).toBe(true);
  });

  it('gives each milk its own shade', () => {
    const shades = (['whole', 'oat', 'almond', 'coconut'] as const).map((m) => layers('everyday', {}, m).milk);
    expect(new Set(shades).size).toBe(4);
  });
});

describe('blueberry extras', () => {
  it('Blueberry Dream includes blueberry foam and purée at no extra cost', () => {
    const p = drink('blueberry-dream');
    expect(unitPrice(p, defaultConfig(p))).toBe(775);
    expect(unitPrice(p, { ...defaultConfig(p), extras: { bpuree: true } })).toBe(850);
    expect(optionsLabel(p, { ...defaultConfig(p), extras: { bfoam: true } })).toBe('Whole Milk · Extra portion of Blueberry Foam');
  });
  it('can be added to other drinks', () => {
    const p = drink('everyday');
    expect(unitPrice(p, { ...defaultConfig(p), extras: { bfoam: true, bpuree: true } })).toBe(650 + 125 + 75);
    expect(optionsLabel(p, { ...defaultConfig(p), extras: { bfoam: true, bpuree: true } })).toBe('Whole Milk · + Blueberry Foam · + Blueberry Purée');
  });
});

import { SWEETNESS } from '../src/data/catalog';
import { SPARKLE_COUNT, SPARKLES, sparklesFor } from '../src/features/customize/sweetSparkles';

describe('sweetness sparkles', () => {
  it('Unsweetened is clean; each level adds more sparkle', () => {
    expect(sparklesFor('Unsweetened')).toHaveLength(0);
    const counts = SWEETNESS.map((s) => sparklesFor(s).length);
    expect(counts.every((c, i) => i === 0 || c > counts[i - 1])).toBe(true);
  });
  it('more sweetness only adds sparkles (the existing ones stay put)', () => {
    const light = sparklesFor('Light');
    const extra = sparklesFor('Extra Sweet');
    expect(extra.slice(0, light.length)).toEqual([...light]);
  });
  it('has enough hand-placed sparkles for the sweetest level', () => {
    expect(SPARKLES.length >= Math.max(...Object.values(SPARKLE_COUNT))).toBe(true);
  });
});

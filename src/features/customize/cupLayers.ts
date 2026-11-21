import { MILKS, type DrinkProduct, type ExtraId } from '../../data/catalog';
import type { DrinkConfig } from '../../domain/drinkConfig';

/**
 * What the builder's illustrated cup shows for a drink + options.
 * Pure data (no drawing), so the rules are easy to read and test:
 * - foams sit at the top of the drink, purées and recipe accents near the bottom
 * - an extra portion of something already in the recipe makes that layer a little bigger
 * - an extra matcha shot deepens the green and extends it slightly
 * Heights are fractions of the liquid's height (0 = bottom of the cup, 1 = brim).
 */

export interface FoamLayer {
  id: 'sfoam' | 'vfoam' | 'bfoam';
  color: string;
  /** vertical size of this foam band */
  height: number;
  specks?: string;
}

export interface BottomLayer {
  id: 'puree' | 'bpuree' | 'honey' | 'espresso';
  kind: 'puree' | 'ribbon' | 'wash';
  color: string;
  height: number;
}

export interface CupLayers {
  milk: string;
  matcha: { color: string; light: string; top: number; bottom: number };
  foams: FoamLayer[];
  bottoms: BottomLayer[];
}

const FOAMS: Record<FoamLayer['id'], { color: string; specks?: string }> = {
  sfoam: { color: '#F2C4CA' },
  bfoam: { color: '#D6CDEB' },
  vfoam: { color: '#F7EDD6', specks: '#9C7B56' },
};
const PUREES: Record<'puree' | 'bpuree', string> = { puree: '#E7A1AB', bpuree: '#A597CF' };

/** Drinks whose recipe adds a visible accent near the bottom of the cup. */
const RECIPE_ACCENTS: Record<string, BottomLayer> = {
  'honey-glow': { id: 'honey', kind: 'ribbon', color: '#E8BD62', height: 0.07 },
  'dirty-little': { id: 'espresso', kind: 'wash', color: '#B98F70', height: 0.2 },
};

/** Matcha shade per drink (Coconut Kiss is a touch lighter and softer). */
const MATCHA: Record<string, string> = { 'coconut-kiss': '#93AD68' };

export function cupLayers(product: DrinkProduct, config: DrinkConfig): CupLayers {
  const has = (id: ExtraId) => !!config.extras[id] || product.includes.includes(id);
  /** 0 = absent, 1 = one portion, 2 = recipe portion + an extra one */
  const portions = (id: ExtraId) => (product.includes.includes(id) ? 1 : 0) + (config.extras[id] ? 1 : 0);

  // foams, top to bottom; the drink's own foam always sits on top
  const order: FoamLayer['id'][] = ['sfoam', 'bfoam', 'vfoam'];
  order.sort((a, b) => Number(product.includes.includes(b)) - Number(product.includes.includes(a)));
  const foamIds = order.filter(has);
  const foams: FoamLayer[] = foamIds.map((id, i) => ({
    id,
    color: FOAMS[id].color,
    specks: FOAMS[id].specks,
    // first foam is the crown; any others are slimmer layers beneath it
    height: (i === 0 ? 0.16 : 0.075) + (portions(id) > 1 ? 0.06 : 0),
  }));
  // keep the total foam from swallowing the drink
  const foamTotal = foams.reduce((a, f) => a + f.height, 0);
  if (foamTotal > 0.34) foams.forEach((f) => (f.height *= 0.34 / foamTotal));

  const bottoms: BottomLayer[] = [];
  for (const id of ['puree', 'bpuree'] as const) {
    if (has(id)) bottoms.push({ id, kind: 'puree', color: PUREES[id], height: portions(id) > 1 ? 0.13 : 0.085 });
  }
  const accent = RECIPE_ACCENTS[product.id];
  if (accent) bottoms.push({ ...accent });

  const shot = !!config.extras.shot;
  const base = MATCHA[product.id] ?? '#7E9A4E';
  return {
    milk: MILKS.find((m) => m.id === config.milk)?.color ?? MILKS[0].color,
    matcha: {
      color: shot ? '#5E7A33' : base,
      light: shot ? '#7E9A4E' : '#A9BF83',
      top: 0.95,
      bottom: shot ? 0.4 : 0.5,
    },
    foams,
    bottoms,
  };
}

/**
 * Menu catalogue. Prices are integer cents.
 * Copy, prices and tints come straight from the approved design.
 */

export type CategoryId = 'cloud' | 'classics' | 'sweets';
export type MilkId = 'whole' | 'oat' | 'almond' | 'coconut';
export type ExtraId = 'sfoam' | 'vfoam' | 'bfoam' | 'shot' | 'puree' | 'bpuree';
export type Sweetness = 'Unsweetened' | 'Light' | 'Regular' | 'Extra Sweet';

export interface Category {
  id: CategoryId;
  name: string;
  blurb: string;
}

interface ProductBase {
  id: string;
  cat: CategoryId;
  name: string;
  /** cents */
  price: number;
  desc: string;
  badge: string;
  flavor: string;
  /** placeholder / background tint */
  tint: string;
}

export interface DrinkProduct extends ProductBase {
  type: 'drink';
  baseMilk: MilkId;
  /** toppings already in the recipe (selecting one adds an extra portion) */
  includes: ExtraId[];
  foam?: string;
}

export interface PastryProduct extends ProductBase {
  type: 'pastry';
}

export type Product = DrinkProduct | PastryProduct;

export interface Milk {
  id: MilkId;
  name: string;
  price: number;
  color: string;
}

export interface Extra {
  id: ExtraId;
  name: string;
  price: number;
}

/** `color` is the milk's shade in the builder preview: subtly different whites and creams. */
export const MILKS: readonly Milk[] = [
  { id: 'whole', name: 'Whole Milk', price: 0, color: '#FAF5EA' },
  { id: 'oat', name: 'Oat Milk', price: 75, color: '#F0E1C8' },
  { id: 'almond', name: 'Almond Milk', price: 75, color: '#F4E9D9' },
  { id: 'coconut', name: 'Coconut Milk', price: 75, color: '#FFFEFA' },
];

export const SWEETNESS: readonly Sweetness[] = ['Unsweetened', 'Light', 'Regular', 'Extra Sweet'];

export const EXTRAS: readonly Extra[] = [
  { id: 'sfoam', name: 'Strawberry Cold Foam', price: 125 },
  { id: 'vfoam', name: 'Vanilla Cold Foam', price: 125 },
  { id: 'bfoam', name: 'Blueberry Foam', price: 125 },
  { id: 'shot', name: 'Extra Matcha Shot', price: 150 },
  { id: 'puree', name: 'Strawberry Purée', price: 75 },
  { id: 'bpuree', name: 'Blueberry Purée', price: 75 },
];

export const CATEGORIES: readonly Category[] = [
  { id: 'cloud', name: 'The Cloud Collection', blurb: 'Our signature drinks, each crowned with a soft cloud of cold foam.' },
  { id: 'classics', name: 'Matcha Classics', blurb: 'The everyday rituals. Simple, bright, and whisked to order.' },
  { id: 'sweets', name: 'Sweet Little Things', blurb: 'Baked and made in small batches to keep your matcha company.' },
];

const drink = (p: Omit<DrinkProduct, 'type' | 'badge' | 'flavor' | 'includes'> & Partial<Pick<DrinkProduct, 'badge' | 'flavor' | 'includes'>>): DrinkProduct => ({
  type: 'drink',
  badge: '',
  flavor: '',
  includes: [],
  ...p,
});
const pastry = (p: Omit<PastryProduct, 'type' | 'badge' | 'flavor'>): PastryProduct => ({ type: 'pastry', badge: '', flavor: '', ...p });

export const PRODUCTS: readonly Product[] = [
  drink({ id: 'strawberry-cloud', cat: 'cloud', name: 'Strawberry Cloud Matcha', price: 750, badge: 'Bestseller', desc: 'Ceremonial-style matcha, creamy milk, strawberry purée, and fluffy strawberry cold foam.', flavor: 'Sweet · Creamy · Fruity', tint: '#E8B7BC', foam: '#EFC3C7', baseMilk: 'whole', includes: ['sfoam', 'puree'] }),
  drink({ id: 'blueberry-dream', cat: 'cloud', name: 'Blueberry Dream Matcha', price: 775, badge: 'New', desc: 'Vibrant matcha layered with silky milk, blueberry compote, and delicate blueberry cold foam.', flavor: 'Fruity · Smooth · Dreamy', tint: '#D5D0E8', foam: '#D3CCE8', baseMilk: 'whole', includes: ['bfoam', 'bpuree'] }),
  drink({ id: 'vanilla-cloud', cat: 'cloud', name: 'Vanilla Cloud Matcha', price: 725, desc: 'Rich matcha, creamy oat milk, Madagascar vanilla, and a pillow-soft vanilla cold foam.', flavor: 'Soft · Sweet · Comforting', tint: '#F1E6CF', foam: '#F5EAD2', baseMilk: 'oat', includes: ['vfoam'] }),
  drink({ id: 'everyday', cat: 'classics', name: 'The Everyday Matcha', price: 575, desc: 'Classic iced matcha with your choice of milk.', tint: '#DDE5C9', baseMilk: 'whole' }),
  drink({ id: 'honey-glow', cat: 'classics', name: 'Honey Glow Matcha', price: 625, desc: 'Matcha sweetened with golden honey.', tint: '#EEDFB8', baseMilk: 'whole' }),
  drink({ id: 'coconut-kiss', cat: 'classics', name: 'Coconut Kiss', price: 675, desc: 'Matcha with coconut milk and tropical sweetness.', tint: '#EDE8DC', baseMilk: 'coconut' }),
  drink({ id: 'dirty-little', cat: 'classics', name: 'Dirty Little Matcha', price: 700, desc: 'Matcha latte with a bold espresso shot.', tint: '#DCCAB8', baseMilk: 'whole' }),
  pastry({ id: 'melt-cookie', cat: 'sweets', name: 'Matcha Melt Cookie', price: 375, desc: 'Soft matcha cookie filled with white chocolate chunks.', tint: '#DDE5C9' }),
  pastry({ id: 'strawberry-mochi', cat: 'sweets', name: 'Strawberry Mochi', price: 450, desc: 'Soft mochi with strawberry cream filling.', tint: '#F0C8CC' }),
  pastry({ id: 'matcha-cheesecake', cat: 'sweets', name: 'Matcha Cheesecake', price: 650, desc: 'Velvety matcha cheesecake on a buttery crust.', tint: '#E3E9D2' }),
  pastry({ id: 'pink-croissant', cat: 'sweets', name: 'Pink Cloud Croissant', price: 525, desc: 'Flaky croissant filled with sweet strawberry cream.', tint: '#EFDCC2' }),
];

const byIdMap = new Map(PRODUCTS.map((p) => [p.id, p]));

/** Exact lookup — undefined when the id is unknown. */
export const findProduct = (id: string): Product | undefined => byIdMap.get(id);

export const isDrink = (p: Product): p is DrinkProduct => p.type === 'drink';

export const categoryName = (id: CategoryId): string => CATEGORIES.find((c) => c.id === id)?.name ?? '';

export const productsIn = (cat: CategoryId): Product[] => PRODUCTS.filter((p) => p.cat === cat);

export const DRINKS: readonly DrinkProduct[] = PRODUCTS.filter(isDrink);

export const DEFAULT_PRODUCT_ID = 'strawberry-cloud';

import { createElement, Fragment, memo, type CSSProperties, type ReactNode } from 'react';

/**
 * Miniature illustrated artwork of each drink and dessert, used inside the basket.
 * (The menu uses photography; the basket uses these cute illustrations.)
 * Geometry is ported 1:1 from the approved design.
 */

// createElement with spread children = no key warnings for these static shapes
const B = (style: CSSProperties, ...kids: (ReactNode | false | undefined)[]): ReactNode =>
  createElement('span', { style: { position: 'absolute', display: 'block', ...style } }, ...kids.filter(Boolean));

interface CupSpec {
  foam?: string;
  milk: string;
  matcha: string;
  base?: string;
  top?: 'berry' | 'blue' | 'speck' | 'flake';
  ice?: boolean;
  honey?: boolean;
  espresso?: boolean;
}

const CUPS: Record<string, CupSpec> = {
  'strawberry-cloud': { foam: '#F0BEC4', milk: '#FBF5EA', matcha: '#7E9A4E', base: '#E39AA3', top: 'berry' },
  'blueberry-dream': { foam: '#CFC6E6', milk: '#FBF5EA', matcha: '#7E9A4E', base: '#8E87C0', top: 'blue' },
  'vanilla-cloud': { foam: '#F8EED8', milk: '#EEDFC6', matcha: '#7E9A4E', top: 'speck' },
  everyday: { milk: '#FBF5EA', matcha: '#7E9A4E', ice: true },
  'honey-glow': { milk: '#FBF5EA', matcha: '#7E9A4E', honey: true },
  'coconut-kiss': { milk: '#FFFDF8', matcha: '#88A35A', top: 'flake' },
  'dirty-little': { milk: '#F4E9DA', matcha: '#7E9A4E', espresso: true },
};

function cupArt(o: CupSpec): ReactNode[] {
  const g = o.espresso
    ? `linear-gradient(#5A3A2A 0 20%, ${o.matcha} 36%, ${o.matcha} 55%, ${o.milk})`
    : `linear-gradient(${o.matcha}, ${o.matcha} 52%, ${o.milk})`;
  const ice = { width: '24%', height: '17%', borderRadius: '20%', background: 'rgba(255,255,255,.5)', border: '1px solid rgba(255,255,255,.95)' };
  const k: ReactNode[] = [
    B({ left: '55%', top: '3%', width: '5%', height: '42%', background: '#34472C', borderRadius: '4px', transform: 'rotate(14deg)' }),
    B(
      { left: '22%', top: '30%', width: '56%', height: '66%', clipPath: 'polygon(0 0,100% 0,86% 100%,14% 100%)', background: 'rgba(255,255,255,.7)', overflow: 'hidden' },
      B({ left: 0, right: 0, top: 0, bottom: 0, background: o.milk }),
      o.base && B({ left: 0, right: 0, bottom: 0, height: '18%', background: o.base }),
      B({ left: 0, right: 0, top: o.foam ? '10%' : '4%', height: '50%', background: g }),
      o.honey && B({ left: '-6%', right: '-6%', top: '6%', height: '9%', background: '#E8B85A', borderRadius: '50%' }),
      o.honey && B({ left: '30%', top: '12%', width: '8%', height: '14%', background: '#E8B85A', borderRadius: '0 0 50% 50%' }),
      o.ice && B({ left: '16%', top: '30%', ...ice, transform: 'rotate(12deg)' }),
      o.ice && B({ left: '52%', top: '48%', ...ice, transform: 'rotate(-10deg)' }),
      B({ left: '9%', top: '6%', width: '8%', height: '80%', borderRadius: '9px', background: 'linear-gradient(rgba(255,255,255,.9),rgba(255,255,255,0))' }),
    ),
    B({ left: '20%', top: '28.5%', width: '60%', height: '3.5%', borderRadius: '4px', background: 'rgba(255,255,255,.95)' }),
  ];
  if (o.foam) {
    k.push(
      B({ left: '19%', top: '22%', width: '62%', height: '15%', borderRadius: '50%', background: o.foam }),
      B({ left: '20%', top: '14%', width: '28%', height: '22%', borderRadius: '50%', background: o.foam }),
      B({ left: '52%', top: '14%', width: '28%', height: '22%', borderRadius: '50%', background: o.foam }),
      B({ left: '35%', top: '8%', width: '30%', height: '27%', borderRadius: '50%', background: o.foam }),
      B({ left: '40%', top: '12%', width: '10%', height: '6%', borderRadius: '50%', background: 'rgba(255,255,255,.75)' }),
    );
  }
  if (o.top === 'berry') {
    k.push(
      B({ left: '45%', top: '3%', width: '13%', height: '13%', borderRadius: '50% 50% 50% 50% / 40% 40% 60% 60%', background: '#E07F8B' }),
      B({ left: '47%', top: '2%', width: '9%', height: '4%', borderRadius: '50%', background: '#718C45' }),
    );
  }
  if (o.top === 'blue') {
    for (const [x, y] of [[32, 16], [48, 9], [62, 17]]) {
      k.push(B({ left: x + '%', top: y + '%', width: '9%', height: '9%', borderRadius: '50%', background: '#6C6AA8', boxShadow: 'inset -1px -1px 0 rgba(0,0,0,.15)' }));
    }
  }
  if (o.top === 'speck') {
    for (const [x, y] of [[34, 18], [46, 12], [57, 20], [62, 14], [42, 24]]) {
      k.push(B({ left: x + '%', top: y + '%', width: '2.6%', height: '2.6%', borderRadius: '50%', background: '#7A5C3C' }));
    }
  }
  if (o.top === 'flake') {
    for (const [x, y, r] of [[28, 24, 20], [44, 21, -15], [58, 25, 30]]) {
      k.push(B({ left: x + '%', top: y + '%', width: '14%', height: '5%', borderRadius: '3px', background: '#FFFFFF', boxShadow: '0 1px 0 rgba(48,43,40,.12)', transform: `rotate(${r}deg)` }));
    }
  }
  return k;
}

const PASTRY: Record<string, () => ReactNode[]> = {
  'melt-cookie': () => [
    B({ left: '12%', top: '28%', width: '76%', height: '60%', borderRadius: '50%', background: '#A7BA74', boxShadow: 'inset -5px -6px 0 rgba(52,71,44,.22), inset 4px 4px 0 rgba(255,255,255,.2)' }),
    ...[[28, 42, 10], [52, 37, -20], [40, 58, 35], [63, 56, 15], [24, 60, -10]].map(([x, y, r]) =>
      B({ left: x + '%', top: y + '%', width: '11%', height: '9%', borderRadius: '25%', background: '#FFF9F1', transform: `rotate(${r}deg)` }),
    ),
  ],
  'strawberry-mochi': () => [
    B({ left: '14%', top: '34%', width: '72%', height: '54%', borderRadius: '50% 50% 46% 46% / 62% 62% 38% 38%', background: '#F3C6CB', boxShadow: 'inset -5px -6px 0 rgba(200,120,130,.25)' }),
    B({ left: '28%', top: '42%', width: '18%', height: '10%', borderRadius: '50%', background: 'rgba(255,255,255,.7)' }),
    B({ left: '42%', top: '22%', width: '16%', height: '18%', borderRadius: '50% 50% 50% 50% / 40% 40% 60% 60%', background: '#E07F8B' }),
    B({ left: '45%', top: '20%', width: '10%', height: '5%', borderRadius: '50%', background: '#718C45' }),
  ],
  'matcha-cheesecake': () => [
    B({ left: '14%', top: '50%', width: '72%', height: '32%', background: 'linear-gradient(#DCE4C5 0 70%, #C99B68 70%)', borderRadius: '0 0 6px 6px', boxShadow: 'inset -10px 0 0 rgba(52,71,44,.08)' }),
    B({ left: '14%', top: '26%', width: '72%', height: '25%', clipPath: 'polygon(0 100%,100% 100%,74% 0)', background: '#BCCD8A' }),
    ...[[56, 38], [64, 34], [48, 44], [70, 44]].map(([x, y]) => B({ left: x + '%', top: y + '%', width: '3%', height: '3%', borderRadius: '50%', background: '#718C45' })),
  ],
  'pink-croissant': () => [
    B({ left: '30%', top: '52%', width: '40%', height: '16%', borderRadius: '50%', background: '#F2B3BB' }),
    ...[[8, 48, 22, 28, -32], [70, 48, 22, 28, 32], [20, 37, 25, 34, -16], [55, 37, 25, 34, 16], [37, 31, 26, 40, 0]].map(([x, y, w, hh, r]) =>
      B({ left: x + '%', top: y + '%', width: w + '%', height: hh + '%', borderRadius: '50%', background: 'linear-gradient(#EFC683,#D79E55)', transform: `rotate(${r}deg)`, boxShadow: 'inset -2px -3px 0 rgba(150,90,30,.25)' }),
    ),
  ],
};

/** Absolutely-positioned illustration that fills its (square) parent. */
export const MiniArt = memo(function MiniArt({ productId }: { productId: string }) {
  const cup = CUPS[productId];
  const parts = cup ? cupArt(cup) : (PASTRY[productId] ?? PASTRY['melt-cookie'])();
  return <span style={{ position: 'absolute', inset: 0, display: 'block' }}>{parts.map((p, i) => <Fragment key={i}>{p}</Fragment>)}</span>;
});

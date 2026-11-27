import { PICKUP_CAFE } from '../src/data/content';
import { syncMinis } from '../src/domain/minis';
import { pickupOptions } from '../src/domain/pickup';
import { validateCheckout } from '../src/domain/validation';
import { parseRoute, paths } from '../src/router/routes';
import { seeded } from './helpers';

describe('pickup times', () => {
  it('offers the standard options while the café is open', () => {
    const fridayNoon = new Date(2026, 10, 20, 12, 0);
    expect(pickupOptions(fridayNoon, PICKUP_CAFE.hours).map((o) => o.value)).toEqual([
      'As soon as possible',
      'In 20 minutes',
      'In 40 minutes',
      'In 1 hour',
    ]);
  });

  it('drops options that would be after closing', () => {
    const late = new Date(2026, 10, 20, 17, 30); // closes 18:00 (Spec v1.0)
    expect(pickupOptions(late, PICKUP_CAFE.hours).map((o) => o.value)).toEqual(['As soon as possible', 'In 20 minutes']);
  });

  it('offers next-morning slots when closed', () => {
    const fridayNight = new Date(2026, 10, 20, 21, 36); // Saturday opens 8 AM
    expect(pickupOptions(fridayNight, PICKUP_CAFE.hours)[0].value).toBe('Tomorrow at 8:00 AM');
    const earlyMonday = new Date(2026, 10, 23, 6, 0); // opens 7 AM
    expect(pickupOptions(earlyMonday, PICKUP_CAFE.hours).map((o) => o.value)).toEqual([
      'Today at 7:00 AM',
      'Today at 7:30 AM',
      'Today at 8:00 AM',
      'Today at 8:30 AM',
    ]);
  });
});

describe('checkout validation', () => {
  const ok = { name: 'Mia Chen', email: 'mia@example.com', phone: '', time: 'In 20 minutes', notes: '' };
  it('accepts valid details', () => expect(validateCheckout(ok)).toEqual({}));
  it('flags each problem', () => {
    const e = validateCheckout({ name: 'M', email: 'mia@', phone: '12', time: '', notes: '' });
    expect(Object.keys(e).sort()).toEqual(['email', 'name', 'phone', 'time']);
  });
});

describe('routes', () => {
  it('parses every page', () => {
    expect(parseRoute('/', '')).toEqual({ name: 'home' });
    expect(parseRoute('/menu', '?category=sweets')).toEqual({ name: 'menu', category: 'sweets' });
    expect(parseRoute('/menu', '?category=bogus')).toEqual({ name: 'menu', category: 'all' });
    expect(parseRoute('/menu/strawberry-cloud', '?edit=abc')).toEqual({ name: 'product', id: 'strawberry-cloud', editKey: 'abc' });
    expect(parseRoute('/checkout/', '')).toEqual({ name: 'checkout' });
    expect(parseRoute('/order/AOM-DEMO-1234', '')).toEqual({ name: 'order', orderNo: 'AOM-DEMO-1234' });
    expect(parseRoute('/nope', '')).toEqual({ name: 'notFound' });
  });
  it('round-trips product edit links', () => {
    const key = 'strawberry-cloud|{"m":"oat","s":"Regular","e":[]}';
    const url = new URL(paths.product('strawberry-cloud', key), 'https://x.test');
    expect(parseRoute(url.pathname, url.search)).toEqual({ name: 'product', id: 'strawberry-cloud', editKey: key });
  });
});

describe('basket illustrations', () => {
  it('creates, keeps and trims minis to match quantities', () => {
    const rng = seeded(7);
    let minis = syncMinis([{ key: 'a', qty: 2 }, { key: 'b', qty: 1 }], [], null, rng);
    expect(minis).toHaveLength(3);
    const kept = minis.filter((m) => m.key === 'a')[0];
    minis = syncMinis([{ key: 'a', qty: 1 }], minis, null, rng);
    expect(minis).toEqual([kept]);
    expect(minis.every((m) => m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1)).toBe(true);
  });
});

import { frameAt } from '../src/features/hero/heroTimeline';
import { SITE } from '../src/config/site';

describe('hero frame timeline', () => {
  const keys = SITE.heroFrameTimeline;
  it('starts at the first frame and ends at the last', () => {
    expect(frameAt(0, keys)).toBe(0);
    expect(frameAt(1, keys)).toBe(1);
    expect(frameAt(-0.5, keys)).toBe(0);
    expect(frameAt(2, keys)).toBe(1);
  });
  it('lines the stages up with the video (235 frames)', () => {
    const frame = (p: number) => Math.round(frameAt(p, keys) * 234) + 1;
    expect(frame(0.3)).toBe(40); // ice begins
    expect(frame(0.45)).toBe(78); // matcha begins
    expect(frame(0.65)).toBe(125); // foam begins
  });
  it('never goes backwards while scrolling forwards', () => {
    let prev = -1;
    let monotonic = true;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const t = frameAt(p, keys);
      if (t < prev) monotonic = false;
      prev = t;
    }
    expect(monotonic).toBe(true);
  });
});

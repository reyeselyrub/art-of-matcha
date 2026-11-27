import type { CategoryId } from '../data/catalog';

/** Every page of the site, as a typed value. */
export type Route =
  | { name: 'home' }
  | { name: 'menu'; category: CategoryId | 'all' }
  | { name: 'product'; id: string; editKey: string | null }
  | { name: 'locations' }
  | { name: 'checkout' }
  | { name: 'order'; orderNo: string }
  | { name: 'reservation'; reference: string }
  | { name: 'staff' }
  | { name: 'notFound' };

const CATS: readonly string[] = ['cloud', 'classics', 'sweets'];

export function parseRoute(pathname: string, search: string): Route {
  const path = pathname.replace(/\/+$/, '') || '/';
  const q = new URLSearchParams(search);
  if (path === '/') return { name: 'home' };
  if (path === '/menu') {
    const c = q.get('category');
    return { name: 'menu', category: c && CATS.includes(c) ? (c as CategoryId) : 'all' };
  }
  let m = path.match(/^\/menu\/([\w-]+)$/);
  if (m) return { name: 'product', id: m[1], editKey: q.get('edit') };
  if (path === '/locations') return { name: 'locations' };
  if (path === '/checkout') return { name: 'checkout' };
  m = path.match(/^\/order\/([\w-]+)$/);
  if (m) return { name: 'order', orderNo: m[1] };
  m = path.match(/^\/reservation\/([\w-]+)$/);
  if (m) return { name: 'reservation', reference: m[1] };
  if (path === '/staff') return { name: 'staff' };
  return { name: 'notFound' };
}

/** URL builders — use these instead of hand-writing paths. */
export const paths = {
  home: (anchor?: 'story' | 'club' | 'build' | 'signature' | 'contact') => (anchor ? `/#${anchor}` : '/'),
  menu: (category: CategoryId | 'all' = 'all') => (category === 'all' ? '/menu' : `/menu?category=${category}`),
  product: (id: string, editKey?: string) => `/menu/${id}` + (editKey ? `?edit=${encodeURIComponent(editKey)}` : ''),
  locations: (anchor?: 'blush' | 'greenhouse') => (anchor ? `/locations#${anchor}` : '/locations'),
  checkout: () => '/checkout',
  order: (orderNo: string) => `/order/${orderNo}`,
  reservation: (reference: string, token?: string) =>
    `/reservation/${encodeURIComponent(reference)}` +
    (token ? `?token=${encodeURIComponent(token)}` : ''),
  staff: () => '/staff',
};

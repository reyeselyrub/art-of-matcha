import type { CategoryId } from '../data/catalog';

/** Every page of the site, as a typed value. */
export type Route =
  | { name: 'home' }
  | { name: 'menu'; category: CategoryId | 'all' }
  | { name: 'product'; id: string; editKey: string | null }
  | { name: 'locations' }
  | { name: 'checkout' }
  | { name: 'order'; orderNo: string }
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
  return { name: 'notFound' };
}

/** URL builders — use these instead of hand-writing paths. */
export const paths = {
  home: (anchor?: 'story' | 'club' | 'build' | 'signature') => (anchor ? `/#${anchor}` : '/'),
  menu: (category: CategoryId | 'all' = 'all') => (category === 'all' ? '/menu' : `/menu?category=${category}`),
  product: (id: string, editKey?: string) => `/menu/${id}` + (editKey ? `?edit=${encodeURIComponent(editKey)}` : ''),
  locations: () => '/locations',
  checkout: () => '/checkout',
  order: (orderNo: string) => `/order/${orderNo}`,
};

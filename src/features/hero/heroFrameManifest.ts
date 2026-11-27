/**
 * Lazily-loaded 235-frame hero sequence URL manifest (full + phone sets).
 * Dynamically imported on first user scroll/interaction so the initial homepage
 * and storefront JS bundle never parses or ships 470 hashed asset URLs upfront.
 */

type UrlMap = Record<string, string>;

const heroFrameFiles = import.meta.glob('../../assets/hero/frames/*.{jpg,jpeg,png,webp,avif}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as UrlMap;

const heroFrameSmFiles = import.meta.glob('../../assets/hero/frames-sm/*.{jpg,jpeg,png,webp,avif}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as UrlMap;

const naturalCompare = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

const ordered = (files: UrlMap) =>
  Object.keys(files)
    .sort(naturalCompare)
    .map((k) => files[k]);

export const HERO_FRAME_SETS = {
  full: ordered(heroFrameFiles),
  small: ordered(heroFrameSmFiles),
} as const;

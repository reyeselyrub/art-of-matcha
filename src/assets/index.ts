/**
 * Asset registry — drop files into the folders below and they appear on the site automatically.
 * No component or layout changes needed. See src/assets/README.md for names and sizes.
 *
 *   products/<product-id>.jpg      menu & product photography      e.g. products/strawberry-cloud.jpg
 *   locations/<name>.jpg           blush.jpg, greenhouse.jpg, hero.jpg (home "Locations" image)
 *   story/<name>.jpg               interior.jpg, whisk.jpg (home "Our Story")
 *   hero/frames/<anything>-0001.webp  scroll-controlled hero animation frames (sorted by number)
 *
 * Anything missing falls back to the design's striped placeholder.
 */

type UrlMap = Record<string, string>;

const productFiles = import.meta.glob('./products/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const locationFiles = import.meta.glob('./locations/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const storyFiles = import.meta.glob('./story/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const heroFrameFiles = import.meta.glob('./hero/frames/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;

const stem = (path: string) => path.split('/').pop()!.replace(/\.[^.]+$/, '').toLowerCase();
const byStem = (files: UrlMap): Map<string, string> => new Map(Object.entries(files).map(([p, url]) => [stem(p), url]));

const products = byStem(productFiles);
const locations = byStem(locationFiles);
const story = byStem(storyFiles);

/** Natural sort so frame-2 comes before frame-10. */
const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export const assets = {
  productPhoto: (productId: string): string | undefined => products.get(productId.toLowerCase()),
  locationPhoto: (name: 'hero' | 'blush' | 'greenhouse'): string | undefined => locations.get(name),
  storyPhoto: (name: 'interior' | 'whisk'): string | undefined => story.get(name),
  /** Ordered frame URLs for the scroll-controlled hero; empty until frames are added. */
  heroFrames: Object.keys(heroFrameFiles).sort(naturalCompare).map((k) => heroFrameFiles[k]),
};

/** CSS background-image value for an optional photo. */
export const bgImage = (url: string | undefined): string => (url ? `url("${url}")` : 'none');

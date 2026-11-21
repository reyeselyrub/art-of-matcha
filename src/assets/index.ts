/**
 * Asset registry — files in the folders below appear on the site automatically.
 * No component or layout changes needed. See src/assets/README.md (and `npm run photos`).
 *
 *   products/<id>.webp            product page photo (4:5, ~1440×1800)
 *   products/<id>.card.webp       optional smaller copy for cards, menu and search (~960×1200)
 *   products/focus.json           optional { "<id>": 0–100 } vertical focus for square crops (menu, search)
 *   locations/<name>.webp         blush, greenhouse, hero (home "Locations" image — falls back to blush)
 *   story/<name>.webp             interior, whisk (home "Our Story")
 *   hero/frames/hero-0001.webp…   scroll-controlled hero animation, full resolution (sorted by number)
 *   hero/frames-sm/hero-0001.webp… optional smaller copies used on phones / small canvases
 *
 * Anything missing falls back to the design's striped placeholder.
 */

type UrlMap = Record<string, string>;

const productFiles = import.meta.glob('./products/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const productFocus = import.meta.glob('./products/focus.json', { eager: true, import: 'default' }) as Record<string, Record<string, number>>;
const locationFiles = import.meta.glob('./locations/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const storyFiles = import.meta.glob('./story/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const heroFrameFiles = import.meta.glob('./hero/frames/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;
const heroFrameSmFiles = import.meta.glob('./hero/frames-sm/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as UrlMap;

const stem = (path: string) => path.split('/').pop()!.replace(/\.[^.]+$/, '').toLowerCase();
const byStem = (files: UrlMap): Map<string, string> => new Map(Object.entries(files).map(([p, url]) => [stem(p), url]));

const products = byStem(productFiles);
const locations = byStem(locationFiles);
const story = byStem(storyFiles);
const focus: Record<string, number> = Object.values(productFocus)[0] ?? {};

/** Natural sort so frame-2 comes before frame-10. */
const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const ordered = (files: UrlMap) => Object.keys(files).sort(naturalCompare).map((k) => files[k]);

export type PhotoSize = 'card' | 'full';

/**
 * Where each café/story photo is anchored inside its frame (CSS background-position).
 * The frames change shape with the screen (tall arches on phones/desktop, wide on tablets),
 * so these keep the important part in view: the roof, plants and tables of the café; the bowl,
 * the pour and the cup of the matcha close-up; the counter of The Blush House.
 */
const SCENE_POSITION: Record<string, string> = {
  'story/interior': 'center 56%',
  'story/whisk': '58% 40%',
  'locations/blush': '50% 52%',
  'locations/greenhouse': '50% 40%',
};
const scenePosition = (slot: string) => SCENE_POSITION[slot] ?? 'center';

export const assets = {
  /** Product photo; 'card' prefers the smaller copy and falls back to the full one (and vice versa). */
  productPhoto: (productId: string, size: PhotoSize = 'full'): string | undefined => {
    const id = productId.toLowerCase();
    const full = products.get(id);
    const card = products.get(id + '.card');
    return size === 'card' ? card ?? full : full ?? card;
  },
  /** CSS background-position for square crops of a product photo (keeps the subject in frame). */
  productPosition: (productId: string): string => `center ${focus[productId.toLowerCase()] ?? 50}%`,
  /** The home teaser ("window seat at the blush house") uses hero.*, or The Blush House photo if there's no separate one. */
  locationPhoto: (name: 'hero' | 'blush' | 'greenhouse'): string | undefined =>
    locations.get(name) ?? (name === 'hero' ? locations.get('blush') : undefined),
  locationPosition: (name: 'hero' | 'blush' | 'greenhouse'): string =>
    scenePosition(`locations/${name === 'hero' && !locations.get('hero') ? 'blush' : name}`),
  storyPhoto: (name: 'interior' | 'whisk'): string | undefined => story.get(name),
  storyPosition: (name: 'interior' | 'whisk'): string => scenePosition(`story/${name}`),
  /** Ordered frame URLs for the scroll-controlled hero; empty until frames are added. */
  heroFrames: ordered(heroFrameFiles),
  /** Smaller copies of the same frames (same count and order), or empty. */
  heroFramesSmall: ordered(heroFrameSmFiles),
};

/** CSS background-image value for an optional photo. */
export const bgImage = (url: string | undefined): string => (url ? `url("${url}")` : 'none');

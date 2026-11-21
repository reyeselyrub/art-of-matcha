#!/usr/bin/env node
/**
 * npm run photos
 *
 * Turns your original photos into web-ready files with the right names:
 *   photos-raw/products/Strawberry Cloud Matcha.jpg  →  src/assets/products/strawberry-cloud.webp
 *
 * - crops to 4:5 portrait (the shape every slot is designed around), 1200×1500, WebP quality 80
 * - matches files by product id OR product name (case, spaces and punctuation don't matter)
 * - originals are never modified; photos-raw/ is git-ignored
 *
 * Options:  --smart   crop around the most interesting area instead of the centre
 *           --dry     show what would happen without writing anything
 *
 * One-time setup:  npm install --save-dev sharp
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(root, 'photos-raw');
const OUT = path.join(root, 'src', 'assets');
const smart = process.argv.includes('--smart');
const dry = process.argv.includes('--dry');

let sharp;
try {
  sharp = (await import('sharp')).default;
} catch {
  console.log('This script uses "sharp" for resizing. Install it once with:\n\n  npm install --save-dev sharp\n');
  process.exit(1);
}

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

// id → aliases (keep in sync with src/data/catalog.ts)
const TARGETS = {
  products: {
    'strawberry-cloud': ['Strawberry Cloud Matcha'],
    'blueberry-dream': ['Blueberry Dream Matcha'],
    'vanilla-cloud': ['Vanilla Cloud Matcha'],
    everyday: ['The Everyday Matcha', 'Everyday Matcha'],
    'honey-glow': ['Honey Glow Matcha'],
    'coconut-kiss': ['Coconut Kiss'],
    'dirty-little': ['Dirty Little Matcha'],
    'melt-cookie': ['Matcha Melt Cookie'],
    'strawberry-mochi': ['Strawberry Mochi'],
    'matcha-cheesecake': ['Matcha Cheesecake'],
    'pink-croissant': ['Pink Cloud Croissant'],
  },
  locations: { hero: ['Locations Teaser', 'Window Seat'], blush: ['The Blush House', 'Blush House'], greenhouse: ['The Greenhouse'] },
  story: { interior: ['Cafe Interior', 'Café Interior'], whisk: ['Whisk', 'Whisk Close Up'] },
};

const IMG = /\.(jpe?g|png|webp|avif|heic|heif|tiff?)$/i;
let done = 0;
let skipped = 0;

if (!fs.existsSync(RAW)) {
  for (const d of Object.keys(TARGETS)) fs.mkdirSync(path.join(RAW, d), { recursive: true });
  console.log(`Created ${path.relative(root, RAW)}/{products,locations,story}. Put your original photos there and run "npm run photos" again.`);
  process.exit(0);
}

for (const [folder, ids] of Object.entries(TARGETS)) {
  const dir = path.join(RAW, folder);
  if (!fs.existsSync(dir)) continue;
  const lookup = new Map();
  for (const [id, names] of Object.entries(ids)) [id, ...names].forEach((n) => lookup.set(slug(n), id));
  for (const file of fs.readdirSync(dir).filter((f) => IMG.test(f))) {
    const id = lookup.get(slug(path.parse(file).name));
    if (!id) {
      skipped++;
      console.log(`  ? ${folder}/${file} — no matching slot. Name it after one of: ${Object.keys(ids).join(', ')}`);
      continue;
    }
    const target = path.join(OUT, folder, `${id}.webp`);
    const meta = await sharp(path.join(dir, file)).metadata();
    const note = meta.width < 1200 ? `  (source is only ${meta.width}px wide — may look soft)` : '';
    console.log(`  ✓ ${folder}/${file}  →  src/assets/${folder}/${id}.webp${note}`);
    const dupes = fs.readdirSync(path.join(OUT, folder)).filter((f) => path.parse(f).name === id && f !== `${id}.webp`);
    if (dupes.length) console.log(`    ⚠ also found ${dupes.join(', ')} in src/assets/${folder} — delete it so only the .webp is used`);
    if (!dry) {
      await sharp(path.join(dir, file))
        .rotate() // respect camera orientation
        .resize(1200, 1500, { fit: 'cover', position: smart ? sharp.strategy.attention : 'centre' })
        .webp({ quality: 80, effort: 5 })
        .toFile(target);
    }
    done++;
  }
}
console.log(`\n${dry ? 'Would convert' : 'Converted'} ${done} photo(s)${skipped ? `, ${skipped} skipped` : ''}. Next: npm run check:assets, then restart npm run dev.`);

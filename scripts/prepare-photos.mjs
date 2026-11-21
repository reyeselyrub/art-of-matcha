#!/usr/bin/env node
/**
 * npm run photos
 *
 * Turns originals in photos-raw/ into web-ready assets with the right names and sizes:
 *
 *   photos-raw/products/Strawberry_Cloud_Matcha_90c528ba_2K.jpg
 *     → src/assets/products/strawberry-cloud.webp        (4:5, up to 1440×1800 — product page)
 *     → src/assets/products/strawberry-cloud.card.webp   (4:5, up to 960×1200  — cards, menu, search)
 *     → src/assets/products/focus.json                   (where the subject sits, for square crops)
 *   photos-raw/locations/* (or Locations/), photos-raw/story/* (or Pictures/)
 *                                                         → full-frame copy, up to 1440px wide (scenes are
 *                                                           cropped by CSS per slot, so no pre-crop)
 *   photos-raw/frames/anything-001.jpg …                  → src/assets/hero/frames/hero-0001.webp (square, full res)
 *                                                         → src/assets/hero/frames-sm/hero-0001.webp (540px, phones)
 *
 * - Files are matched by product id or name; case, spaces, punctuation and suffixes like
 *   "_90c528ba_2K" or "-final" don't matter. Unmatched files are reported, never guessed.
 * - Never upscales: if a source is smaller than the target, it keeps its own size.
 * - The 4:5 crop is placed around the detected subject, not blindly in the centre.
 * - Originals are never modified; photos-raw/ is git-ignored.
 *
 * Options:  --dry          show what would happen without writing anything
 *           --only=products|locations|story|frames
 *
 * One-time setup:  npm install --save-dev sharp
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(root, 'photos-raw');
const OUT = path.join(root, 'src', 'assets');
const dry = process.argv.includes('--dry');
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7) || null;

let sharp;
try {
  sharp = (await import('sharp')).default;
} catch {
  console.log('This script uses "sharp" for resizing. Install it once with:\n\n  npm install --save-dev sharp\n');
  process.exit(1);
}

/* ---------- settings ---------- */
const PHOTO = { full: { w: 1440, q: 84 }, card: { w: 960, q: 82 }, ratio: 4 / 5 };
/** café / location / story scenes: largest slot is ~620px wide (1240px on retina) */
const SCENE = { w: 1280, q: 80 };
const FRAMES = { full: { max: 1080, q: 80 }, sm: { size: 540, q: 78 } };

// id → aliases (keep in sync with src/data/catalog.ts)
const TARGETS = {
  products: {
    'strawberry-cloud': ['Strawberry Cloud Matcha', 'Strawberry Cloud'],
    'blueberry-dream': ['Blueberry Dream Matcha', 'Blueberry Dream'],
    'vanilla-cloud': ['Vanilla Cloud Matcha', 'Vanilla Cloud'],
    everyday: ['The Everyday Matcha', 'Everyday Matcha'],
    'honey-glow': ['Honey Glow Matcha', 'Honey Glow'],
    'coconut-kiss': ['Coconut Kiss', 'Coconut Kiss Matcha'],
    'dirty-little': ['Dirty Little Matcha'],
    'melt-cookie': ['Matcha Melt Cookie', 'Melt Cookie'],
    'strawberry-mochi': ['Strawberry Mochi'],
    'matcha-cheesecake': ['Matcha Cheesecake'],
    'pink-croissant': ['Pink Cloud Croissant', 'Pink Croissant'],
  },
  locations: { hero: ['Locations Teaser', 'Window Seat'], blush: ['The Blush House', 'Blush House'], greenhouse: ['The Greenhouse', 'Greenhouse'] },
  story: { interior: ['Cafe Interior', 'Café Interior', 'Interior'], whisk: ['Whisk', 'Whisk Close Up'] },
};

const IMG = /\.(jpe?g|png|webp|avif|heic|heif|tiff?)$/i;
/** Folder names accepted inside photos-raw/ (case-insensitive). */
const FOLDER_ALIASES = { products: ['products'], locations: ['locations'], story: ['story', 'pictures'], frames: ['frames'] };
/** Find photos-raw/<folder> by any accepted name, ignoring case. */
function rawDir(folder) {
  if (!fs.existsSync(RAW)) return null;
  const names = FOLDER_ALIASES[folder] ?? [folder];
  const hit = fs.readdirSync(RAW, { withFileTypes: true }).find((d) => d.isDirectory() && names.includes(d.name.toLowerCase()));
  return hit ? path.join(RAW, hit.name) : null;
}
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
/** "Strawberry_Cloud_Matcha_90c528ba_2K" → "strawberrycloudmatcha" */
const cleanName = (file) =>
  slug(
    path
      .parse(file)
      .name.replace(/[_\-\s]+(\d+k|final|edit(ed)?|web|v\d+|copy|\d{3,4}x\d{3,4})$/gi, '')
      .replace(/[_\-\s]+[0-9a-f]{6,}$/i, '')
      .replace(/[_\-\s]+(\d+k|final|edit(ed)?|web|v\d+|copy)$/gi, ''),
  );

/** Vertical bounds (0..1) of the subject: pixels that stand out from a heavily blurred copy. */
async function subjectBounds(file) {
  const W = 224;
  const H = 300;
  const grey = sharp(file).rotate().greyscale().resize(W, H, { fit: 'fill' });
  const [a, b] = await Promise.all([grey.clone().raw().toBuffer(), grey.clone().blur(30).raw().toBuffer()]);
  const m = Math.round(W * 0.04);
  const rows = [];
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = m; x < W - m; x++) if (Math.abs(a[y * W + x] - b[y * W + x]) > 22) n++;
    rows.push(n);
  }
  const ys = rows.map((n, y) => (n > W * 0.06 && y > m && y < H - m ? y : -1)).filter((y) => y >= 0);
  if (ys.length < H * 0.08) return { top: 0.25, bottom: 0.75 }; // nothing obvious → treat as centred
  return { top: ys[0] / H, bottom: ys[ys.length - 1] / H };
}

/** Crop to 4:5 around the subject; returns sharp extract region + focus (0..1) for square crops. */
async function portraitCrop(file) {
  const meta = await sharp(file).rotate().metadata();
  const [w, h] = meta.orientation >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
  const { top, bottom } = await subjectBounds(file);
  const centre = ((top + bottom) / 2) * h;
  let cw = w;
  let ch = Math.round(w / PHOTO.ratio);
  if (ch > h) {
    ch = h;
    cw = Math.round(h * PHOTO.ratio);
  }
  const left = Math.round((w - cw) / 2);
  const y = Math.max(0, Math.min(h - ch, Math.round(centre - ch / 2)));
  // where the subject centre lands inside the 4:5 crop → background-position for square slots
  const focusInCrop = (centre - y) / ch;
  const topInCrop = (top * h - y) / ch;
  const squareFrac = cw / ch; // a square slot shows this fraction of the crop's height
  // centre the subject, but always keep ~6% headroom above it (shadows below can be trimmed)
  const centred = (focusInCrop - squareFrac / 2) / (1 - squareFrac);
  const headroom = (topInCrop - 0.06) / (1 - squareFrac);
  const focus = Math.max(0, Math.min(1, centred, headroom));
  return { region: { left, top: y, width: cw, height: ch }, cw, focus: Math.round(focus * 100), src: { w, h }, subject: { top, bottom } };
}

/** Scenes (café, locations, story): keep the whole frame; CSS crops it per slot. */
async function writeScene(file, folder, id) {
  const meta = await sharp(file).rotate().metadata();
  const [w, h] = meta.orientation >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
  const width = Math.min(SCENE.w, w); // never upscale
  const height = Math.round((h * width) / w);
  if (!dry)
    await sharp(file)
      .rotate()
      .resize(width, height, { kernel: 'lanczos3' })
      .webp({ quality: SCENE.q, effort: 6, smartSubsample: true })
      .toFile(path.join(OUT, folder, `${id}.webp`));
  return { made: [`${id}.webp ${width}×${height}`], src: { w, h } };
}

async function writePortrait(file, folder, id, withCard) {
  const crop = await portraitCrop(file);
  const outs = [{ name: `${id}.webp`, ...PHOTO.full }];
  if (withCard) outs.push({ name: `${id}.card.webp`, ...PHOTO.card });
  const made = [];
  for (const o of outs) {
    const width = Math.min(o.w, crop.cw); // never upscale
    made.push(`${o.name} ${width}×${Math.round(width / PHOTO.ratio)}`);
    if (!dry)
      await sharp(file)
        .rotate()
        .extract(crop.region)
        .resize(width, Math.round(width / PHOTO.ratio), { kernel: 'lanczos3' })
        .webp({ quality: o.q, effort: 6, smartSubsample: true })
        .toFile(path.join(OUT, folder, o.name));
  }
  return { crop, made };
}

function matchFiles(folder) {
  const dir = rawDir(folder);
  if (!dir) return { matches: [], unmatched: [], dupes: [] };
  const ids = TARGETS[folder];
  const lookup = new Map();
  for (const [id, names] of Object.entries(ids)) [id, ...names].forEach((n) => lookup.set(slug(n), id));
  const matches = [];
  const unmatched = [];
  for (const file of fs.readdirSync(dir).filter((f) => IMG.test(f)).sort()) {
    const key = cleanName(file);
    let id = lookup.get(key);
    if (!id) {
      // unique prefix match, e.g. "strawberrycloudmatchatopview"
      const cands = [...new Set([...lookup].filter(([k]) => key.startsWith(k) && k.length >= 6).map(([, v]) => v))];
      if (cands.length === 1) id = cands[0];
    }
    if (id) matches.push({ file, id, path: path.join(dir, file) });
    else unmatched.push(file);
  }
  const seen = new Map();
  const dupes = [];
  for (const m of matches) {
    if (seen.has(m.id)) dupes.push([seen.get(m.id), m.file, m.id]);
    else seen.set(m.id, m.file);
  }
  const dupeFiles = new Set(dupes.flatMap(([a, b]) => [a, b]));
  return { matches: matches.filter((m) => !dupeFiles.has(m.file)), unmatched, dupes };
}

async function photos(folder) {
  const { matches, unmatched, dupes } = matchFiles(folder);
  if (!matches.length && !unmatched.length && !dupes.length) return 0;
  console.log(`\n${folder}  (${path.relative(root, rawDir(folder))})`);
  const focus = {};
  for (const m of matches) {
    if (folder !== 'products') {
      const { made, src } = await writeScene(m.path, folder, m.id);
      console.log(`  ✓ ${m.file}\n      → ${made.join(', ')}${src.w < SCENE.w ? `  (source ${src.w}px wide — kept at its own size)` : ''}`);
      continue;
    }
    const { crop, made } = await writePortrait(m.path, folder, m.id, true);
    focus[m.id] = crop.focus;
    const soft = crop.cw < PHOTO.full.w ? `  (source ${crop.src.w}px wide — kept at its own size)` : '';
    console.log(`  ✓ ${m.file}\n      → ${made.join(', ')} · subject ${Math.round(crop.subject.top * 100)}–${Math.round(crop.subject.bottom * 100)}% · square focus ${crop.focus}%${soft}`);
  }
  for (const [a, b, id] of dupes) console.log(`  ? ${a} and ${b} both look like "${id}" — keep one and run again (neither was used).`);
  for (const f of unmatched) console.log(`  ? ${f} — no matching ${folder.replace(/s$/, '')}. Rename it to one of: ${Object.keys(TARGETS[folder]).join(', ')}`);
  if (folder === 'products' && !dry && Object.keys(focus).length) {
    const file = path.join(OUT, 'products', 'focus.json');
    const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify({ ...prev, ...focus }, null, 2) + '\n');
  }
  return matches.length;
}

async function frames() {
  const dir = rawDir('frames');
  if (!dir) return 0;
  const files = fs
    .readdirSync(dir)
    .filter((f) => IMG.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  if (!files.length) return 0;
  const meta = await sharp(path.join(dir, files[0])).metadata();
  const side = Math.min(meta.width, meta.height);
  const region = { left: Math.round((meta.width - side) / 2), top: Math.round((meta.height - side) / 2), width: side, height: side };
  const full = Math.min(FRAMES.full.max, side);
  console.log(`\nhero frames\n  ${files.length} frames · ${files[0]} → ${files[files.length - 1]} · source ${meta.width}×${meta.height}`);
  console.log(`  → hero/frames/hero-0001…${String(files.length).padStart(4, '0')}.webp ${full}×${full} (centre square crop)`);
  console.log(`  → hero/frames-sm/… ${FRAMES.sm.size}×${FRAMES.sm.size} (phones)`);
  if (dry) return files.length;
  for (const sub of ['frames', 'frames-sm']) {
    const d = path.join(OUT, 'hero', sub);
    fs.mkdirSync(d, { recursive: true });
    // these folders only hold generated frames: clear old ones so sequences never mix
    for (const f of fs.readdirSync(d)) if (IMG.test(f)) fs.unlinkSync(path.join(d, f));
  }
  let bytes = 0;
  let bytesSm = 0;
  for (let i = 0; i < files.length; i++) {
    const m = await sharp(path.join(dir, files[i])).metadata();
    if (m.width !== meta.width || m.height !== meta.height) console.log(`  ⚠ ${files[i]} is ${m.width}×${m.height} (others are ${meta.width}×${meta.height})`);
    const name = `hero-${String(i + 1).padStart(4, '0')}.webp`;
    const base = sharp(path.join(dir, files[i])).extract(region);
    const a = await base.clone().resize(full, full, { kernel: 'lanczos3' }).webp({ quality: FRAMES.full.q, effort: 5 }).toFile(path.join(OUT, 'hero', 'frames', name));
    const b = await base.clone().resize(FRAMES.sm.size, FRAMES.sm.size, { kernel: 'lanczos3' }).webp({ quality: FRAMES.sm.q, effort: 5 }).toFile(path.join(OUT, 'hero', 'frames-sm', name));
    bytes += a.size;
    bytesSm += b.size;
    if ((i + 1) % 40 === 0) process.stdout.write(`  … ${i + 1}/${files.length}\n`);
  }
  console.log(`  ✓ ${(bytes / 1048576).toFixed(1)} MB full · ${(bytesSm / 1048576).toFixed(1)} MB phone set`);
  return files.length;
}

if (!fs.existsSync(RAW)) {
  for (const d of [...Object.keys(TARGETS), 'frames']) fs.mkdirSync(path.join(RAW, d), { recursive: true });
  console.log(`Created photos-raw/{products,locations,story,frames} (Pictures/ also works for story). Put your originals there and run "npm run photos" again.`);
  process.exit(0);
}

// heads-up when the same original was dropped into two slots
{
  const { createHash } = await import('node:crypto');
  const seen = new Map();
  for (const folder of Object.keys(TARGETS)) {
    for (const m of matchFiles(folder).matches) {
      const h = createHash('md5').update(fs.readFileSync(m.path)).digest('hex');
      const prev = seen.get(h);
      if (prev) console.log(`⚠ ${folder}/${m.file} is the same image as ${prev} — both slots will show the same photo.`);
      else seen.set(h, `${folder}/${m.file}`);
    }
  }
}

let total = 0;
for (const folder of Object.keys(TARGETS)) if (!only || only === folder) total += await photos(folder);
if (!only || only === 'frames') total += await frames();
console.log(`\n${dry ? 'Dry run — nothing written.' : 'Done.'} Next: npm run check:assets, then restart npm run dev.`);

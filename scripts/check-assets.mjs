#!/usr/bin/env node
/**
 * npm run check:assets
 *
 * Reports which photos and hero frames are in src/assets, and catches the usual mistakes:
 * misspelled file names, unsupported formats, images that are too small or too heavy,
 * the wrong shape, and gaps or size changes in the hero frame sequence.
 * No dependencies: reads image sizes straight from the file headers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = (...p) => path.join(root, 'src', 'assets', ...p);
const IMG = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif']);

// Keep in sync with src/data/catalog.ts
const PRODUCTS = {
  'strawberry-cloud': 'Strawberry Cloud Matcha',
  'blueberry-dream': 'Blueberry Dream Matcha',
  'vanilla-cloud': 'Vanilla Cloud Matcha',
  everyday: 'The Everyday Matcha',
  'honey-glow': 'Honey Glow Matcha',
  'coconut-kiss': 'Coconut Kiss',
  'dirty-little': 'Dirty Little Matcha',
  'melt-cookie': 'Matcha Melt Cookie',
  'strawberry-mochi': 'Strawberry Mochi',
  'matcha-cheesecake': 'Matcha Cheesecake',
  'pink-croissant': 'Pink Cloud Croissant',
};
const SLOTS = {
  locations: { hero: 'Home · Locations teaser', blush: 'Locations · The Blush House', greenhouse: 'Locations · The Greenhouse' },
  story: { interior: 'Home · Our Story (large)', whisk: 'Home · Our Story (small)' },
};

const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };
let warnings = 0;
let errors = 0;
const warn = (m) => (warnings++, console.log('  ' + c.y('⚠ ' + m)));
const err = (m) => (errors++, console.log('  ' + c.r('✗ ' + m)));

/** Width/height from JPEG, PNG or WebP headers (null if unknown, e.g. AVIF). */
export function imageSize(file) {
  const b = fs.readFileSync(file);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return null;
  }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const t = b.toString('ascii', 12, 16);
    if (t === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (t === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
    if (t === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  }
  return null;
}

/** Edit distance, for "did you mean" hints. */
const distance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};

const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith('.') && f !== 'README.md') : []);
const kb = (file) => Math.round(fs.statSync(file).size / 1024);
const stem = (f) => path.parse(f).name.toLowerCase();

function checkPhoto(file, label, { minW = 1000, ratio = 4 / 5, maxKB = 500 } = {}) {
  const size = imageSize(file);
  const k = kb(file);
  const dims = size ? `${size.w}×${size.h}` : 'size unknown';
  console.log(`  ${c.g('✓')} ${label.padEnd(26)} ${c.d(path.basename(file) + ' · ' + dims + ' · ' + k + ' KB')}`);
  if (size) {
    if (size.w < minW) warn(`${path.basename(file)} is only ${size.w}px wide — aim for 1200px+ so it stays sharp on retina screens.`);
    const r = size.w / size.h;
    if (Math.abs(r - ratio) > 0.12) warn(`${path.basename(file)} is ${r > 1 ? 'landscape' : 'an unusual shape'} (${r.toFixed(2)}). Portrait 4:5 crops best; landscape photos will lose their sides.`);
  }
  if (k > maxKB) warn(`${path.basename(file)} is ${k} KB — run "npm run photos" or export WebP at ~80% quality (target < ${maxKB} KB).`);
}

function checkFolder(dir, names, title) {
  console.log('\n' + c.b(title));
  const files = list(A(dir)).filter((f) => f !== 'focus.json');
  const used = new Set();
  // smaller ".card" copies made by `npm run photos` belong to their product
  for (const f of files) if (stem(f).endsWith('.card') && names[stem(f).slice(0, -5)]) used.add(f);
  for (const [id, label] of Object.entries(names)) {
    const matches = files.filter((f) => stem(f) === id && IMG.has(path.extname(f).toLowerCase()));
    const card = files.find((f) => stem(f) === id + '.card');
    if (matches.length > 1) err(`Several files for "${id}": ${matches.join(', ')} — keep one.`);
    if (matches[0]) {
      used.add(matches[0]);
      checkPhoto(A(dir, matches[0]), label + (card ? ' (+ card)' : ''));
    } else if (dir === 'locations' && id === 'hero' && files.some((f) => stem(f) === 'blush')) {
      console.log(`  ${c.d('· ' + label.padEnd(26) + ' uses blush photo  (add locations/hero.webp for a separate image)')}`);
    } else console.log(`  ${c.d('· ' + label.padEnd(26) + ' placeholder  (add ' + dir + '/' + id + '.webp)')}`);
  }
  for (const f of files) {
    if (used.has(f) || files.filter((x) => stem(x) === stem(f)).length > 1) continue;
    if (stem(f).endsWith('.card')) {
      err(`${dir}/${f}: card copy without a main photo — add ${stem(f).slice(0, -5)}.webp or run "npm run photos".`);
      continue;
    }
    if (!IMG.has(path.extname(f).toLowerCase())) err(`${dir}/${f}: unsupported format — use .jpg, .png, .webp or .avif.`);
    else {
      const [best] = Object.keys(names).map((id) => [id, distance(stem(f), id)]).sort((a, b) => a[1] - b[1]);
      const guess = best && best[1] <= Math.max(3, best[0].length / 3) ? best[0] : null;
      err(`${dir}/${f} doesn't match any slot and will be ignored.${guess ? ` Did you mean "${guess}${path.extname(f)}"?` : ''}`);
    }
  }
  return [...used].filter((f) => !stem(f).endsWith('.card')).length;
}

function checkFrames() {
  console.log('\n' + c.b('Hero animation frames  (src/assets/hero/frames)'));
  const frames = list(A('hero', 'frames')).filter((f) => IMG.has(path.extname(f).toLowerCase()));
  const others = list(A('hero', 'frames')).filter((f) => !IMG.has(path.extname(f).toLowerCase()));
  others.forEach((f) => err(`hero/frames/${f}: not an image — remove it.`));
  if (!frames.length) {
    console.log(c.d('  · none yet — the illustrated CSS cup is shown. Add numbered frames to switch to your animation.'));
    return 0;
  }
  frames.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const nums = frames.map((f) => (f.match(/(\d+)(?=\.[^.]+$)/) || [])[1]);
  if (nums.some((n) => n === undefined)) err('Every frame needs a number at the end of its name, e.g. hero-0001.webp.');
  else {
    const ints = nums.map(Number);
    const missing = [];
    for (let i = ints[0]; i <= ints[ints.length - 1]; i++) if (!ints.includes(i)) missing.push(i);
    if (missing.length) warn(`Missing frame numbers: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '…' : ''} — the animation will jump there.`);
    if (new Set(nums.map((n) => n.length)).size > 1) warn('Frame numbers have different lengths (e.g. 9 and 0010). They still sort correctly, but zero-padding (0001) is safer.');
  }
  const exts = new Set(frames.map((f) => path.extname(f).toLowerCase()));
  if (exts.size > 1) warn(`Mixed formats (${[...exts].join(', ')}) — export all frames the same way.`);
  const sizes = new Map();
  let total = 0;
  for (const f of frames) {
    total += fs.statSync(A('hero', 'frames', f)).size;
    const s = imageSize(A('hero', 'frames', f));
    if (s) sizes.set(`${s.w}×${s.h}`, (sizes.get(`${s.w}×${s.h}`) || 0) + 1);
  }
  const mb = (total / 1048576).toFixed(1);
  console.log(`  ${c.g('✓')} ${frames.length} frames · ${frames[0]} → ${frames[frames.length - 1]} · ${[...sizes.keys()].join(', ') || 'size unknown'} · ${mb} MB total`);
  if (sizes.size > 1) warn('Frames have different dimensions — the cup will jump in size. Export them all at the same size.');
  const [w] = [...sizes.keys()][0]?.split('×').map(Number) ?? [];
  if (w && w < 900) warn(`Frames are ${w}px wide — 1000–1200px keeps them crisp on retina screens.`);
  if (w && w > 1600 && !small.length) warn(`Frames are ${w}px wide — 1200px is plenty and loads much faster.`);
  if (frames.length < 60) warn(`Only ${frames.length} frames — 120–180 gives a smooth scroll over the 600vh hero.`);
  const small = list(A('hero', 'frames-sm')).filter((f) => IMG.has(path.extname(f).toLowerCase()));
  if (small.length) {
    const smb = small.reduce((a, f) => a + fs.statSync(A('hero', 'frames-sm', f)).size, 0);
    const s0 = imageSize(A('hero', 'frames-sm', small[0]));
    console.log(`  ${c.g('✓')} phone set: ${small.length} frames · ${s0 ? s0.w + '×' + s0.h : ''} · ${(smb / 1048576).toFixed(1)} MB`);
    if (small.length !== frames.length) err(`hero/frames-sm has ${small.length} frames but hero/frames has ${frames.length} — run "npm run photos" again so they match (otherwise only the full set is used).`);
  }
  if (frames.length > 300) warn(`${frames.length} frames is a lot to download — 120–180 is usually enough.`);
  if (total > 25 * 1048576 && !small.length) warn(`${mb} MB of frames — aim for under ~15 MB (WebP quality 75–80, 1200px).`);
  return frames.length;
}

console.log(c.b('Art of Matcha · asset check'));
const p = checkFolder('products', PRODUCTS, `Product photos  (src/assets/products)`);
const l = checkFolder('locations', SLOTS.locations, 'Location photos  (src/assets/locations)');
const s = checkFolder('story', SLOTS.story, 'Story photos  (src/assets/story)');
const f = checkFrames();
console.log(
  `\n${c.b('Summary:')} ${p}/${Object.keys(PRODUCTS).length} product photos · ${l}/3 location · ${s}/2 story · ${f ? f + ' hero frames' : 'hero uses the illustrated cup'}` +
    ` · ${errors ? c.r(errors + ' error(s)') : c.g('no errors')} · ${warnings ? c.y(warnings + ' warning(s)') : 'no warnings'}`,
);
console.log(c.d('Restart "npm run dev" after adding or renaming files.'));
process.exitCode = errors ? 1 : 0;

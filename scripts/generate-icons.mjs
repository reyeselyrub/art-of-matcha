#!/usr/bin/env node
/**
 * Regenerates Art of Matcha's favicons, Apple Touch Icon, PWA manifest icons,
 * and 1200×630 Open Graph / Twitter social sharing preview image inside `public/`.
 *
 * Uses the exact `'strawberry-cloud'` basket illustration geometry from
 * `src/features/basket/MiniArt.tsx` rendered via a local Chromium/Chrome/Edge
 * headless binary (zero extra npm dependencies).
 *
 * Usage:
 *   npm run icons:generate
 *   # or specify a browser binary explicitly:
 *   CHROME_PATH="/path/to/chrome" node scripts/generate-icons.mjs
 *
 * Generated files (in `public/`):
 *   - favicon.svg           (64×64 scalable vector)
 *   - favicon-16x16.png     (16×16)
 *   - favicon-32x32.png     (32×32)
 *   - favicon.ico           (multi-size 16×16 + 32×32 ICO)
 *   - apple-touch-icon.png  (180×180 full-bleed for iOS squircle mask)
 *   - icon-192.png          (192×192 web app manifest)
 *   - icon-512.png          (512×512 web app manifest)
 *   - og-image.png          (1200×630 Open Graph / Twitter summary_large_image)
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChromeBinary() {
  if (process.env.CHROME_PATH) {
    if (fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    throw new Error(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`);
  }
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['LOCALAPPDATA'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];

  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  throw new Error(
    'Could not find a local Chrome, Chromium, or Edge binary. Set CHROME_PATH=/path/to/chrome and re-run.',
  );
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9261;
      srv.close(() => resolve(port));
    });
  });
}

// Exact MiniArt `'strawberry-cloud'` basket illustration SVG markup (100×100 coordinate box)
const STRAWBERRY_CUP_SVG = (idPrefix = 'cup') => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" style="width:100%;height:100%;display:block">
  <defs>
    <clipPath id="${idPrefix}Clip">
      <polygon points="22,30 78,30 70.16,96 29.84,96" />
    </clipPath>
    <linearGradient id="${idPrefix}Matcha" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7E9A4E" />
      <stop offset="52%" stop-color="#7E9A4E" />
      <stop offset="100%" stop-color="#FBF5EA" />
    </linearGradient>
    <linearGradient id="${idPrefix}Shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.9" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
    </linearGradient>
  </defs>
  <rect x="55" y="3" width="5.2" height="42" rx="2.6" fill="#34472C" transform="rotate(14 57.6 24)" />
  <g clip-path="url(#${idPrefix}Clip)">
    <rect x="22" y="30" width="56" height="66" fill="#FBF5EA" />
    <rect x="22" y="84.12" width="56" height="11.88" fill="#E39AA3" />
    <rect x="22" y="36.6" width="56" height="33" fill="url(#${idPrefix}Matcha)" />
    <rect x="27.04" y="33.96" width="4.48" height="52.8" rx="2.24" fill="url(#${idPrefix}Shine)" />
  </g>
  <rect x="20" y="28.5" width="60" height="3.5" rx="1.75" fill="#FFFFFF" fill-opacity="0.95" />
  <ellipse cx="50" cy="29.5" rx="31" ry="7.5" fill="#F0BEC4" />
  <ellipse cx="34" cy="25" rx="14" ry="11" fill="#F0BEC4" />
  <ellipse cx="66" cy="25" rx="14" ry="11" fill="#F0BEC4" />
  <ellipse cx="50" cy="21.5" rx="15" ry="13.5" fill="#F0BEC4" />
  <ellipse cx="45" cy="15" rx="5" ry="3" fill="#FFFFFF" fill-opacity="0.75" />
  <path d="M51.5 3.2c3.8 0 6.5 2.4 6.5 5.6 0 3.9-3 7.2-6.5 7.2S45 12.7 45 8.8c0-3.2 2.7-5.6 6.5-5.6z" fill="#E07F8B" />
  <ellipse cx="51.5" cy="4" rx="4.5" ry="2" fill="#718C45" />
</svg>`;

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="Art of Matcha — Strawberry Cloud Matcha">
  <defs>
    <radialGradient id="aomBg" cx="50%" cy="42%" r="60%">
      <stop offset="0%" stop-color="#FAF0EE" />
      <stop offset="100%" stop-color="#F5DDDE" />
    </radialGradient>
    <clipPath id="aomCupClip">
      <polygon points="22,30 78,30 70.16,96 29.84,96" />
    </clipPath>
    <linearGradient id="aomMatcha" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7E9A4E" />
      <stop offset="52%" stop-color="#7E9A4E" />
      <stop offset="100%" stop-color="#FBF5EA" />
    </linearGradient>
    <linearGradient id="aomShine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.9" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
    </linearGradient>
  </defs>
  <!-- Soft Art of Matcha blush tile -->
  <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#aomBg)" stroke="#E6C2C6" stroke-width="1.5" />
  <!-- Exact MiniArt strawberry-cloud basket illustration scaled cleanly inside 64x64 -->
  <g transform="translate(4 4) scale(0.56)">
    <!-- Matcha green straw -->
    <rect x="55" y="3" width="5.2" height="42" rx="2.6" fill="#34472C" transform="rotate(14 57.6 24)" />
    <!-- Tapered cup with milk, strawberry base, matcha gradient, and glass shine -->
    <g clip-path="url(#aomCupClip)">
      <rect x="22" y="30" width="56" height="66" fill="#FBF5EA" />
      <rect x="22" y="84.12" width="56" height="11.88" fill="#E39AA3" />
      <rect x="22" y="36.6" width="56" height="33" fill="url(#aomMatcha)" />
      <rect x="27.04" y="33.96" width="4.48" height="52.8" rx="2.24" fill="url(#aomShine)" />
    </g>
    <!-- Crisp white cup rim -->
    <rect x="20" y="28.5" width="60" height="3.5" rx="1.75" fill="#FFFFFF" fill-opacity="0.95" />
    <!-- Strawberry cold foam cloud -->
    <ellipse cx="50" cy="29.5" rx="31" ry="7.5" fill="#F0BEC4" />
    <ellipse cx="34" cy="25" rx="14" ry="11" fill="#F0BEC4" />
    <ellipse cx="66" cy="25" rx="14" ry="11" fill="#F0BEC4" />
    <ellipse cx="50" cy="21.5" rx="15" ry="13.5" fill="#F0BEC4" />
    <ellipse cx="45" cy="15" rx="5" ry="3" fill="#FFFFFF" fill-opacity="0.75" />
    <!-- Little strawberry & green leaf on top -->
    <path d="M51.5 3.2c3.8 0 6.5 2.4 6.5 5.6 0 3.9-3 7.2-6.5 7.2S45 12.7 45 8.8c0-3.2 2.7-5.6 6.5-5.6z" fill="#E07F8B" />
    <ellipse cx="51.5" cy="4" rx="4.5" ry="2" fill="#718C45" />
  </g>
</svg>
`;

/** Builds a standards-compliant multi-resolution PNG-embedded ICO file. */
function buildIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngEntries.length, 4);
  const directory = [];
  let offset = 6 + 16 * pngEntries.length;
  for (const { size, buf } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    directory.push(entry);
    offset += buf.length;
  }
  return Buffer.concat([header, ...directory, ...pngEntries.map((p) => p.buf)]);
}

async function main() {
  const chromeBin = findChromeBinary();
  const cdpPort = await findFreePort();
  const tempProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'aom-icons-'));
  let chromeChild = null;

  try {
    fs.mkdirSync(PUBLIC_DIR, { recursive: true });
    fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.svg'), FAVICON_SVG, 'utf8');

    chromeChild = spawn(
      chromeBin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${tempProfile}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );

    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        if (res.ok) {
          targets = await res.json();
          if (targets.length) break;
        }
      } catch {
        // Browser still booting
      }
      await sleep(200);
    }
    if (!targets?.length) throw new Error('Timed out connecting to headless browser CDP endpoint.');

    const ws = new WebSocket((targets.find((t) => t.type === 'page') || targets[0]).webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));

    let seq = 0;
    const pending = new Map();
    const send = (method, params = {}) => {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((res, rej) => pending.set(id, { res, rej }));
    };
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(m.error);
        else res(m.result);
      }
    });

    await send('Page.enable');
    await send('Runtime.enable');

    const renderHtmlToPng = async (html, width, height, transparent = false) => {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      if (transparent) {
        await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
      } else {
        await send('Emulation.setDefaultBackgroundColorOverride');
      }
      const frameTree = await send('Page.getFrameTree');
      await send('Page.setDocumentContent', { frameId: frameTree.frameTree.frame.id, html });
      await send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true });
      await sleep(300);
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(data, 'base64');
    };

    // 1. Rounded-tile favicons (16×16, 32×32, and multi-size .ico)
    const tileHtml = (size) =>
      `<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;overflow:hidden;background:transparent">${FAVICON_SVG.replace('width="64" height="64"', `width="${size}" height="${size}"`)}</body></html>`;

    const png16 = await renderHtmlToPng(tileHtml(16), 16, 16, true);
    const png32 = await renderHtmlToPng(tileHtml(32), 32, 32, true);
    fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon-16x16.png'), png16);
    fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon-32x32.png'), png32);
    fs.writeFileSync(
      path.join(PUBLIC_DIR, 'favicon.ico'),
      buildIco([
        { size: 16, buf: png16 },
        { size: 32, buf: png32 },
      ]),
    );

    // 2. Full-bleed Apple Touch Icon (180×180) and PWA Manifest Icons (192×192, 512×512)
    const fullBleedHtml = (size) =>
      `<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:radial-gradient(circle at 50% 42%, #FAF0EE 0%, #F5DDDE 74%, #EFCFD3 100%)">
        <div style="width:${Math.round(size * 0.8)}px;height:${Math.round(size * 0.8)}px;filter:drop-shadow(0 ${Math.max(2, Math.round(size * 0.03))}px ${Math.max(4, Math.round(size * 0.05))}px rgba(48,43,40,0.12))">
          ${STRAWBERRY_CUP_SVG(`ic${size}`)}
        </div>
      </body></html>`;

    fs.writeFileSync(path.join(PUBLIC_DIR, 'apple-touch-icon.png'), await renderHtmlToPng(fullBleedHtml(180), 180, 180, false));
    fs.writeFileSync(path.join(PUBLIC_DIR, 'icon-192.png'), await renderHtmlToPng(fullBleedHtml(192), 192, 192, false));
    fs.writeFileSync(path.join(PUBLIC_DIR, 'icon-512.png'), await renderHtmlToPng(fullBleedHtml(512), 512, 512, false));

    // 3. Open Graph & Twitter/X Social Sharing Preview Image (1200×630)
    const ogHtml = `<!doctype html><html><head>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
      <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;1,400;1,500&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600&display=swap" rel="stylesheet" />
    </head>
    <body style="margin:0;width:1200px;height:630px;overflow:hidden;background:radial-gradient(circle at 74% 50%, #FBF1F1 0%, #F5DDDE 52%, #EED0D4 100%);color:#302B28;font-family:'DM Sans',system-ui,sans-serif;position:relative;display:flex;align-items:center;justify-content:space-between;padding:0 88px;box-sizing:border-box">
      <div style="position:absolute;inset:24px;border:1px solid rgba(52,71,44,0.14);border-radius:28px;pointer-events:none"></div>
      <div style="display:flex;flex-direction:column;gap:18px;max-width:570px;z-index:2">
        <div style="display:inline-flex;align-items:center;gap:11px">
          <span style="font-size:15px;letter-spacing:0.32em;font-weight:600;color:#302B28;margin-right:-0.32em">ART OF</span>
          <span style="font-family:'Cormorant Garamond',Georgia,serif;font-style:italic;font-size:40px;font-weight:500;line-height:1;color:#34472C;transform:translateY(-2px)">Matcha</span>
        </div>
        <h1 style="margin:4px 0 0;font-family:'Cormorant Garamond',Georgia,serif;font-weight:500;font-size:84px;line-height:0.92;letter-spacing:-0.025em;color:#302B28">
          A Little <em style="color:#34472C;font-weight:400">Cloud</em><br/>of Happiness.
        </h1>
        <p style="margin:6px 0 0;font-size:21px;line-height:1.5;color:rgba(48,43,40,0.82);max-width:460px">
          Ceremonial-inspired matcha, dreamy strawberry foam, and sweet little things.
        </p>
        <div style="margin-top:8px;display:inline-flex;align-items:center;gap:10px;align-self:flex-start;padding:10px 20px;border-radius:999px;background:rgba(255,249,241,0.86);border:1px solid rgba(52,71,44,0.16);font-size:13.5px;letter-spacing:0.14em;text-transform:uppercase;font-weight:600;color:#34472C">
          Strawberry Cloud Matcha · No. 01
        </div>
      </div>
      <div style="position:relative;width:400px;height:470px;border-radius:200px 200px 36px 36px;background:#FFF9F1;border:1px solid rgba(52,71,44,0.1);box-shadow:0 28px 60px -28px rgba(48,43,40,0.22);display:grid;place-items:center;z-index:2;flex:0 0 auto">
        <div style="width:336px;height:336px;margin-top:16px;filter:drop-shadow(0 18px 24px rgba(48,43,40,0.12))">
          ${STRAWBERRY_CUP_SVG('og')}
        </div>
      </div>
    </body></html>`;

    fs.writeFileSync(path.join(PUBLIC_DIR, 'og-image.png'), await renderHtmlToPng(ogHtml, 1200, 630, false));

    ws.close();
    console.log('✓ Regenerated icons and Open Graph preview in public/:');
    for (const name of ['favicon.svg', 'favicon-16x16.png', 'favicon-32x32.png', 'favicon.ico', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'og-image.png']) {
      const st = fs.statSync(path.join(PUBLIC_DIR, name));
      console.log(`  ${name.padEnd(22)} ${(st.size / 1024).toFixed(1)} KB`);
    }
  } finally {
    if (chromeChild) {
      try {
        chromeChild.kill();
      } catch {
        // Ignore already-exited browser
      }
    }
    try {
      fs.rmSync(tempProfile, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

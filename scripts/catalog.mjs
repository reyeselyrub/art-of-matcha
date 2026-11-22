#!/usr/bin/env node
/**
 * Square Sandbox catalog tools — talk to the locally running Worker (npm run dev:api).
 *
 *   npm run catalog:preview                    what an import would create / map / skip (read-only)
 *   npm run catalog:import -- --confirm <hash>  create exactly what the preview showed
 *
 * The preview is also saved to .wrangler/catalog-preview.json (git-ignored) for review.
 * Uses DIAGNOSTICS_TOKEN from .dev.vars; never prints credentials. Development + Sandbox only.
 * Set API_URL to use another port (default http://127.0.0.1:8787).
 */
import fs from 'node:fs';

const API = (process.env.API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};

function devVar(key) {
  if (process.env[key]) return process.env[key];
  if (!fs.existsSync('.dev.vars')) return undefined;
  for (const line of fs.readFileSync('.dev.vars', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (m && m[1] === key) return m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
}

const token = devVar('DIAGNOSTICS_TOKEN');
if (!token) {
  console.error('✗ DIAGNOSTICS_TOKEN is not set in .dev.vars.');
  process.exit(1);
}

async function call(path, init = {}) {
  try {
    const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
    return { res, body: await res.json().catch(() => null) };
  } catch {
    console.error(`✗ Could not reach ${API}. Start the backend first: npm run dev:api`);
    process.exit(1);
  }
}

const money = (c) => (c === undefined || c === null ? '' : '$' + (c / 100).toFixed(2));
const ACTION = { create: '+ create ', mapped: '= mapped ', review: '? REVIEW ', blocked: '× blocked' };

function printPlan(p) {
  console.log(`\nSquare catalog preview — location ${p.locationId}, ${p.currency}`);
  console.log(`create ${p.summary.create} · already mapped ${p.summary.mapped} · needs review ${p.summary.review} · blocked ${p.summary.blocked}\n`);
  let lastType = '';
  for (const e of p.entries) {
    if (e.type !== lastType) {
      console.log(`  ${e.type}`);
      lastType = e.type;
    }
    const price = e.action === 'mapped' && e.squarePrice !== undefined ? `${money(e.squarePrice)}${e.squarePrice !== e.proposedPrice ? ` (website ${money(e.proposedPrice)})` : ''}` : money(e.proposedPrice);
    console.log(`    ${ACTION[e.action]}  ${e.name.padEnd(46)} ${price.padStart(9)}   ${e.key}`);
    if (e.note) console.log(`               ↳ ${e.note}`);
  }
  if (p.priceDifferences.length) console.log(`\n${p.priceDifferences.length} price(s) in Square differ from the website — Square's price is used.`);
}

if (cmd === 'preview') {
  const { res, body } = await call('/api/dev/catalog/preview');
  if (!res.ok) {
    console.error(`✗ Preview failed (HTTP ${res.status})`, JSON.stringify(body, null, 2));
    process.exit(1);
  }
  fs.mkdirSync('.wrangler', { recursive: true });
  fs.writeFileSync('.wrangler/catalog-preview.json', JSON.stringify(body, null, 2));
  printPlan(body);
  console.log('\nFull preview (including the exact objects) saved to .wrangler/catalog-preview.json');
  if (body.objectsToCreate) console.log(`\nTo create these ${body.summary.create} catalog entries in the Square Sandbox:\n  npm run catalog:import -- --confirm ${body.hash}`);
  else console.log('\nNothing to create — the Square catalog already has everything the website needs.');
} else if (cmd === 'import') {
  const confirm = flag('--confirm');
  if (!confirm) {
    console.error('✗ Run npm run catalog:preview first, review it, then: npm run catalog:import -- --confirm <hash>');
    process.exit(1);
  }
  const { res, body } = await call('/api/dev/catalog/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm }) });
  if (res.status === 409) {
    console.error('✗ The Square catalog changed since that preview. Run npm run catalog:preview again.');
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`✗ Import failed (HTTP ${res.status})`, JSON.stringify(body, null, 2));
    process.exit(1);
  }
  console.log(`✓ Created ${body.created} Square catalog objects (Sandbox).`);
} else {
  console.log('Usage: npm run catalog:preview | npm run catalog:import -- --confirm <hash>');
  process.exit(1);
}

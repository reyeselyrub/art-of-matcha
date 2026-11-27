#!/usr/bin/env node
/**
 * Square Sandbox Approved Price Synchronization CLI.
 *
 *   npm run catalog:prices:preview                       Verify Sandbox + print diff + fresh SHA-256 hash (read-only)
 *   npm run catalog:prices:apply -- --confirm <hash>     Apply ONLY the 8 approved variation price updates in Sandbox
 *
 * Safety:
 *   - Verifies Square is configured for Sandbox and connected to the expected location via /api/dev/square.
 *   - Uses DIAGNOSTICS_TOKEN from .dev.vars; never prints credentials.
 *   - Requires a fresh 64-character SHA-256 preview hash computed from live Square data.
 *   - Never modifies the 3 excluded products (blueberry-dream, strawberry-mochi, matcha-cheesecake),
 *     never creates duplicates, never deletes/recreates objects, and never modifies modifiers.
 */
import fs from 'node:fs';

const API = (process.env.API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const [cmd = 'preview', ...rest] = process.argv.slice(2);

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
const expectedLocation = devVar('SQUARE_LOCATION_ID');
if (!token) {
  console.error('✗ DIAGNOSTICS_TOKEN is not set in .dev.vars.');
  process.exit(1);
}

const money = (cents) => (cents == null ? 'n/a' : `$${(cents / 100).toFixed(2)}`);
const deltaStr = (d) => (d === 0 ? '  $0.00' : `${d > 0 ? '+' : '-'}$${(Math.abs(d) / 100).toFixed(2)}`);

async function call(path, init = {}, withAuth = true) {
  try {
    const res = await fetch(API + path, {
      ...init,
      headers: {
        ...(withAuth ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers || {}),
      },
    });
    return { res, body: await res.json().catch(() => null) };
  } catch {
    console.error(`✗ Could not reach ${API}. Start the backend first: npm run dev:api`);
    process.exit(1);
  }
}

async function verifySandboxConnection() {
  const { res, body } = await call('/api/dev/square');
  if (!res.ok || !body?.ok) {
    console.error(`✗ Square Sandbox diagnostics check failed (HTTP ${res.status}):`, JSON.stringify(body, null, 2));
    process.exit(1);
  }
  const sqEnv = body.square?.environment;
  const sqLoc = body.square?.location;
  if (sqEnv !== 'sandbox') {
    console.error(`✗ ABORT: Connected Square environment is "${sqEnv}", not "sandbox".`);
    process.exit(1);
  }
  if (expectedLocation && sqLoc?.id !== expectedLocation) {
    console.error(`✗ ABORT: Connected location "${sqLoc?.id}" does not match SQUARE_LOCATION_ID "${expectedLocation}".`);
    process.exit(1);
  }
  return { squareEnvironment: sqEnv, location: sqLoc };
}

if (cmd === 'preview') {
  const diag = await verifySandboxConnection();
  const [previewRes, menuRes] = await Promise.all([
    call('/api/dev/catalog/prices/preview'),
    call('/api/menu', {}, false),
  ]);
  if (!previewRes.res.ok) {
    console.error(`✗ Price sync preview failed (HTTP ${previewRes.res.status}):`, JSON.stringify(previewRes.body, null, 2));
    process.exit(1);
  }
  if (!menuRes.res.ok) {
    console.error(`✗ /api/menu failed (HTTP ${menuRes.res.status}):`, JSON.stringify(menuRes.body, null, 2));
    process.exit(1);
  }

  const p = previewRes.body;
  const menu = menuRes.body;
  const sampleDrink = (menu.products || []).find((x) => Array.isArray(x.groups) && x.groups.length > 0);
  const groupByKind = (kind) => (sampleDrink?.groups || []).find((g) => g.kind === kind)?.options || [];
  const milkOpts = groupByKind('milk');
  const sweetOpts = groupByKind('sweetness');
  const extraOpts = groupByKind('extras');

  const saved = {
    generatedAt: new Date().toISOString(),
    squareEnvironment: diag.squareEnvironment,
    location: { id: diag.location?.id, name: diag.location?.name, status: diag.location?.status, currency: p.currency },
    ...p,
    modifiersCheck: {
      milksCount: milkOpts.length,
      wholeMilkCents: milkOpts.find((m) => m.id === 'whole')?.price ?? null,
      nonDairySurchargeCents: milkOpts.find((m) => m.id === 'oat')?.price ?? null,
      sweetnessCount: sweetOpts.length,
      extrasCount: extraOpts.length,
    },
  };
  fs.mkdirSync('.wrangler', { recursive: true });
  fs.writeFileSync('.wrangler/catalog-price-preview.json', JSON.stringify(saved, null, 2));

  console.log(`\nSquare Sandbox Approved Price Preview (READ-ONLY)`);
  console.log(`Environment: ${diag.squareEnvironment} · Location: ${diag.location?.id} (${diag.location?.name}, ${p.currency})`);
  console.log(`Mapped objects: ${p.mappedCatalogObjects} · Conflicts: ${p.conflictsCount} · Pending updates: ${p.pendingUpdatesCount} · Already matched: ${p.alreadyMatchedCount}\n`);

  console.log('  APPROVED PRODUCTS (8):');
  for (const u of p.updates) {
    const tag = u.action === 'update' ? '~ UPDATE' : '= MATCH ';
    console.log(
      `    ${tag}  ${u.aomId.padEnd(18)} ${u.websiteName.padEnd(24)} ${money(u.currentPriceCents).padStart(6)} -> ${money(u.targetPriceCents).padStart(6)} (${deltaStr(u.deltaCents)})  var=${u.squareVariationId} v${u.variationVersion}`,
    );
  }

  console.log('\n  EXCLUDED PRODUCTS (3 — GUARANTEED UNTOUCHED):');
  for (const e of p.excluded) {
    console.log(
      `    = EXCL   ${e.aomId.padEnd(18)} ${e.websiteName.padEnd(24)} ${money(e.currentPriceCents).padStart(6)} (unchanged)          var=${e.squareVariationId} v${e.variationVersion}`,
    );
  }

  console.log(
    `\nModifiers verified in live Square Sandbox: ${milkOpts.length} milks (Whole ${money(saved.modifiersCheck.wholeMilkCents)}, Non-dairy +${money(saved.modifiersCheck.nonDairySurchargeCents)}), ${sweetOpts.length} sweetness levels ($0.00), ${extraOpts.length} paid add-ons.`,
  );
  console.log(`\nPreview hash: ${p.hash}`);
  console.log('Saved read-only report to .wrangler/catalog-price-preview.json');
  if (p.pendingUpdatesCount > 0) {
    console.log(`\nTo apply these ${p.pendingUpdatesCount} approved variation price update(s) in Square Sandbox:\n  npm run catalog:prices:apply -- --confirm ${p.hash}\n`);
  } else {
    console.log('\nAll 8 approved products already match their approved prices in Square Sandbox.\n');
  }
} else if (cmd === 'apply') {
  const confirm = flag('--confirm');
  if (!confirm || !/^[a-f0-9]{64}$/.test(confirm)) {
    console.error('✗ Run npm run catalog:prices:preview first, then pass the fresh 64-char hash:\n  npm run catalog:prices:apply -- --confirm <hash>');
    process.exit(1);
  }
  const diag = await verifySandboxConnection();
  const { res, body } = await call('/api/dev/catalog/prices/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm }),
  });
  if (res.status === 409) {
    console.error(`✗ Aborted (HTTP 409 ${body?.error?.code}): ${body?.error?.message}`);
    if (body?.error?.currentHash) console.error(`  Fresh hash: ${body.error.currentHash}`);
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`✗ Price sync apply failed (HTTP ${res.status}):`, JSON.stringify(body, null, 2));
    process.exit(1);
  }
  console.log(`\n✓ Updated ${body.updatedCount} approved product variation price(s) in Square Sandbox (${diag.location?.id}).`);
  for (const u of body.updates || []) {
    console.log(`  ✓ ${u.aomId.padEnd(18)} ${money(u.currentPriceCents).padStart(6)} -> ${money(u.targetPriceCents).padStart(6)}  (var=${u.squareVariationId})`);
  }
  console.log(`  ✓ 3 excluded products untouched: ${(body.excluded || []).map((e) => `${e.aomId} (${money(e.currentPriceCents)})`).join(', ')}\n`);
} else {
  console.log('Usage: npm run catalog:prices:preview | npm run catalog:prices:apply -- --confirm <hash>');
  process.exit(1);
}

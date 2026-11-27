/**
 * Build & deployment safety guard for Art of Matcha.
 *
 * Prevents stale demo assets (`VITE_PUBLIC_DEMO_MODE=true`) or misconfigured
 * `PUBLIC_DEMO_MODE` flags from ever being built for or deployed to production.
 *
 * Usage:
 *   node scripts/verify-build-mode.mjs --pre-standard
 *   node scripts/verify-build-mode.mjs --expect standard
 *   node scripts/verify-build-mode.mjs --expect demo
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function stripJsoncComments(raw) {
  let out = '';
  let inStr = false;
  let escape = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

export function assertStandardBuildEnv(env = process.env) {
  const errors = [];
  if (String(env.VITE_PUBLIC_DEMO_MODE ?? '').trim().toLowerCase() === 'true') {
    errors.push('VITE_PUBLIC_DEMO_MODE=true is forbidden for standard/production builds.');
  }
  if (String(env.PUBLIC_DEMO_MODE ?? '').trim().toLowerCase() === 'true') {
    errors.push('PUBLIC_DEMO_MODE=true is forbidden for standard/production builds.');
  }
  return errors;
}

/**
 * Inspects a compiled JS bundle string to detect whether Vite baked
 * `VITE_PUBLIC_DEMO_MODE="true"` into `import.meta.env`.
 */
export function bundleHasDemoModeBakedIn(jsSource) {
  // Vite replaces `import.meta.env.VITE_PUBLIC_DEMO_MODE` with `"true"`, which esbuild may fold
  // into `VITE_PUBLIC_DEMO_MODE:"true"`, `String("true").toLowerCase()==="true"`, or `"true".toLowerCase()==="true"`.
  return (
    /VITE_PUBLIC_DEMO_MODE\s*:\s*["']true["']/i.test(jsSource) ||
    /String\(\s*["']true["']\s*\)\.toLowerCase\(\)\s*===\s*["']true["']/.test(jsSource) ||
    /["']true["']\.toLowerCase\(\)\s*===\s*["']true["']/.test(jsSource)
  );
}

export function inspectBuiltBundleDemoFlag(distDir = path.resolve('dist')) {
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(assetsDir)) {
    return { found: false, demoBakedIn: false, files: [] };
  }
  const jsFiles = fs
    .readdirSync(assetsDir)
    .filter((f) => /^index-.*\.js$/i.test(f))
    .map((f) => path.join(assetsDir, f));
  if (jsFiles.length === 0) {
    return { found: false, demoBakedIn: false, files: [] };
  }
  const demoBakedIn = jsFiles.some((f) => bundleHasDemoModeBakedIn(fs.readFileSync(f, 'utf8')));
  return { found: true, demoBakedIn, files: jsFiles };
}

export function inspectWranglerDemoConfig(wranglerPath = path.resolve('wrangler.jsonc')) {
  const raw = fs.readFileSync(wranglerPath, 'utf8');
  const parsed = JSON.parse(stripJsoncComments(raw));
  const defaultDemo = String(parsed?.vars?.PUBLIC_DEMO_MODE ?? '').toLowerCase() === 'true';
  const prodDemo = String(parsed?.env?.production?.vars?.PUBLIC_DEMO_MODE ?? '').toLowerCase() === 'true';
  const prodSquare = String(parsed?.env?.production?.vars?.SQUARE_ENVIRONMENT ?? '').toLowerCase();
  const demoEnvDemo = String(parsed?.env?.demo?.vars?.PUBLIC_DEMO_MODE ?? '').toLowerCase() === 'true';
  const demoEnvSquare = String(parsed?.env?.demo?.vars?.SQUARE_ENVIRONMENT ?? '').toLowerCase();
  return { defaultDemo, prodDemo, prodSquare, demoEnvDemo, demoEnvSquare };
}

function main() {
  const args = process.argv.slice(2);
  const preStandard = args.includes('--pre-standard');
  const expectIdx = args.indexOf('--expect');
  const expectMode = expectIdx >= 0 ? args[expectIdx + 1] : null;

  if (preStandard) {
    const errs = assertStandardBuildEnv(process.env);
    if (errs.length > 0) {
      console.error('✗ Build mode guard failed:');
      for (const e of errs) console.error(`  - ${e}`);
      process.exit(1);
    }
    const wr = inspectWranglerDemoConfig();
    if (wr.defaultDemo || wr.prodDemo) {
      console.error('✗ wrangler.jsonc must not set PUBLIC_DEMO_MODE=true in default or env.production.');
      process.exit(1);
    }
    console.log('✓ Pre-build guard passed: standard/production build environment is clean.');
    return;
  }

  if (expectMode === 'standard') {
    const errs = assertStandardBuildEnv(process.env);
    if (errs.length > 0) {
      console.error('✗ Standard build verification failed:');
      for (const e of errs) console.error(`  - ${e}`);
      process.exit(1);
    }
    const bundle = inspectBuiltBundleDemoFlag();
    if (!bundle.found) {
      console.error('✗ dist/assets/index-*.js not found. Run "npm run build" first.');
      process.exit(1);
    }
    if (bundle.demoBakedIn) {
      console.error(
        '✗ Refusing stale demo assets: dist/ was compiled with VITE_PUBLIC_DEMO_MODE=true! Re-run "npm run build" before deploying.',
      );
      process.exit(1);
    }
    const wr = inspectWranglerDemoConfig();
    if (wr.defaultDemo || wr.prodDemo) {
      console.error('✗ wrangler.jsonc sets PUBLIC_DEMO_MODE=true in default or env.production.');
      process.exit(1);
    }
    console.log('✓ Build guard verified: dist/ is a clean standard/production build (PUBLIC_DEMO_MODE disabled).');
    return;
  }

  if (expectMode === 'demo') {
    const bundle = inspectBuiltBundleDemoFlag();
    if (!bundle.found || !bundle.demoBakedIn) {
      console.error('✗ Demo build verification failed: dist/ does not contain VITE_PUBLIC_DEMO_MODE=true.');
      process.exit(1);
    }
    const wr = inspectWranglerDemoConfig();
    if (!wr.demoEnvDemo || wr.demoEnvSquare !== 'sandbox') {
      console.error('✗ wrangler.jsonc env.demo must set PUBLIC_DEMO_MODE="true" and SQUARE_ENVIRONMENT="sandbox".');
      process.exit(1);
    }
    console.log('✓ Build guard verified: dist/ is an isolated art-of-matcha-demo portfolio bundle.');
    return;
  }

  console.error('Usage: node scripts/verify-build-mode.mjs --pre-standard | --expect standard | --expect demo');
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}

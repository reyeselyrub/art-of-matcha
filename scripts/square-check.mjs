#!/usr/bin/env node
/**
 * npm run square:check — asks the locally running Worker (npm run dev:api) to verify the Square
 * Sandbox credentials in .dev.vars. Read-only: lists locations, never creates payments.
 *
 * Reads DIAGNOSTICS_TOKEN from .dev.vars and sends it as a bearer token. Prints the result
 * without ever printing a credential. Set API_URL to check another host (default http://127.0.0.1:8787).
 */
import fs from 'node:fs';

const API = (process.env.API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');

function readDevVars() {
  if (!fs.existsSync('.dev.vars')) return null;
  const out = {};
  for (const line of fs.readFileSync('.dev.vars', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const vars = readDevVars();
if (!vars) {
  console.error('✗ No .dev.vars file. Copy .dev.vars.example to .dev.vars and fill in your Sandbox credentials.');
  process.exit(1);
}
const token = process.env.DIAGNOSTICS_TOKEN || vars.DIAGNOSTICS_TOKEN;
if (!token) {
  console.error('✗ DIAGNOSTICS_TOKEN is empty in .dev.vars — set it to a long random value and restart npm run dev:api.');
  process.exit(1);
}

let res;
try {
  res = await fetch(`${API}/api/dev/square`, { headers: { Authorization: `Bearer ${token}` } });
} catch {
  console.error(`✗ Could not reach ${API}. Start the backend first: npm run dev:api`);
  process.exit(1);
}
const body = await res.json().catch(() => null);
if (res.ok && body?.ok) {
  const l = body.square.location;
  console.log(`✓ Square ${body.square.environment} authenticated (${body.square.apiHost}, API ${body.square.apiVersion}, ${body.square.latencyMs} ms)`);
  console.log(`✓ Location verified: ${l.name ?? '(unnamed)'} · ${l.id} · ${l.status} · ${l.country ?? ''} ${l.currency ?? ''}`);
  process.exit(0);
}
console.error(`✗ Check failed (HTTP ${res.status})`);
console.error(JSON.stringify(body, null, 2));
process.exit(1);

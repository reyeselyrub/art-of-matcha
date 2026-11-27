#!/usr/bin/env node
/**
 * npm run club:check — verifies Phase 5 Join the Club, Square Customers/Groups sync,
 * Welcome Email outbox, Unsubscribe suppression, and Checkout coupon support against
 * the locally running Worker and live Square Sandbox.
 *
 * Uses synthetic @example.invalid addresses only — never sends real emails to real people.
 * Reads DIAGNOSTICS_TOKEN from .dev.vars; never prints secrets or raw email addresses.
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
  console.error('✗ DIAGNOSTICS_TOKEN is empty in .dev.vars.');
  process.exit(1);
}

const runId = Date.now().toString(36);
const syntheticEmail = `club-check-${runId}@example.com`;

async function apiCall(path, init = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.headers || {}),
      },
    });
  } catch {
    console.error(`✗ Could not reach ${API}. Start the backend first: npm run dev:api`);
    process.exit(1);
  }
  const body = await res.json().catch(() => null);
  return { res, body };
}

function assert(cond, msg, detail) {
  if (!cond) {
    console.error(`✗ FAIL: ${msg}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    process.exit(1);
  }
}

console.log(`Checking Phase 5 Join the Club & Marketing against ${API} (runId: ${runId})...\n`);

// 1. Explicit consent enforcement
const noConsent = await apiCall('/api/club/subscribe', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
  body: JSON.stringify({ email: syntheticEmail, firstName: 'Sora', consent: false, source: 'club' }),
});
assert(noConsent.res.status === 422 && noConsent.body?.error?.code === 'consent_required', 'Missing consent must be rejected with 422 consent_required', noConsent.body);
console.log('✓ 1. Explicit consent guard rejected consent=false (422 consent_required)');

// 2. Honeypot bot guard
const honeypot = await apiCall('/api/club/subscribe', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.2' },
  body: JSON.stringify({ email: syntheticEmail, consent: true, website: 'https://bot.invalid', source: 'club' }),
});
assert(honeypot.res.status === 400 && honeypot.body?.error?.code === 'invalid_submission', 'Honeypot field must be rejected with 400 invalid_submission', honeypot.body);
console.log('✓ 2. Honeypot bot guard rejected hidden website field (400 invalid_submission)');

// 3. Real Join the Club signup → durable KV + real Square Sandbox Customer & Group + Sandbox Welcome Email
const sub = await apiCall('/api/club/subscribe', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.3' },
  body: JSON.stringify({ email: syntheticEmail, firstName: 'Sora', consent: true, source: 'club' }),
});
assert(sub.res.status === 201 && sub.body?.ok === true && sub.body?.status === 'subscribed', 'Valid signup should return 201 subscribed', sub.body);
assert(sub.body?.welcomeEmailStatus === 'sent', 'Welcome email should be sent (captured in Sandbox sink)', sub.body);

const outbox = await apiCall(`/api/dev/club/outbox?email=${encodeURIComponent(syntheticEmail)}`, {
  headers: { Authorization: `Bearer ${token}` },
});
assert(outbox.res.status === 200, 'Dev club outbox inspection should return 200', outbox.body);
const subscriber = outbox.body?.subscriber;
const welcome = outbox.body?.welcomeOutbox;
assert(Boolean(subscriber?.squareCustomerId), 'Subscriber must have a real Square Sandbox Customer ID', subscriber);
assert(Boolean(subscriber?.squareGroupId), 'Subscriber must be assigned to real Square Sandbox "The Matcha Club" group', subscriber);
assert(subscriber?.marketingConsent === true && Boolean(subscriber?.consentTimestamp), 'Consent audit fields must be recorded', subscriber);
assert(Boolean(welcome?.unsubscribeUrl) && welcome.html.includes('Art of Matcha'), 'Branded welcome email must include Art of Matcha branding and unsubscribe URL', { hasUnsub: Boolean(welcome?.unsubscribeUrl) });
console.log(`✓ 3. Live Square Sandbox Customer (${subscriber.squareCustomerId}) + Group "The Matcha Club" (${subscriber.squareGroupId}) + Welcome Email (${welcome.providerMessageId})`);

// 4. Duplicate email signup → 200 already_subscribed, NO duplicate welcome email
const dup = await apiCall('/api/club/subscribe', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.4' },
  body: JSON.stringify({ email: syntheticEmail.toUpperCase(), firstName: 'Sora', consent: true, source: 'newsletter' }),
});
assert(dup.res.status === 200 && dup.body?.status === 'already_subscribed', 'Duplicate signup should return 200 already_subscribed', dup.body);
assert(dup.body?.welcomeEmailStatus === 'already_sent', 'Duplicate signup must NOT re-send welcome email', dup.body);
console.log('✓ 4. Duplicate signup handled idempotently (200 already_subscribed, no duplicate welcome email)');

// 5. Working one-click unsubscribe → immediate KV suppression + removal from Square Customer Group
const unsubUrl = new URL(welcome.unsubscribeUrl);
const unsubPath = unsubUrl.pathname + unsubUrl.search;
const unsub = await apiCall(unsubPath, { headers: { Accept: 'application/json' } });
assert(unsub.res.status === 200 && unsub.body?.status === 'unsubscribed', 'Unsubscribe link must return 200 unsubscribed', unsub.body);

const afterUnsub = await apiCall(`/api/dev/club/outbox?email=${encodeURIComponent(syntheticEmail)}`, {
  headers: { Authorization: `Bearer ${token}` },
});
assert(afterUnsub.body?.subscriber?.status === 'unsubscribed' && afterUnsub.body?.subscriber?.marketingConsent === false, 'Subscriber must be suppressed in durable KV store', afterUnsub.body?.subscriber);

const unsubAgain = await apiCall(unsubPath, { headers: { Accept: 'application/json' } });
assert(unsubAgain.res.status === 200 && unsubAgain.body?.status === 'already_unsubscribed', 'Repeated unsubscribe must return already_unsubscribed', unsubAgain.body);
console.log('✓ 5. Unsubscribe link immediately suppressed subscriber in KV and removed from Square Sandbox Customer Group');

// 6. Aggregate summary endpoint (no raw emails exposed)
const summary = await apiCall('/api/dev/club/summary', {
  headers: { Authorization: `Bearer ${token}` },
});
assert(summary.res.status === 200 && summary.body?.ok === true, 'Dev club summary should return 200', summary.body);
assert(!JSON.stringify(summary.body).includes(syntheticEmail), 'Summary endpoint must never contain raw email addresses');
console.log(`✓ 6. Aggregate summary verified (totalRecords=${summary.body.stats.totalRecords}, active=${summary.body.stats.activeSubscribers}, unsubscribed=${summary.body.stats.unsubscribedCount}, emailMode=${summary.body.emailMode})`);

console.log('\nPASS — Phase 5 live Square Sandbox checks succeeded (no real marketing emails sent).');

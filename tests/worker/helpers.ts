import type { Env } from '../../worker/env';
import { createWorker } from '../../worker/index';

/** Obviously fake test credentials (shaped like the real ones so validation passes). */
export const TEST_TOKEN = 'EAAAtest_sandbox_token_0123456789abcdef';
export const TEST_DIAG = 'diag-test-token-0123456789';
export const TEST_LOCATION = 'LTEST123456789';

export const devEnv = (over: Partial<Env> = {}): Env => ({
  ASSETS: { fetch: async () => new Response('<!doctype html><title>site</title>', { headers: { 'Content-Type': 'text/html' } }) },
  APP_ENV: 'development',
  SQUARE_ENVIRONMENT: 'sandbox',
  SQUARE_APPLICATION_ID: 'sandbox-sq0idb-TESTAPP',
  SQUARE_ACCESS_TOKEN: TEST_TOKEN,
  SQUARE_LOCATION_ID: TEST_LOCATION,
  DIAGNOSTICS_TOKEN: TEST_DIAG,
  ALLOWED_ORIGINS: 'http://localhost:5173',
  ...over,
});

export interface FakeCall {
  url: string;
  method: string;
  headers: Record<string, string>;
}

/** A stand-in for Square: records calls and replies with the given status/body (or throws). */
export function fakeSquare(reply: { status?: number; body?: unknown } | (() => never)) {
  const calls: FakeCall[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({ url: String(input), method: init?.method ?? 'GET', headers: Object.fromEntries(h.entries()) });
    if (typeof reply === 'function') reply();
    const r = reply as { status?: number; body?: unknown };
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

export function setup(opts: { fetch?: typeof fetch } = {}) {
  const logs: string[] = [];
  const worker = createWorker({ fetch: opts.fetch, logSink: (line) => logs.push(line) });
  const call = async (path: string, init: RequestInit = {}, env: Env = devEnv()) => {
    const res = await worker.fetch(new Request('https://aom.example' + path, init), env);
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { res, body, text };
  };
  return { worker, call, logs };
}

export const LOCATIONS_OK = {
  locations: [
    { id: 'LOTHER0000001', name: 'Other test location', status: 'ACTIVE', country: 'US', currency: 'USD' },
    { id: TEST_LOCATION, name: 'Default Test Account', status: 'ACTIVE', country: 'US', currency: 'USD', timezone: 'America/Chicago' },
  ],
};

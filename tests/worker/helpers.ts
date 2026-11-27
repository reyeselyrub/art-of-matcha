import type {
  DurableObjectNamespaceBinding,
  DurableObjectStateBinding,
  Env,
  KVNamespaceBinding,
} from '../../worker/env';
import { createWorker, ReservationLedgerDO } from '../../worker/index';

/** Obviously fake test credentials (shaped like the real ones so validation passes). */
export const TEST_TOKEN = 'EAAAtest_sandbox_token_0123456789abcdef';
export const TEST_DIAG = 'diag-test-token-0123456789';
export const TEST_STAFF_TOKEN = 'staff-test-token-0123456789abcdef';
export const TEST_LOCATION = 'LTEST123456789';
export const TEST_WEBHOOK_KEY = 'whsec_test_square_webhook_key_0123456789';

/**
 * Real SQLite-backed Durable Object namespace for Vitest using Node's built-in `node:sqlite`.
 * Executes real SQLite queries, indexes, UNIQUE constraints, BEGIN IMMEDIATE/COMMIT/ROLLBACK,
 * and strict single-threaded per-object serialization matching Cloudflare Durable Objects.
 */
export async function createSqliteDurableObjectNamespace(): Promise<DurableObjectNamespaceBinding> {
  const { DatabaseSync } = (globalThis as any).process.getBuiltinModule('node:sqlite') as {
    DatabaseSync: new (location: string) => {
      exec(sql: string): void;
      prepare(sql: string): {
        all(...params: unknown[]): Record<string, unknown>[];
        run(...params: unknown[]): unknown;
      };
    };
  };

  const instances = new Map<
    string,
    { instance: ReservationLedgerDO; queue: Promise<unknown> }
  >();

  return {
    idFromName(name: string) {
      return name;
    },
    get(id: unknown) {
      const key = String(id);
      let entry = instances.get(key);
      if (!entry) {
        const db = new DatabaseSync(':memory:');
        const state: DurableObjectStateBinding = {
          storage: {
            sql: {
              exec(query: string, ...bindings: unknown[]) {
                const trimmed = query.trim().toUpperCase();
                const stmt = db.prepare(query);
                if (trimmed.startsWith('SELECT') || trimmed.includes('RETURNING')) {
                  const rows = stmt.all(...bindings);
                  return {
                    toArray: () => rows,
                    one: () => {
                      if (rows.length !== 1) throw new Error(`Expected 1 row, got ${rows.length}`);
                      return rows[0];
                    },
                  };
                }
                stmt.run(...bindings);
                return {
                  toArray: () => [],
                  one: () => {
                    throw new Error('No rows returned');
                  },
                };
              },
            },
            transactionSync<T>(closure: () => T): T {
              db.exec('BEGIN IMMEDIATE');
              try {
                const res = closure();
                db.exec('COMMIT');
                return res;
              } catch (err) {
                try {
                  db.exec('ROLLBACK');
                } catch {
                  /* ignore rollback error */
                }
                throw err;
              }
            },
          },
          async blockConcurrencyWhile<T>(cb: () => Promise<T>): Promise<T> {
            return cb();
          },
        };
        entry = {
          instance: new ReservationLedgerDO(state),
          queue: Promise.resolve(),
        };
        instances.set(key, entry);
      }

      const target = entry;
      return {
        fetch(input: Request | string | URL, init?: RequestInit): Promise<Response> {
          const req = input instanceof Request ? input : new Request(String(input), init);
          // Strict per-DO single-threaded request serialization (matches Cloudflare DO actor model)
          const next = target.queue.then(() => target.instance.fetch(req));
          target.queue = next.catch(() => undefined);
          return next;
        },
      };
    },
  };
}

export function fakeKvNamespace(initial: Record<string, string> = {}): KVNamespaceBinding & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    async get(key: string) {
      return map.get(key) ?? null;
    },
    async put(key: string, value: string) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
  };
}

export const devEnv = (over: Partial<Env> = {}): Env => ({
  ASSETS: { fetch: async () => new Response('<!doctype html><title>site</title>', { headers: { 'Content-Type': 'text/html' } }) },
  CHECKOUT_STORE: fakeKvNamespace(),
  APP_ENV: 'development',
  SQUARE_ENVIRONMENT: 'sandbox',
  SQUARE_APPLICATION_ID: 'sandbox-sq0idb-TESTAPP',
  SQUARE_ACCESS_TOKEN: TEST_TOKEN,
  SQUARE_LOCATION_ID: TEST_LOCATION,
  DIAGNOSTICS_TOKEN: TEST_DIAG,
  SQUARE_WEBHOOK_SIGNATURE_KEY: TEST_WEBHOOK_KEY,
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

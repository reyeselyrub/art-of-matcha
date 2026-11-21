/**
 * Minimal server-side Square API client (REST over fetch — no SDK, no Node built-ins, so it runs
 * natively in Workers and in tests).
 *
 * - Base URLs and versioning: https://developer.squareup.com/docs/devtools/sandbox/overview
 *   and https://developer.squareup.com/docs/build-basics/versioning-overview
 * - The access token is held privately and only ever placed in the Authorization header of
 *   requests to Square. It is never logged or included in errors.
 *
 * Add endpoint methods here as features land (Catalog, Orders, Checkout/Payment Links, …).
 */

import type { SquareEnvironment } from '../env';

export const SQUARE_BASE_URLS: Record<SquareEnvironment, string> = {
  sandbox: 'https://connect.squareupsandbox.com',
  production: 'https://connect.squareup.com',
};

/** Pinned API version (Square-Version header). Upgrade deliberately after reading the changelog. */
export const SQUARE_API_VERSION = '2026-11-18';

const DEFAULT_TIMEOUT_MS = 10_000;

export interface SquareErrorDetail {
  category?: string;
  code?: string;
  detail?: string;
  field?: string;
}

/** Square answered with a non-2xx status. */
export class SquareApiError extends Error {
  constructor(
    readonly status: number,
    readonly errors: SquareErrorDetail[],
  ) {
    super(`Square API responded ${status}${errors[0]?.code ? ` (${errors[0].code})` : ''}`);
    this.name = 'SquareApiError';
  }
  get code(): string | undefined {
    return this.errors[0]?.code;
  }
  get isAuthError(): boolean {
    return this.status === 401 || this.errors.some((e) => e.category === 'AUTHENTICATION_ERROR');
  }
}

/** Square could not be reached (DNS, TLS, timeout, connection reset). */
export class SquareNetworkError extends Error {
  constructor(readonly reason: 'timeout' | 'network') {
    super(reason === 'timeout' ? 'Square API request timed out' : 'Could not reach the Square API');
    this.name = 'SquareNetworkError';
  }
}

export interface SquareLocation {
  id: string;
  name?: string;
  status?: 'ACTIVE' | 'INACTIVE' | string;
  country?: string;
  currency?: string;
  timezone?: string;
  capabilities?: string[];
}

export interface SquareClientOptions {
  environment: SquareEnvironment;
  accessToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiVersion?: string;
}

export class SquareClient {
  readonly environment: SquareEnvironment;
  readonly baseUrl: string;
  readonly apiVersion: string;
  readonly #accessToken: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(opts: SquareClientOptions) {
    this.environment = opts.environment;
    this.baseUrl = SQUARE_BASE_URLS[opts.environment];
    this.apiVersion = opts.apiVersion ?? SQUARE_API_VERSION;
    this.#accessToken = opts.accessToken;
    this.#fetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Low-level request. `path` must start with "/v2/". */
  async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    if (!path.startsWith('/v2/')) throw new Error('Square path must start with /v2/');
    let res: Response;
    try {
      res = await this.#fetch(this.baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.#accessToken}`,
          'Square-Version': this.apiVersion,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (e) {
      const name = (e as { name?: string } | null)?.name;
      throw new SquareNetworkError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
    }
    let data: unknown = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      const errors = Array.isArray((data as { errors?: unknown })?.errors) ? ((data as { errors: SquareErrorDetail[] }).errors) : [];
      throw new SquareApiError(res.status, errors);
    }
    return (data ?? {}) as T;
  }

  /** ListLocations — GET /v2/locations (needs MERCHANT_PROFILE_READ). */
  async listLocations(): Promise<SquareLocation[]> {
    const data = await this.request<{ locations?: SquareLocation[] }>('GET', '/v2/locations');
    return Array.isArray(data.locations) ? data.locations : [];
  }

  /** RetrieveLocation — GET /v2/locations/{id}. */
  async retrieveLocation(id: string): Promise<SquareLocation> {
    const data = await this.request<{ location: SquareLocation }>('GET', `/v2/locations/${encodeURIComponent(id)}`);
    return data.location;
  }
}

/**
 * Worker bindings and configuration.
 *
 * Non-secret settings live in `wrangler.jsonc` ("vars"); credentials are Worker secrets in
 * Cloudflare and `.dev.vars` locally (git-ignored). Everything is validated here once per
 * request so routes work with a typed, checked `AppConfig` instead of raw strings.
 *
 * Validation messages only ever name the variable — never its value.
 */

/** The static-assets binding (`assets.binding` in wrangler.jsonc). */
export interface AssetsBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  ASSETS: AssetsBinding;
  /** "development" | "production" — anything else is treated as production (fail safe). */
  APP_ENV?: string;
  /** Comma-separated list of extra origins allowed to call the API (same-origin is always allowed). */
  ALLOWED_ORIGINS?: string;
  SQUARE_ENVIRONMENT?: string;
  SQUARE_APPLICATION_ID?: string;
  /** Secret. Never sent to the browser, never logged, never returned. */
  SQUARE_ACCESS_TOKEN?: string;
  SQUARE_LOCATION_ID?: string;
  /** Secret. Bearer token protecting the development-only diagnostics endpoint. */
  DIAGNOSTICS_TOKEN?: string;
}

export type AppEnvironment = 'development' | 'production';
export type SquareEnvironment = 'sandbox' | 'production';

export interface ConfigIssue {
  /** Variable name, e.g. "SQUARE_ACCESS_TOKEN". */
  key: string;
  problem: 'missing' | 'invalid' | 'not_allowed';
  /** Plain-language explanation. Never contains the value. */
  message: string;
}

export interface SquareConfig {
  environment: SquareEnvironment;
  applicationId?: string;
  accessToken?: string;
  locationId?: string;
}

export interface AppConfig {
  appEnv: AppEnvironment;
  allowedOrigins: string[];
  square: SquareConfig;
  diagnosticsToken?: string;
  /** Problems that block Square features (empty = fully configured). */
  issues: ConfigIssue[];
}

const clean = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t : undefined;
};

export const SQUARE_KEYS = ['SQUARE_APPLICATION_ID', 'SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID'] as const;

export function parseOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const p = part.trim();
    if (!p) continue;
    try {
      const u = new URL(p);
      if (u.protocol === 'https:' || u.protocol === 'http:') out.push(u.origin);
    } catch {
      /* ignore malformed entries */
    }
  }
  return [...new Set(out)];
}

export function loadConfig(env: Partial<Env>): AppConfig {
  const issues: ConfigIssue[] = [];
  const appEnv: AppEnvironment = clean(env.APP_ENV) === 'development' ? 'development' : 'production';

  const rawSquareEnv = clean(env.SQUARE_ENVIRONMENT);
  let squareEnv: SquareEnvironment = appEnv === 'development' ? 'sandbox' : 'production';
  if (rawSquareEnv === 'sandbox' || rawSquareEnv === 'production') squareEnv = rawSquareEnv;
  else if (rawSquareEnv) issues.push({ key: 'SQUARE_ENVIRONMENT', problem: 'invalid', message: 'Must be "sandbox" or "production".' });
  else issues.push({ key: 'SQUARE_ENVIRONMENT', problem: 'missing', message: 'Set to "sandbox" for development.' });

  // Development must never talk to a live Square account; production must never run on test credentials.
  if (appEnv === 'development' && squareEnv === 'production')
    issues.push({ key: 'SQUARE_ENVIRONMENT', problem: 'not_allowed', message: 'Development builds may only use the Square Sandbox.' });
  if (appEnv === 'production' && squareEnv === 'sandbox')
    issues.push({ key: 'SQUARE_ENVIRONMENT', problem: 'not_allowed', message: 'Production must use the client’s live Square account, not the Sandbox.' });

  const applicationId = clean(env.SQUARE_APPLICATION_ID);
  const accessToken = clean(env.SQUARE_ACCESS_TOKEN);
  const locationId = clean(env.SQUARE_LOCATION_ID);

  if (!applicationId) issues.push({ key: 'SQUARE_APPLICATION_ID', problem: 'missing', message: 'Copy it from the Square Developer Console → Credentials.' });
  else if (squareEnv === 'sandbox' && !applicationId.startsWith('sandbox-'))
    issues.push({ key: 'SQUARE_APPLICATION_ID', problem: 'invalid', message: 'This is not a Sandbox application ID (Sandbox IDs start with "sandbox-"). Production credentials are not allowed here.' });
  else if (squareEnv === 'production' && applicationId.startsWith('sandbox-'))
    issues.push({ key: 'SQUARE_APPLICATION_ID', problem: 'invalid', message: 'This is a Sandbox application ID; production needs the live one.' });

  if (!accessToken) issues.push({ key: 'SQUARE_ACCESS_TOKEN', problem: 'missing', message: 'Add it as a secret (.dev.vars locally, "wrangler secret put" when deployed).' });
  else if (accessToken.length < 20 || /\s/.test(accessToken))
    issues.push({ key: 'SQUARE_ACCESS_TOKEN', problem: 'invalid', message: 'Does not look like a Square access token (check for a partial copy or spaces).' });

  if (!locationId) issues.push({ key: 'SQUARE_LOCATION_ID', problem: 'missing', message: 'Copy it from the Square Developer Console → Locations.' });
  else if (!/^[A-Za-z0-9]{4,64}$/.test(locationId))
    issues.push({ key: 'SQUARE_LOCATION_ID', problem: 'invalid', message: 'Location IDs contain only letters and numbers.' });

  return {
    appEnv,
    allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS),
    square: { environment: squareEnv, applicationId, accessToken, locationId },
    diagnosticsToken: clean(env.DIAGNOSTICS_TOKEN),
    issues,
  };
}

/** True when the Square client can be used (all credentials present and valid for this environment). */
export const squareReady = (c: AppConfig) => c.issues.length === 0;

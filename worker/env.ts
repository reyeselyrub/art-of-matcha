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

/** Subset of Cloudflare Workers KVNamespace used for durable checkout, idempotency, and webhook storage. */
export interface KVNamespaceBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Subset of Cloudflare Workers SQLite Durable Object storage API (new_sqlite_classes). */
export interface SqlStorageCursorBinding {
  toArray(): Record<string, unknown>[];
  one(): Record<string, unknown>;
}

export interface SqlStorageBinding {
  exec(query: string, ...bindings: unknown[]): SqlStorageCursorBinding;
}

export interface DurableObjectStorageBinding {
  sql: SqlStorageBinding;
  transactionSync<T>(closure: () => T): T;
}

export interface DurableObjectStateBinding {
  storage: DurableObjectStorageBinding;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

export interface DurableObjectStubBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceBinding {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubBinding;
}

export interface Env {
  ASSETS: AssetsBinding;
  /** Durable key-value store for checkout sessions, idempotency keys, and processed webhooks. */
  CHECKOUT_STORE?: KVNamespaceBinding;
  /** SQLite-backed Durable Object namespace for atomic per-location table reservations (Phase 6). */
  RESERVATION_LEDGER?: DurableObjectNamespaceBinding;
  /** "development" | "production" — anything else is treated as production (fail safe). */
  APP_ENV?: string;
  /** When "true", serves the isolated stateless public portfolio demo with zero external API writes or secrets. */
  PUBLIC_DEMO_MODE?: string;
  /** Comma-separated list of extra origins allowed to call the API (same-origin is always allowed). */
  ALLOWED_ORIGINS?: string;
  SQUARE_ENVIRONMENT?: string;
  SQUARE_APPLICATION_ID?: string;
  /** Secret. Never sent to the browser, never logged, never returned. */
  SQUARE_ACCESS_TOKEN?: string;
  SQUARE_LOCATION_ID?: string;
  /** Secret. Bearer token protecting the development-only diagnostics endpoint. */
  DIAGNOSTICS_TOKEN?: string;
  /** Secret (Phase 6). Bearer token authenticating café staff/owner reservation management endpoints. */
  STAFF_API_TOKEN?: string;
  /** Optional (Phase 6): "custom_do" (default) | "external_provider" | "disabled". */
  RESERVATIONS_MODE?: string;
  /** Optional (Phase 6): Owner-approved JSON location/table/provider config overriding dev placeholders. */
  RESERVATION_POLICIES_JSON?: string;
  /** Optional (Phase 7): Owner-approved JSON café addresses, Place IDs, hours & contact info. */
  CAFE_LOCATIONS_JSON?: string;
  /** Optional (Phase 7): Owner-approved JSON business contact info (support email, phone, social URLs). */
  CAFE_CONTACT_JSON?: string;
  /** Cloudflare Access team domain (e.g. "artofmatcha.cloudflareaccess.com") for /staff JWT auth. */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access Application Audience (AUD) tag for /staff JWT auth. */
  CF_ACCESS_AUD?: string;
  /** Comma-separated allowlist of café Owner emails granted administrative staff permissions. */
  STAFF_OWNER_EMAILS?: string;
  /** Comma-separated allowlist of Café Manager emails. */
  STAFF_MANAGER_EMAILS?: string;
  /** Comma-separated allowlist of Shift Lead emails. */
  STAFF_SHIFT_LEAD_EMAILS?: string;
  /** Comma-separated allowlist of café Host emails granted daily host-stand permissions. */
  STAFF_HOST_EMAILS?: string;
  /** Comma-separated allowlist of Barista emails (pickup fulfillment & read-only schedule). */
  STAFF_BARISTA_EMAILS?: string;
  /** Secret (Phase 3). Square webhook signature key for x-square-hmacsha256-signature verification. */
  SQUARE_WEBHOOK_SIGNATURE_KEY?: string;
  /** Exact configured notification URL registered in Square Developer Console for webhook signature verification. */
  SQUARE_WEBHOOK_NOTIFICATION_URL?: string;
  /** Secret (Phase 4). Resend API key ("re_...") for transactional customer emails. */
  RESEND_API_KEY?: string;
  /** Sender identity, e.g. "Art of Matcha <orders@your-cafe-domain.example>". */
  EMAIL_FROM?: string;
  /** Café contact / reply-to email address, e.g. "hello@your-cafe-domain.example". */
  EMAIL_REPLY_TO?: string;
  /** "sandbox_sink" (default in dev/sandbox) | "resend" | "disabled". */
  EMAIL_MODE?: string;
  /** Optional (Phase 5). Resend Audience ID for syncing opted-in Matcha Club subscribers. */
  RESEND_AUDIENCE_ID?: string;
  /** Optional secret (Phase 5). Cloudflare Turnstile secret key for bot protection on signup forms. */
  TURNSTILE_SECRET_KEY?: string;
  /** U.S. CAN-SPAM physical postal address displayed in marketing email footers. */
  CAFE_MAILING_ADDRESS?: string;
}

export type AppEnvironment = 'development' | 'production';
export type SquareEnvironment = 'sandbox' | 'production';
export type EmailDeliveryMode = 'sandbox_sink' | 'resend' | 'disabled';
export type ReservationsMode = 'custom_do' | 'external_provider' | 'disabled';

export interface ReservationsConfig {
  mode: ReservationsMode;
  policiesJson?: string;
  staffApiToken?: string;
}

export interface StaffAuthConfig {
  /** Normalized Cloudflare Access team hostname, e.g. "artofmatcha.cloudflareaccess.com". */
  teamDomain?: string;
  /** Expected JWT `iss` claim, e.g. "https://artofmatcha.cloudflareaccess.com". */
  issuer?: string;
  /** JWKS endpoint: "https://<teamDomain>/cdn-cgi/access/certs". */
  certsUrl?: string;
  /** Expected Cloudflare Access Application Audience (AUD) tag. */
  aud?: string;
  /** Normalized lowercase email allowlist for Owner role. */
  ownerEmails: string[];
  /** Normalized lowercase email allowlist for Café Manager role. */
  managerEmails: string[];
  /** Normalized lowercase email allowlist for Shift Lead role. */
  shiftLeadEmails: string[];
  /** Normalized lowercase email allowlist for Host role. */
  hostEmails: string[];
  /** Normalized lowercase email allowlist for Barista role. */
  baristaEmails: string[];
  /** True when Cloudflare Access team domain + AUD are both configured. */
  accessConfigured: boolean;
}

export interface EmailConfig {
  mode: EmailDeliveryMode;
  resendApiKey?: string;
  resendAudienceId?: string;
  from: string;
  replyTo: string;
  mailingAddress: string;
  mailingAddressApproved: boolean;
}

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
  webhookSignatureKey?: string;
  webhookNotificationUrl?: string;
}

export interface AppConfig {
  appEnv: AppEnvironment;
  /** True when serving the isolated stateless public portfolio demo (no Square/Resend/KV/DO writes or secrets). */
  publicDemoMode: boolean;
  allowedOrigins: string[];
  square: SquareConfig;
  email: EmailConfig;
  reservations: ReservationsConfig;
  staffAuth: StaffAuthConfig;
  locationsJson?: string;
  contactJson?: string;
  turnstileSecretKey?: string;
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

export function parseEmailList(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const e = part.trim().toLowerCase();
    if (e && e.includes('@')) out.push(e);
  }
  return [...new Set(out)];
}

export function normalizeAccessTeamDomain(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;
  cleaned = cleaned.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  // Only allow valid hostnames (letters, numbers, hyphens, dots)
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned)) return undefined;
  return cleaned;
}

export function loadConfig(env: Partial<Env>): AppConfig {
  const issues: ConfigIssue[] = [];
  const rawDemoFlag = clean(env.PUBLIC_DEMO_MODE)?.toLowerCase() === 'true';
  const rawSquareEnvPre = clean(env.SQUARE_ENVIRONMENT)?.toLowerCase();
  // Production fail-closed guard: never allow PUBLIC_DEMO_MODE to hijack a live Square production Worker.
  const demoBlockedByLiveSquare = rawDemoFlag && rawSquareEnvPre === 'production';
  if (demoBlockedByLiveSquare) {
    issues.push({
      key: 'PUBLIC_DEMO_MODE',
      problem: 'not_allowed',
      message: 'PUBLIC_DEMO_MODE cannot be enabled when SQUARE_ENVIRONMENT is "production".',
    });
  }
  const publicDemoMode = rawDemoFlag && !demoBlockedByLiveSquare;
  const appEnv: AppEnvironment = publicDemoMode
    ? 'production'
    : clean(env.APP_ENV) === 'development'
      ? 'development'
      : 'production';

  if (publicDemoMode) {
    return {
      appEnv: 'production',
      publicDemoMode: true,
      allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS),
      square: {
        environment: 'sandbox',
      },
      email: {
        mode: 'disabled',
        from: 'Art of Matcha (Portfolio Demo) <noreply@artofmatcha.example>',
        replyTo: 'hello@artofmatcha.example',
        mailingAddress: 'Art of Matcha Café (Fictional Portfolio Demonstration — Dallas, TX)',
        mailingAddressApproved: false,
      },
      reservations: {
        mode: 'custom_do',
      },
      staffAuth: {
        ownerEmails: [],
        managerEmails: [],
        shiftLeadEmails: [],
        hostEmails: [],
        baristaEmails: [],
        accessConfigured: false,
      },
      locationsJson: undefined,
      contactJson: undefined,
      turnstileSecretKey: undefined,
      diagnosticsToken: undefined,
      issues: [],
    };
  }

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
  const webhookSignatureKey = clean(env.SQUARE_WEBHOOK_SIGNATURE_KEY);
  const webhookNotificationUrl = clean(env.SQUARE_WEBHOOK_NOTIFICATION_URL);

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

  if (webhookSignatureKey && (webhookSignatureKey.length < 16 || /\s/.test(webhookSignatureKey)))
    issues.push({ key: 'SQUARE_WEBHOOK_SIGNATURE_KEY', problem: 'invalid', message: 'Does not look like a valid Square webhook signature key.' });

  if (webhookNotificationUrl) {
    try {
      const u = new URL(webhookNotificationUrl);
      if (u.protocol !== 'https:' && !(appEnv === 'development' && u.protocol === 'http:')) {
        issues.push({ key: 'SQUARE_WEBHOOK_NOTIFICATION_URL', problem: 'invalid', message: 'Webhook notification URL must use HTTPS.' });
      }
    } catch {
      issues.push({ key: 'SQUARE_WEBHOOK_NOTIFICATION_URL', problem: 'invalid', message: 'Must be a valid full URL.' });
    }
  }

  const rawEmailMode = clean(env.EMAIL_MODE);
  const resendApiKey = clean(env.RESEND_API_KEY);
  let emailMode: EmailDeliveryMode =
    rawEmailMode === 'resend' || rawEmailMode === 'sandbox_sink' || rawEmailMode === 'disabled'
      ? rawEmailMode
      : squareEnv === 'sandbox'
        ? 'sandbox_sink'
        : resendApiKey
          ? 'resend'
          : 'disabled';

  if (emailMode === 'resend' && !resendApiKey) {
    issues.push({
      key: 'RESEND_API_KEY',
      problem: 'missing',
      message: 'RESEND_API_KEY is required when EMAIL_MODE is "resend".',
    });
  } else if (resendApiKey && (resendApiKey.length < 10 || /\s/.test(resendApiKey))) {
    issues.push({
      key: 'RESEND_API_KEY',
      problem: 'invalid',
      message: 'Does not look like a valid Resend API key.',
    });
  }

  const emailFrom =
    clean(env.EMAIL_FROM) ??
    (squareEnv === 'sandbox'
      ? 'Art of Matcha (Sandbox) <onboarding@resend.dev>'
      : 'Art of Matcha <orders@artofmatcha.example>');
  const emailReplyTo = clean(env.EMAIL_REPLY_TO) ?? 'hello@artofmatcha.example';
  const configuredAddress = clean(env.CAFE_MAILING_ADDRESS);
  const mailingAddress =
    configuredAddress ??
    'Art of Matcha Café · Business Mailing Address Pending Owner Approval (Sandbox Placeholder)';

  const rawResMode = clean(env.RESERVATIONS_MODE);
  const reservationsMode: ReservationsMode =
    rawResMode === 'custom_do' || rawResMode === 'external_provider' || rawResMode === 'disabled'
      ? rawResMode
      : 'custom_do';

  const accessTeamDomain = normalizeAccessTeamDomain(clean(env.CF_ACCESS_TEAM_DOMAIN));
  const accessAud = clean(env.CF_ACCESS_AUD);
  const accessIssuer = accessTeamDomain ? `https://${accessTeamDomain}` : undefined;
  const accessCertsUrl = accessIssuer ? `${accessIssuer}/cdn-cgi/access/certs` : undefined;
  const ownerEmails = parseEmailList(env.STAFF_OWNER_EMAILS);
  const managerEmails = parseEmailList(env.STAFF_MANAGER_EMAILS);
  const shiftLeadEmails = parseEmailList(env.STAFF_SHIFT_LEAD_EMAILS);
  const hostEmails = parseEmailList(env.STAFF_HOST_EMAILS);
  const baristaEmails = parseEmailList(env.STAFF_BARISTA_EMAILS);

  return {
    appEnv,
    publicDemoMode: false,
    allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS),
    square: {
      environment: squareEnv,
      applicationId,
      accessToken,
      locationId,
      webhookSignatureKey,
      webhookNotificationUrl,
    },
    email: {
      mode: emailMode,
      resendApiKey,
      resendAudienceId: clean(env.RESEND_AUDIENCE_ID),
      from: emailFrom,
      replyTo: emailReplyTo,
      mailingAddress,
      mailingAddressApproved: Boolean(configuredAddress),
    },
    reservations: {
      mode: reservationsMode,
      policiesJson: clean(env.RESERVATION_POLICIES_JSON),
      staffApiToken: clean(env.STAFF_API_TOKEN),
    },
    staffAuth: {
      teamDomain: accessTeamDomain,
      issuer: accessIssuer,
      certsUrl: accessCertsUrl,
      aud: accessAud,
      ownerEmails,
      managerEmails,
      shiftLeadEmails,
      hostEmails,
      baristaEmails,
      accessConfigured: Boolean(accessTeamDomain && accessAud),
    },
    locationsJson: clean(env.CAFE_LOCATIONS_JSON),
    contactJson: clean(env.CAFE_CONTACT_JSON),
    turnstileSecretKey: clean(env.TURNSTILE_SECRET_KEY),
    diagnosticsToken: clean(env.DIAGNOSTICS_TOKEN),
    issues,
  };
}

/** True when the Square client can be used (all credentials present and valid for this environment). */
export const squareReady = (c: AppConfig) => !c.publicDemoMode && c.issues.length === 0;

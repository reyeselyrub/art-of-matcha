/**
 * Cloudflare Access JWT Verification & Least-Privilege Staff RBAC (Production Preparation 1).
 *
 * Security model:
 *   1. Production browser & employee authentication uses Cloudflare Access Zero Trust:
 *      - Employees authenticate individually (Google Workspace / Email OTP) at the Cloudflare edge.
 *      - Cloudflare attaches an RS256-signed JWT in `Cf-Access-Jwt-Assertion` (and `CF_Authorization` cookie).
 *      - This module cryptographically verifies the RS256 signature against Cloudflare's JWKS
 *        (`https://<teamDomain>/cdn-cgi/access/certs`), plus exact `iss`, `aud`, `exp`, and `nbf`.
 *   2. Zero backend secrets (`STAFF_API_TOKEN`, etc.) are ever sent to or stored in frontend JS.
 *   3. Least-privilege RBAC maps verified employee email → `'owner'` or `'host'` via server-side
 *      allowlists (`STAFF_OWNER_EMAILS`, `STAFF_HOST_EMAILS`). Unlisted emails fail closed (`403`).
 *   4. In `APP_ENV=development` ONLY, an HttpOnly HMAC-signed local preview cookie (`aom_dev_staff`)
 *      lets developers test both `owner` and `host` UI views locally without any secrets in JS.
 *      That cookie path is completely disabled when `APP_ENV !== 'development'`.
 */

import type { AppConfig } from '../env';
import { timingSafeEqual } from '../http/devGuard';
import { ApiError } from '../http/errors';
import type { RequestContext } from '../http/router';

export type StaffRole = 'owner' | 'manager' | 'shift_lead' | 'host' | 'barista';

export interface SimulatedStaffMember {
  name: string;
  role: StaffRole;
  roleLabel: string;
  email: string;
  responsibilities: string;
}

/**
 * Fictional staff roster from Art of Matcha Business Requirements v1.0.
 * Uses RFC 2606 non-routable `@artofmatcha.example` emails — never real accounts.
 * Used strictly in local development preview mode (`APP_ENV === 'development'`).
 */
export const SIMULATED_STAFF_ROSTER: readonly SimulatedStaffMember[] = [
  {
    name: 'Sophia Bennett',
    role: 'owner',
    roleLabel: 'Owner',
    email: 'sophia.bennett@artofmatcha.example',
    responsibilities: 'Full administrative access (tables, hours, blocked dates, exports, audit log)',
  },
  {
    name: 'Emma Collins',
    role: 'manager',
    roleLabel: 'Café Manager',
    email: 'emma.collins@artofmatcha.example',
    responsibilities: 'Orders, reservations, blocked dates, and operational audit review',
  },
  {
    name: 'Lucas Carter',
    role: 'shift_lead',
    roleLabel: 'Shift Lead',
    email: 'lucas.carter@artofmatcha.example',
    responsibilities: 'Orders and daily reservation status management',
  },
  {
    name: 'Mia Parker',
    role: 'host',
    roleLabel: 'Host',
    email: 'mia.parker@artofmatcha.example',
    responsibilities: 'View reservations, seat guests, mark no-shows, and complete bookings',
  },
  {
    name: 'Noah Wilson',
    role: 'barista',
    roleLabel: 'Barista',
    email: 'noah.wilson@artofmatcha.example',
    responsibilities: 'Order preparation & pickup fulfillment (read-only reservation schedule)',
  },
];

export type StaffPermission =
  | 'viewReservations'
  | 'updateReservationStatus'
  | 'manageBlockedDates'
  | 'manageSettings'
  | 'exportData'
  | 'viewAuditLog'
  | 'viewOrders'
  | 'updateOrderStatus'
  | 'issueRefund'
  | 'viewSales'
  | 'manageCatalog'
  | 'viewEmails';

export type StaffPermissionMap = Record<StaffPermission, boolean>;

export interface AuthenticatedStaffActor {
  name?: string;
  email: string;
  role: StaffRole;
  authMethod: 'cloudflare_access' | 'dev_preview_cookie' | 'service_token';
  permissions: StaffPermissionMap;
}

const ROLE_PERMISSIONS: Record<StaffRole, StaffPermissionMap> = {
  barista: {
    viewReservations: true,
    updateReservationStatus: false,
    manageBlockedDates: false,
    manageSettings: false,
    exportData: false,
    viewAuditLog: false,
    viewOrders: true,
    updateOrderStatus: true,
    issueRefund: false,
    viewSales: false,
    manageCatalog: false,
    viewEmails: false,
  },
  host: {
    viewReservations: true,
    updateReservationStatus: true,
    manageBlockedDates: false,
    manageSettings: false,
    exportData: false,
    viewAuditLog: false,
    viewOrders: true,
    updateOrderStatus: false,
    issueRefund: false,
    viewSales: false,
    manageCatalog: false,
    viewEmails: false,
  },
  shift_lead: {
    viewReservations: true,
    updateReservationStatus: true,
    manageBlockedDates: false,
    manageSettings: false,
    exportData: false,
    viewAuditLog: false,
    viewOrders: true,
    updateOrderStatus: true,
    issueRefund: false,
    viewSales: false,
    manageCatalog: false,
    viewEmails: false,
  },
  manager: {
    viewReservations: true,
    updateReservationStatus: true,
    manageBlockedDates: true,
    manageSettings: false,
    exportData: false,
    viewAuditLog: true,
    viewOrders: true,
    updateOrderStatus: true,
    issueRefund: true,
    viewSales: true,
    manageCatalog: true,
    viewEmails: true,
  },
  owner: {
    viewReservations: true,
    updateReservationStatus: true,
    manageBlockedDates: true,
    manageSettings: true,
    exportData: true,
    viewAuditLog: true,
    viewOrders: true,
    updateOrderStatus: true,
    issueRefund: true,
    viewSales: true,
    manageCatalog: true,
    viewEmails: true,
  },
};

export const VALID_STAFF_ROLES: readonly StaffRole[] = [
  'owner',
  'manager',
  'shift_lead',
  'host',
  'barista',
];

export function permissionsForRole(role: StaffRole): StaffPermissionMap {
  return { ...ROLE_PERMISSIONS[role] };
}

const CLOCK_SKEW_SECONDS = 30;
const JWKS_CACHE_TTL_MS = 5 * 60_000;
export const DEV_STAFF_COOKIE_NAME = 'aom_dev_staff';

interface CachedJwks {
  fetchedAt: number;
  keysByKid: Map<string, CryptoKey>;
}

const jwksCache = new Map<string, CachedJwks>();

export function clearAccessJwksCache(): void {
  jwksCache.clear();
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function base64UrlToJson<T>(segment: string): T {
  const bytes = base64UrlToBytes(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function parseCookies(cookieHeader: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

export function extractCloudflareAccessJwt(request: Request): string | undefined {
  const header = request.headers.get('Cf-Access-Jwt-Assertion')?.trim();
  if (header) return header;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const cookieJwt = cookies.get('CF_Authorization')?.trim();
  return cookieJwt || undefined;
}

interface JwkEntry extends JsonWebKey {
  kid?: string;
  kty?: string;
  alg?: string;
}

async function fetchAccessKeys(
  certsUrl: string,
  fetchFn: typeof fetch,
  forceRefresh = false,
): Promise<Map<string, CryptoKey>> {
  const now = Date.now();
  const cached = jwksCache.get(certsUrl);
  if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keysByKid;
  }

  let res: Response;
  try {
    res = await fetchFn(certsUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new ApiError(
      503,
      'access_jwks_unavailable',
      'Unable to reach Cloudflare Access signing certificates.',
    );
  }
  if (!res.ok) {
    throw new ApiError(
      503,
      'access_jwks_unavailable',
      'Cloudflare Access signing certificates endpoint returned an error.',
    );
  }

  const data = (await res.json().catch(() => null)) as { keys?: JwkEntry[] } | null;
  if (!data || !Array.isArray(data.keys) || data.keys.length === 0) {
    throw new ApiError(
      503,
      'access_jwks_invalid',
      'Cloudflare Access signing certificates response contained no keys.',
    );
  }

  const keysByKid = new Map<string, CryptoKey>();
  for (const jwk of data.keys) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    try {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      keysByKid.set(jwk.kid, key);
    } catch {
      /* skip unsupported key entry */
    }
  }

  jwksCache.set(certsUrl, { fetchedAt: now, keysByKid });
  return keysByKid;
}

export interface VerifiedAccessClaims {
  email: string;
  iss: string;
  aud: string[];
  exp: number;
  sub?: string;
}

/**
 * Cryptographically verifies a Cloudflare Access RS256 JWT (header, signature, iss, aud, exp, nbf, email).
 */
export async function verifyCloudflareAccessJwt(opts: {
  jwt: string;
  issuer: string;
  certsUrl: string;
  expectedAud: string;
  fetch: typeof fetch;
  nowMs?: number;
}): Promise<VerifiedAccessClaims> {
  const parts = opts.jwt.trim().split('.');
  if (parts.length !== 3) {
    throw new ApiError(401, 'invalid_access_jwt', 'Malformed Cloudflare Access JWT.');
  }
  const [headerB64, payloadB64, sigB64] = parts;

  let header: { alg?: unknown; kid?: unknown };
  let payload: {
    iss?: unknown;
    aud?: unknown;
    exp?: unknown;
    nbf?: unknown;
    email?: unknown;
    sub?: unknown;
  };
  try {
    header = base64UrlToJson(headerB64);
    payload = base64UrlToJson(payloadB64);
  } catch {
    throw new ApiError(401, 'invalid_access_jwt', 'Could not decode Cloudflare Access JWT.');
  }

  // Strictly require RS256 — prevents alg=none and HS256 algorithm confusion attacks
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new ApiError(401, 'invalid_access_jwt', 'Unsupported JWT algorithm or missing key ID.');
  }

  // Validate issuer
  if (typeof payload.iss !== 'string' || payload.iss.replace(/\/$/, '') !== opts.issuer) {
    throw new ApiError(401, 'invalid_access_jwt', 'JWT issuer does not match configured Cloudflare Access team.');
  }

  // Validate audience (Cloudflare sends aud as string[] or string)
  const audList = Array.isArray(payload.aud)
    ? payload.aud.filter((a): a is string => typeof a === 'string')
    : typeof payload.aud === 'string'
      ? [payload.aud]
      : [];
  if (!audList.includes(opts.expectedAud)) {
    throw new ApiError(401, 'invalid_access_jwt', 'JWT audience does not match this staff application.');
  }

  // Validate expiration & not-before timestamps
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new ApiError(401, 'invalid_access_jwt', 'JWT missing valid expiration claim.');
  }
  if (nowSec > payload.exp + CLOCK_SKEW_SECONDS) {
    throw new ApiError(401, 'access_jwt_expired', 'Your Cloudflare Access session has expired. Please sign in again.');
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) {
      throw new ApiError(401, 'invalid_access_jwt', 'JWT has invalid nbf claim.');
    }
    if (nowSec + CLOCK_SKEW_SECONDS < payload.nbf) {
      throw new ApiError(401, 'invalid_access_jwt', 'JWT is not yet valid.');
    }
  }

  // Validate email identity
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || !email.includes('@')) {
    throw new ApiError(401, 'invalid_access_jwt', 'JWT does not contain a verified employee email.');
  }

  // Verify RS256 cryptographic signature against Cloudflare Access JWKS (refreshing once on key rotation)
  let keys = await fetchAccessKeys(opts.certsUrl, opts.fetch, false);
  let key = keys.get(header.kid);
  if (!key) {
    keys = await fetchAccessKeys(opts.certsUrl, opts.fetch, true);
    key = keys.get(header.kid);
  }
  if (!key) {
    throw new ApiError(401, 'invalid_access_jwt', 'JWT signing key not recognized by Cloudflare Access.');
  }

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  let sigBytes: Uint8Array;
  try {
    sigBytes = base64UrlToBytes(sigB64);
  } catch {
    throw new ApiError(401, 'invalid_access_jwt', 'Malformed JWT signature encoding.');
  }

  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, signingInput);
  if (!valid) {
    throw new ApiError(401, 'invalid_access_jwt', 'Invalid Cloudflare Access JWT signature.');
  }

  return {
    email,
    iss: payload.iss,
    aud: audList,
    exp: payload.exp,
    ...(typeof payload.sub === 'string' ? { sub: payload.sub } : {}),
  };
}

/** Resolves an authenticated employee email to a least-privilege role, failing closed (403) if unlisted. */
export function resolveStaffRole(config: AppConfig, email: string): StaffRole {
  const normalized = email.trim().toLowerCase();
  if (config.staffAuth.ownerEmails.includes(normalized)) return 'owner';
  if (config.staffAuth.managerEmails.includes(normalized)) return 'manager';
  if (config.staffAuth.shiftLeadEmails.includes(normalized)) return 'shift_lead';
  if (config.staffAuth.hostEmails.includes(normalized)) return 'host';
  if (config.staffAuth.baristaEmails.includes(normalized)) return 'barista';
  throw new ApiError(
    403,
    'staff_role_denied',
    'Your account is not authorized for the Art of Matcha staff dashboard. Ask the café owner to grant access.',
  );
}

/* ------------------------------------------------------------------ */
/* Development-Only Local Preview Cookie (Hard-Disabled in Production) */
/* ------------------------------------------------------------------ */

function devCookieSecret(config: AppConfig): string {
  return config.diagnosticsToken ?? config.square.accessToken ?? 'aom-local-dev-staff-cookie-key';
}

async function signDevPreviewValue(payloadB64: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`aom-dev-staff-v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payloadB64)));
  return bytesToBase64Url(sig);
}

/** Creates an HttpOnly signed development-only staff session cookie (refused in production). */
export async function createDevStaffCookie(
  config: AppConfig,
  opts: { email: string; role: StaffRole; name?: string; nowMs?: number },
): Promise<string> {
  if (config.appEnv !== 'development') {
    throw new ApiError(404, 'not_found', 'Route not found.');
  }
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const payload = {
    ...(opts.name ? { name: opts.name } : {}),
    email: opts.email.trim().toLowerCase(),
    role: opts.role,
    exp: nowSec + 8 * 60 * 60,
  };
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await signDevPreviewValue(payloadB64, devCookieSecret(config));
  return `${DEV_STAFF_COOKIE_NAME}=${payloadB64}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`;
}

export function clearDevStaffCookie(): string {
  return `${DEV_STAFF_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

async function verifyDevStaffCookie(
  request: Request,
  config: AppConfig,
  nowMs?: number,
): Promise<AuthenticatedStaffActor | null> {
  if (config.appEnv !== 'development') return null;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const raw = cookies.get(DEV_STAFF_COOKIE_NAME);
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = raw.slice(0, dot);
  const suppliedSig = raw.slice(dot + 1);
  const expectedSig = await signDevPreviewValue(payloadB64, devCookieSecret(config));
  if (!timingSafeEqual(suppliedSig, expectedSig)) return null;
  try {
    const data = base64UrlToJson<{ name?: string; email?: string; role?: StaffRole; exp?: number }>(payloadB64);
    const nowSec = Math.floor((nowMs ?? Date.now()) / 1000);
    if (!data.email || !data.role || !VALID_STAFF_ROLES.includes(data.role)) return null;
    if (typeof data.exp !== 'number' || nowSec > data.exp) return null;
    return {
      ...(data.name ? { name: data.name } : {}),
      email: data.email,
      role: data.role,
      authMethod: 'dev_preview_cookie',
      permissions: permissionsForRole(data.role),
    };
  } catch {
    return null;
  }
}

/**
 * Authenticates a staff request and enforces an optional required permission.
 *
 * Precedence:
 *   1. Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie)
 *      when `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` are configured — cryptographically verified.
 *   2. Development-only HttpOnly preview cookie (`aom_dev_staff`) when `APP_ENV === 'development'`.
 *   3. Server-to-server Bearer `STAFF_API_TOKEN` (never exposed in frontend JS; for CLI/cron backups).
 */
export async function authenticateStaffRequest(
  ctx: RequestContext,
  requiredPermission?: StaffPermission,
  nowMs?: number,
): Promise<AuthenticatedStaffActor> {
  const { config, request } = ctx;
  const cfJwt = extractCloudflareAccessJwt(request);
  let actor: AuthenticatedStaffActor | null = null;

  // 1. Cloudflare Access JWT verification (primary production path)
  if (cfJwt) {
    if (!config.staffAuth.accessConfigured || !config.staffAuth.issuer || !config.staffAuth.certsUrl || !config.staffAuth.aud) {
      throw new ApiError(
        503,
        'staff_auth_not_configured',
        'Cloudflare Access team domain and AUD tag are not configured on the server.',
      );
    }
    const claims = await verifyCloudflareAccessJwt({
      jwt: cfJwt,
      issuer: config.staffAuth.issuer,
      certsUrl: config.staffAuth.certsUrl,
      expectedAud: config.staffAuth.aud,
      fetch: ctx.fetch,
      nowMs,
    });
    const role = resolveStaffRole(config, claims.email);
    actor = {
      email: claims.email,
      role,
      authMethod: 'cloudflare_access',
      permissions: permissionsForRole(role),
    };
  }

  // 2. Development-only HttpOnly preview cookie (hard-disabled in production)
  if (!actor && config.appEnv === 'development') {
    actor = await verifyDevStaffCookie(request, config, nowMs);
  }

  // 3. Server-to-server Bearer token (strictly non-browser automation/scripts; never in frontend)
  if (!actor) {
    const auth = request.headers.get('Authorization')?.trim() ?? '';
    if (auth.startsWith('Bearer ')) {
      const supplied = auth.slice(7).trim();
      const expected =
        config.reservations.staffApiToken ??
        (config.appEnv === 'development' ? config.diagnosticsToken : undefined);
      if (expected && supplied && timingSafeEqual(supplied, expected)) {
        actor = {
          email: 'service-token@artofmatcha.internal',
          role: 'owner',
          authMethod: 'service_token',
          permissions: permissionsForRole('owner'),
        };
      } else {
        throw new ApiError(401, 'unauthorized', 'Valid staff credentials are required.');
      }
    }
  }

  if (!actor) {
    if (
      config.appEnv === 'production' &&
      !config.staffAuth.accessConfigured &&
      !config.reservations.staffApiToken
    ) {
      throw new ApiError(
        503,
        'staff_auth_not_configured',
        'Staff authentication (Cloudflare Access) is not configured yet.',
      );
    }
    throw new ApiError(
      401,
      'unauthorized',
      'Please sign in with your authorized Art of Matcha employee account.',
    );
  }

  if (requiredPermission && !actor.permissions[requiredPermission]) {
    ctx.log.warn('staff_permission_denied', {
      role: actor.role,
      permission: requiredPermission,
      path: ctx.url.pathname,
    });
    throw new ApiError(
      403,
      'insufficient_role_permissions',
      `This action requires Owner permissions (your role is "${actor.role}").`,
    );
  }

  return actor;
}

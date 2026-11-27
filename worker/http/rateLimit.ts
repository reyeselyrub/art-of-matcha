/**
 * Lightweight per-isolate sliding-window rate limiter.
 *
 * Enforces reasonable limits on sensitive/write endpoints (e.g. POST /api/orders) so rapid
 * automated submissions or accidental loops are throttled with 429 + Retry-After before hitting
 * the Square API.
 */

import { ApiError } from './errors';

export interface RateLimitPolicy {
  /** Logical bucket name (e.g. "orders_create"). */
  bucket: string;
  /** Maximum requests allowed within `windowMs`. */
  maxRequests: number;
  /** Sliding window duration in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  headers: Record<string, string>;
}

const windows = new Map<string, number[]>();

export function clearRateLimits(): void {
  windows.clear();
}

/** Extracts a non-sensitive client identifier for rate limiting. Never logged directly. */
export function clientIdentifier(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  return 'anonymous';
}

export function checkRateLimit(
  clientKey: string,
  policy: RateLimitPolicy,
  nowMs: number = Date.now(),
): RateLimitResult {
  const key = `${policy.bucket}:${clientKey}`;
  const cutoff = nowMs - policy.windowMs;
  const existing = (windows.get(key) ?? []).filter((ts) => ts > cutoff);

  if (existing.length >= policy.maxRequests) {
    windows.set(key, existing);
    const oldest = existing[0] ?? nowMs;
    const resetMs = Math.max(1000, oldest + policy.windowMs - nowMs);
    const retryAfterSeconds = Math.ceil(resetMs / 1000);
    return {
      allowed: false,
      limit: policy.maxRequests,
      remaining: 0,
      retryAfterSeconds,
      headers: {
        'Retry-After': String(retryAfterSeconds),
        'RateLimit-Limit': String(policy.maxRequests),
        'RateLimit-Remaining': '0',
        'RateLimit-Reset': String(retryAfterSeconds),
      },
    };
  }

  existing.push(nowMs);
  windows.set(key, existing);

  // Periodic pruning if the map grows large
  if (windows.size > 2000) {
    for (const [k, timestamps] of windows) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) windows.delete(k);
      else windows.set(k, active);
    }
  }

  const remaining = Math.max(0, policy.maxRequests - existing.length);
  const resetSeconds = Math.ceil(policy.windowMs / 1000);
  return {
    allowed: true,
    limit: policy.maxRequests,
    remaining,
    retryAfterSeconds: 0,
    headers: {
      'RateLimit-Limit': String(policy.maxRequests),
      'RateLimit-Remaining': String(remaining),
      'RateLimit-Reset': String(resetSeconds),
    },
  };
}

export function enforceRateLimit(
  request: Request,
  policy: RateLimitPolicy,
  nowMs: number = Date.now(),
): Record<string, string> {
  const result = checkRateLimit(clientIdentifier(request), policy, nowMs);
  if (!result.allowed) {
    throw new ApiError(
      429,
      'rate_limited',
      'Too many requests. Please wait a moment and try again.',
      { retryAfterSeconds: result.retryAfterSeconds },
      result.headers,
    );
  }
  return result.headers;
}

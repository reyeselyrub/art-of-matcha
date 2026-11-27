/**
 * Square webhook signature verification (prepared for Phase 3 checkout webhooks).
 *
 * Square signs webhook deliveries with HMAC-SHA256 over the exact notification URL concatenated
 * with the raw UTF-8 request body, base64-encoded in the `x-square-hmacsha256-signature` header:
 *   https://developer.squareup.com/docs/webhooks/step3validate
 *
 * Verification uses Web Crypto (`crypto.subtle`) and constant-time comparison so signature
 * checks never leak timing information.
 */

import { timingSafeEqual } from '../http/devGuard';

export const SQUARE_WEBHOOK_SIGNATURE_HEADER = 'x-square-hmacsha256-signature';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** Computes the expected base64 HMAC-SHA256 signature for a Square webhook payload. */
export async function computeSquareWebhookSignature(
  rawBody: string,
  signatureKey: string,
  notificationUrl: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(signatureKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const payload = enc.encode(notificationUrl + rawBody);
  const digest = await crypto.subtle.sign('HMAC', key, payload);
  return toBase64(new Uint8Array(digest));
}

export interface VerifyWebhookOptions {
  rawBody: string;
  signatureHeader: string | null | undefined;
  signatureKey: string | undefined;
  notificationUrl: string;
}

/**
 * Verifies a Square webhook delivery signature in constant time.
 * Returns false if the signature key, header, or notification URL is missing or invalid.
 */
export async function verifySquareWebhookSignature(opts: VerifyWebhookOptions): Promise<boolean> {
  const { rawBody, signatureHeader, signatureKey, notificationUrl } = opts;
  if (!signatureKey || !signatureKey.trim()) return false;
  if (!signatureHeader || !signatureHeader.trim()) return false;
  if (!notificationUrl || !/^https?:\/\//i.test(notificationUrl)) return false;
  const expected = await computeSquareWebhookSignature(rawBody, signatureKey.trim(), notificationUrl);
  return timingSafeEqual(signatureHeader.trim(), expected);
}

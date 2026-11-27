/**
 * Join the Club Subscription, Square Customer Sync, Welcome Email & Unsubscribe Service (Phase 5).
 *
 * Architecture:
 *   1. Durable KV Subscriber & Consent Audit Store (`CHECKOUT_STORE`) records every opted-in
 *      member with explicit consent timestamp, source, and cryptographic unsubscribe token hash.
 *   2. Syncs opted-in members to the café owner's Square Customer Directory (`POST /v2/customers`)
 *      and assigns them to the `"The Matcha Club"` customer group so the owner can run seasonal
 *      Square Marketing campaigns + native Square Checkout coupons without touching code.
 *   3. Optionally syncs opted-in members to a Resend Audience (`RESEND_AUDIENCE_ID`) for Resend
 *      Broadcasts when configured.
 *   4. Sends a branded, CAN-SPAM compliant Welcome Email (once per signup, never duplicated,
 *      with working one-click unsubscribe and Sandbox customer protection).
 *   5. Checkout orders (`POST /api/checkout`) NEVER auto-subscribe customers here.
 */

import { EMAIL_RE } from '../../src/domain/validation';
import { sha256Hex } from '../checkout/store';
import type { AppConfig, KVNamespaceBinding } from '../env';
import { ApiError } from '../http/errors';
import type { Logger } from '../lib/log';
import { maskEmail, RESEND_API_URL } from '../notifications/service';
import { SquareApiError, SquareClient } from '../square/client';
import {
  deriveUnsubscribeToken,
  hashEmail,
  loadSubscriber,
  loadSubscriberByUnsubscribeToken,
  normalizeEmail,
  saveClubWelcomeOutbox,
  saveSubscriber,
} from './store';
import { renderClubWelcomeEmail } from './templates';
import type {
  ClubSignupSource,
  ClubSubscribeRequest,
  ClubSubscribeResponse,
  ClubSubscriberRecord,
  ClubUnsubscribeResponse,
  ClubWelcomeOutboxMessage,
} from './types';

export const MATCHA_CLUB_GROUP_NAME = 'The Matcha Club';
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const stripControlChars = (s: string) => s.replace(/[\u0000-\u001F\u007F]/g, '').trim();

/** Verifies a Cloudflare Turnstile token when `TURNSTILE_SECRET_KEY` is configured. */
async function verifyTurnstile(
  secretKey: string,
  token: string | undefined,
  remoteIp: string | undefined,
  fetchFn: typeof fetch,
): Promise<boolean> {
  if (!token || !token.trim()) return false;
  try {
    const res = await fetchFn(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: secretKey,
        response: token.trim(),
        ...(remoteIp && remoteIp !== 'anonymous' ? { remoteip: remoteIp } : {}),
      }),
    });
    const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
    return res.ok && data?.success === true;
  } catch {
    return false;
  }
}

/**
 * Ensures `"The Matcha Club"` customer group exists in Square and adds the subscriber's Square
 * Customer profile to it.
 */
async function syncSubscriberToSquare(opts: {
  config: AppConfig;
  fetch: typeof fetch;
  email: string;
  emailHash: string;
  firstName?: string;
  source: ClubSignupSource;
  consentTimestamp: string;
  existingCustomerId?: string;
  log?: Logger;
}): Promise<{ squareCustomerId?: string; squareGroupId?: string }> {
  if (opts.config.issues.length > 0 || !opts.config.square.accessToken) {
    return {};
  }

  const square = new SquareClient({
    environment: opts.config.square.environment,
    accessToken: opts.config.square.accessToken,
    fetch: opts.fetch,
  });

  try {
    // 1. Find or create the Square Customer
    let customerId = opts.existingCustomerId;
    if (!customerId) {
      const existing = await square.searchCustomersByEmail(opts.email);
      if (existing.length > 0) {
        customerId = existing[0].id;
      } else {
        const created = await square.createCustomer({
          idempotency_key: `aom-club-cust-${opts.emailHash.slice(0, 30)}`,
          email_address: opts.email,
          ...(opts.firstName ? { given_name: opts.firstName } : {}),
          reference_id: `club:${opts.emailHash.slice(0, 16)}`,
          note: `Joined ${MATCHA_CLUB_GROUP_NAME} (${opts.source}) on ${opts.consentTimestamp}`,
        });
        customerId = created.id;
      }
    }

    // 2. Find or create "The Matcha Club" customer group
    const groups = await square.listCustomerGroups();
    let group = groups.find((g) => g.name.toLowerCase() === MATCHA_CLUB_GROUP_NAME.toLowerCase());
    if (!group) {
      const grpDigest = await sha256Hex(`aom-club-group:${opts.config.square.locationId ?? 'default'}`);
      group = await square.createCustomerGroup(
        `aom-grp-${grpDigest.slice(0, 36)}`,
        MATCHA_CLUB_GROUP_NAME,
      );
    }

    // 3. Add customer to "The Matcha Club" group
    if (customerId && group?.id) {
      await square.addCustomerToGroup(customerId, group.id);
    }

    return { squareCustomerId: customerId, squareGroupId: group?.id };
  } catch (e) {
    const sqErr = e instanceof SquareApiError ? e : null;
    opts.log?.warn('club_square_sync_failed', {
      emailHash: opts.emailHash.slice(0, 12),
      errorName: (e as Error)?.name,
      ...(sqErr
        ? {
            squareStatus: sqErr.status,
            squareCode: sqErr.errors[0]?.code,
            squareField: sqErr.errors[0]?.field,
            squareDetail: sqErr.errors[0]?.detail,
          }
        : {}),
    });
    return {};
  }
}

/**
 * Optionally syncs an opted-in contact to Resend Audiences when `RESEND_AUDIENCE_ID` is configured.
 */
async function syncContactToResendAudience(opts: {
  config: AppConfig;
  fetch: typeof fetch;
  email: string;
  firstName?: string;
  unsubscribed: boolean;
  log?: Logger;
}): Promise<string | undefined> {
  const { config } = opts;
  if (
    config.email.mode !== 'resend' ||
    !config.email.resendApiKey ||
    !config.email.resendAudienceId
  ) {
    return undefined;
  }

  // Sandbox safety guard: do not push real customer addresses to external marketing audiences from Sandbox
  const targetEmail =
    config.square.environment === 'sandbox' && !opts.email.endsWith('@resend.dev')
      ? 'delivered@resend.dev'
      : opts.email;

  try {
    const res = await opts.fetch(
      `https://api.resend.com/audiences/${encodeURIComponent(config.email.resendAudienceId)}/contacts`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.email.resendApiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          email: targetEmail,
          ...(opts.firstName ? { first_name: opts.firstName } : {}),
          unsubscribed: opts.unsubscribed,
        }),
      },
    );
    const data = (await res.json().catch(() => null)) as { id?: string } | null;
    return res.ok ? data?.id : undefined;
  } catch (e) {
    opts.log?.warn('club_resend_audience_sync_failed', { errorName: (e as Error)?.name });
    return undefined;
  }
}

/**
 * Sends (or durably captures in Sandbox) the branded Matcha Club Welcome Email.
 */
async function sendClubWelcomeEmail(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  email: string;
  emailHash: string;
  firstName?: string;
  unsubscribeToken: string;
  origin: string;
  consentTimestamp: string;
  log?: Logger;
}): Promise<{ status: 'sent' | 'skipped' | 'failed'; messageId?: string; sentAt?: string }> {
  const { config, kv, email, emailHash, firstName, unsubscribeToken, origin } = opts;
  const base = origin.replace(/\/$/, '');
  const menuUrl = `${base}/menu`;
  const unsubscribeUrl = `${base}/api/club/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  const consentDateLabel = opts.consentTimestamp.slice(0, 10);

  const rendered = renderClubWelcomeEmail({
    firstName,
    menuUrl,
    unsubscribeUrl,
    contactEmail: config.email.replyTo,
    mailingAddress: config.email.mailingAddress,
    consentDateLabel,
  });

  const idempotencyKey = `aom-club-welcome-${emailHash.slice(0, 24)}`;

  if (config.email.mode === 'disabled') {
    return { status: 'skipped' };
  }

  if (config.email.mode === 'sandbox_sink') {
    const msgDigest = await sha256Hex(`sbx-welcome:${idempotencyKey}`);
    const messageId = `sbx_wel_${msgDigest.slice(0, 16)}`;
    const sentAt = new Date().toISOString();
    const outbox: ClubWelcomeOutboxMessage = {
      emailHash,
      emailMasked: maskEmail(email),
      from: config.email.from,
      replyTo: config.email.replyTo,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      unsubscribeUrl,
      provider: 'sandbox_sink',
      providerMessageId: messageId,
      idempotencyKey,
      sentAt,
    };
    await saveClubWelcomeOutbox(kv, outbox);
    return { status: 'sent', messageId, sentAt };
  }

  // EMAIL_MODE === 'resend': Sandbox safety guard prevents emailing real addresses during Sandbox tests
  const outboundTo =
    config.square.environment === 'sandbox' && !email.endsWith('@resend.dev')
      ? 'delivered@resend.dev'
      : email;

  try {
    const res = await opts.fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.email.resendApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from: config.email.from,
        to: [outboundTo],
        reply_to: config.email.replyTo,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: {
          'List-Unsubscribe': `<${unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        tags: [
          { name: 'category', value: 'club_welcome' },
          { name: 'environment', value: config.square.environment },
        ],
      }),
    });
    const body = (await res.json().catch(() => null)) as { id?: string } | null;
    if (res.ok && body?.id) {
      return { status: 'sent', messageId: body.id, sentAt: new Date().toISOString() };
    }
    opts.log?.warn('club_welcome_send_failed', { status: res.status, emailHash: emailHash.slice(0, 12) });
    return { status: 'failed' };
  } catch (e) {
    opts.log?.warn('club_welcome_network_error', {
      emailHash: emailHash.slice(0, 12),
      errorName: (e as Error)?.name,
    });
    return { status: 'failed' };
  }
}

export interface SubscribeClubOptions {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  request: ClubSubscribeRequest;
  origin: string;
  remoteIp?: string;
  now?: Date;
  log?: Logger;
}

/**
 * Registers a customer into The Matcha Club with explicit promotional consent, bot protection,
 * durable KV storage, Square Customer Directory sync, and idempotent Welcome Email delivery.
 */
export async function subscribeToClub(opts: SubscribeClubOptions): Promise<ClubSubscribeResponse> {
  const { config, kv, request, origin, log } = opts;
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();

  if (!request || typeof request !== 'object') {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }

  // Production durability guard: never persist subscribers solely in volatile Worker memory
  if (config.appEnv === 'production' && !kv) {
    throw new ApiError(
      503,
      'storage_unavailable',
      'Durable subscriber storage is not configured in this environment.',
    );
  }

  // 1. Bot protection: hidden honeypot field must remain empty
  if (typeof request.website === 'string' && request.website.trim().length > 0) {
    log?.warn('club_honeypot_triggered', { source: request.source ?? 'club' });
    throw new ApiError(400, 'invalid_submission', 'We could not process that submission.');
  }

  // 2. Optional Cloudflare Turnstile verification when configured
  if (config.turnstileSecretKey) {
    const ok = await verifyTurnstile(
      config.turnstileSecretKey,
      request.turnstileToken,
      opts.remoteIp,
      opts.fetch,
    );
    if (!ok) {
      throw new ApiError(403, 'bot_verification_failed', 'Please complete the verification check and try again.');
    }
  }

  // 3. Validate email, optional firstName, and EXPLICIT promotional consent
  const rawEmail = typeof request.email === 'string' ? stripControlChars(request.email) : '';
  if (!rawEmail || rawEmail.length > 120 || !EMAIL_RE.test(rawEmail)) {
    throw new ApiError(422, 'invalid_email', 'Please enter a valid email address.');
  }
  const email = normalizeEmail(rawEmail);

  const firstName =
    typeof request.firstName === 'string' ? stripControlChars(request.firstName) : '';
  if (firstName.length > 60) {
    throw new ApiError(422, 'invalid_name', 'First name must be at most 60 characters.');
  }

  if (request.consent !== true) {
    throw new ApiError(
      422,
      'consent_required',
      'Please check the consent box to receive promotional emails from Art of Matcha.',
    );
  }

  const source: ClubSignupSource = request.source === 'newsletter' ? 'newsletter' : 'club';
  const emailHash = await hashEmail(email);
  const existing = await loadSubscriber(kv, emailHash);

  // 4. Duplicate handling: already actively subscribed → idempotent success, NO duplicate welcome email
  if (existing && existing.status === 'subscribed') {
    log?.info('club_duplicate_signup', {
      emailHash: emailHash.slice(0, 12),
      source,
    });
    return {
      ok: true,
      status: 'already_subscribed',
      message: firstName
        ? config.email.mode === 'sandbox_sink'
          ? `You're already in The Matcha Club, ${firstName}! (Sandbox Sink mode: welcome email previews are stored in /staff → Email Previews.)`
          : `You're already in The Matcha Club, ${firstName}! Watch your inbox for seasonal drops.`
        : config.email.mode === 'sandbox_sink'
          ? "You're already in The Matcha Club! (Sandbox Sink mode: welcome email previews are stored in /staff → Email Previews.)"
          : "You're already in The Matcha Club! Watch your inbox for seasonal drops.",
      welcomeEmailStatus: 'already_sent',
      welcomeEmailProvider: config.email.mode,
    };
  }

  const wasUnsubscribed = existing?.status === 'unsubscribed';
  const secretSalt = config.square.accessToken ?? config.diagnosticsToken ?? 'aom-club-local-salt';
  const { unsubscribeToken, unsubscribeTokenHash } = await deriveUnsubscribeToken(
    emailHash,
    secretSalt,
  );

  // 5. Sync to Square Customer Directory ("The Matcha Club" group) and optional Resend Audience
  const sqSync = await syncSubscriberToSquare({
    config,
    fetch: opts.fetch,
    email,
    emailHash,
    firstName: firstName || existing?.firstName,
    source,
    consentTimestamp: nowIso,
    existingCustomerId: existing?.squareCustomerId,
    log,
  });

  const resendContactId = await syncContactToResendAudience({
    config,
    fetch: opts.fetch,
    email,
    firstName: firstName || existing?.firstName,
    unsubscribed: false,
    log,
  });

  // 6. Send branded Welcome Email (only if never sent before — prevents duplicate welcome emails)
  let welcomeResult: { status: 'sent' | 'already_sent' | 'skipped' | 'failed'; messageId?: string; sentAt?: string };
  if (existing?.welcomeEmailStatus === 'sent') {
    welcomeResult = {
      status: 'already_sent',
      messageId: existing.welcomeEmailId,
      sentAt: existing.welcomeEmailSentAt,
    };
  } else {
    welcomeResult = await sendClubWelcomeEmail({
      config,
      kv,
      fetch: opts.fetch,
      email,
      emailHash,
      firstName: firstName || existing?.firstName,
      unsubscribeToken,
      origin,
      consentTimestamp: nowIso,
      log,
    });
  }

  // 7. Persist durable subscriber & consent audit record
  const record: ClubSubscriberRecord = {
    emailHash,
    emailMasked: maskEmail(email),
    ...(firstName || existing?.firstName ? { firstName: firstName || existing?.firstName } : {}),
    status: 'subscribed',
    marketingConsent: true,
    consentTimestamp: nowIso,
    consentSource: source,
    unsubscribeTokenHash,
    ...(sqSync.squareCustomerId || existing?.squareCustomerId
      ? { squareCustomerId: sqSync.squareCustomerId ?? existing?.squareCustomerId }
      : {}),
    ...(sqSync.squareGroupId || existing?.squareGroupId
      ? { squareGroupId: sqSync.squareGroupId ?? existing?.squareGroupId }
      : {}),
    ...(resendContactId || existing?.resendContactId
      ? { resendContactId: resendContactId ?? existing?.resendContactId }
      : {}),
    welcomeEmailStatus:
      welcomeResult.status === 'already_sent' ? 'sent' : welcomeResult.status,
    ...(welcomeResult.messageId ? { welcomeEmailId: welcomeResult.messageId } : {}),
    ...(welcomeResult.sentAt ? { welcomeEmailSentAt: welcomeResult.sentAt } : {}),
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  await saveSubscriber(kv, record);

  log?.info(wasUnsubscribed ? 'club_resubscribed' : 'club_subscribed', {
    emailHash: emailHash.slice(0, 12),
    source,
    squareSynced: Boolean(record.squareCustomerId),
    welcomeEmailStatus: welcomeResult.status,
  });

  const displayFirst = firstName || existing?.firstName;
  const welcomeNote =
    config.email.mode === 'sandbox_sink'
      ? 'A welcome email preview was generated in Sandbox Sink (inspect it in /staff → Email Previews; no real email was sent).'
      : config.email.mode === 'resend'
        ? welcomeResult.status === 'sent'
          ? 'Your welcome email has been accepted by our email provider.'
          : 'Your membership is saved (welcome email delivery is pending).'
        : 'Email delivery is currently disabled in this environment.';

  return {
    ok: true,
    status: wasUnsubscribed ? 'resubscribed' : 'subscribed',
    message: wasUnsubscribed
      ? displayFirst
        ? `Welcome back to The Matcha Club, ${displayFirst}!`
        : 'Welcome back to The Matcha Club!'
      : displayFirst
        ? `Welcome to The Matcha Club, ${displayFirst}! ${welcomeNote}`
        : `You're in! Welcome to The Matcha Club. ${welcomeNote}`,
    welcomeEmailStatus: welcomeResult.status,
    welcomeEmailProvider: config.email.mode,
  };
}

/**
 * Immediately unsubscribes and suppresses a Matcha Club subscriber using their unguessable
 * 256-bit unsubscribe token, updating both durable KV storage and Square Customer Groups.
 */
export async function unsubscribeFromClub(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  token: string | null | undefined;
  log?: Logger;
}): Promise<ClubUnsubscribeResponse> {
  const { config, kv, token, log } = opts;
  if (!token || !token.trim()) {
    throw new ApiError(400, 'invalid_unsubscribe_token', 'Missing unsubscribe token.');
  }

  const record = await loadSubscriberByUnsubscribeToken(kv, token);
  if (!record) {
    throw new ApiError(404, 'unsubscribe_token_not_found', 'This unsubscribe link is invalid or has expired.');
  }

  if (record.status === 'unsubscribed') {
    return {
      ok: true,
      status: 'already_unsubscribed',
      message: 'You are already unsubscribed from Art of Matcha promotional emails.',
    };
  }

  const nowIso = new Date().toISOString();

  // Remove from Square "The Matcha Club" group so Square Marketing immediately suppresses them
  if (
    config.issues.length === 0 &&
    config.square.accessToken &&
    record.squareCustomerId &&
    record.squareGroupId
  ) {
    const square = new SquareClient({
      environment: config.square.environment,
      accessToken: config.square.accessToken,
      fetch: opts.fetch,
    });
    try {
      await square.removeCustomerFromGroup(record.squareCustomerId, record.squareGroupId);
      await square.updateCustomer(record.squareCustomerId, {
        note: `Unsubscribed from ${MATCHA_CLUB_GROUP_NAME} promotional emails on ${nowIso}`,
      });
    } catch (e) {
      log?.warn('club_square_unsub_sync_failed', {
        emailHash: record.emailHash.slice(0, 12),
        errorName: (e as Error)?.name,
      });
    }
  }

  // Suppress in Resend Audience when RESEND_AUDIENCE_ID + resendContactId are present (no raw email needed)
  if (
    record.resendContactId &&
    config.email.mode === 'resend' &&
    config.email.resendApiKey &&
    config.email.resendAudienceId
  ) {
    try {
      await opts.fetch(
        `https://api.resend.com/audiences/${encodeURIComponent(config.email.resendAudienceId)}/contacts/${encodeURIComponent(record.resendContactId)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${config.email.resendApiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ unsubscribed: true }),
        },
      );
    } catch (e) {
      log?.warn('club_resend_unsub_sync_failed', {
        emailHash: record.emailHash.slice(0, 12),
        errorName: (e as Error)?.name,
      });
    }
  }

  const updated: ClubSubscriberRecord = {
    ...record,
    status: 'unsubscribed',
    marketingConsent: false,
    unsubscribedAt: nowIso,
    updatedAt: nowIso,
  };
  await saveSubscriber(kv, updated);

  log?.info('club_unsubscribed', {
    emailHash: record.emailHash.slice(0, 12),
  });

  return {
    ok: true,
    status: 'unsubscribed',
    message: 'You have been unsubscribed from Art of Matcha promotional emails.',
  };
}

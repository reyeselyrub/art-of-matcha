/**
 * Join the Club & Email Marketing Types (Phase 5).
 */

export type ClubSignupSource = 'club' | 'newsletter';

export interface ClubSubscribeRequest {
  email: string;
  /** Optional first name (captured on the Matcha Club form). */
  firstName?: string;
  /** Explicit promotional email consent (must be true). */
  consent: boolean;
  /** Which form originated the signup. */
  source?: ClubSignupSource;
  /** Hidden honeypot field for bot detection (must be empty). */
  website?: string;
  /** Optional Cloudflare Turnstile challenge response token. */
  turnstileToken?: string;
}

export interface ClubSubscriberRecord {
  /** SHA-256 hex digest of normalized lowercase email (primary key). */
  emailHash: string;
  /** Masked email for diagnostics ("m***@example.com") — never raw email in logs or public APIs. */
  emailMasked: string;
  firstName?: string;
  status: 'subscribed' | 'unsubscribed';
  marketingConsent: boolean;
  consentTimestamp: string;
  consentSource: ClubSignupSource;
  /** SHA-256 hex digest of the subscriber's unguessable 256-bit unsubscribe token. */
  unsubscribeTokenHash: string;
  squareCustomerId?: string;
  squareGroupId?: string;
  resendContactId?: string;
  welcomeEmailStatus: 'none' | 'sent' | 'failed' | 'skipped';
  welcomeEmailId?: string;
  welcomeEmailSentAt?: string;
  createdAt: string;
  updatedAt: string;
  unsubscribedAt?: string;
}

export interface ClubWelcomeOutboxMessage {
  emailHash: string;
  emailMasked: string;
  from: string;
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  provider: 'resend' | 'sandbox_sink' | 'disabled';
  providerMessageId: string;
  idempotencyKey: string;
  sentAt: string;
}

export interface ClubSubscribeResponse {
  ok: true;
  status: 'subscribed' | 'already_subscribed' | 'resubscribed';
  message: string;
  welcomeEmailStatus: 'sent' | 'already_sent' | 'skipped' | 'failed';
  welcomeEmailProvider?: 'sandbox_sink' | 'resend' | 'disabled';
}

export interface ClubUnsubscribeResponse {
  ok: true;
  status: 'unsubscribed' | 'already_unsubscribed';
  message: string;
}

export interface ClubSummaryStats {
  totalRecords: number;
  activeSubscribers: number;
  unsubscribedCount: number;
  squareSyncedCount: number;
}

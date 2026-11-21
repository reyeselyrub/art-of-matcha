/**
 * Newsletter ("Join the Club") — PLANNED. Interface only; no endpoint exists.
 *
 * Provider not chosen yet (Square Marketing / Customers API, or a dedicated email service).
 * Requirements: double opt-in, unsubscribe link in every email, rate limiting and a bot check
 * (e.g. Cloudflare Turnstile) on the sign-up form, no emails in logs.
 *
 * Planned endpoint: POST /api/newsletter  (body: { email, consent: true })
 */

export interface NewsletterSignup {
  email: string;
  /** Explicit consent given on the form, required before storing anything. */
  consent: true;
  source?: 'footer' | 'club-page' | 'checkout';
}

export interface NewsletterService {
  /** Records a pending subscription and sends the confirmation email. Idempotent per email. */
  subscribe(signup: NewsletterSignup): Promise<{ status: 'pending_confirmation' | 'already_subscribed' }>;
  confirm(token: string): Promise<void>;
  unsubscribe(token: string): Promise<void>;
}

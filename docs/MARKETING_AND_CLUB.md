# Art of Matcha — Join the Club, Email Marketing & Compliance Guide (Phase 5)

This document explains the architecture, owner workflow, seasonal coupon integration, U.S. CAN-SPAM compliance controls, and Phase 4 notification reliability improvements implemented in Phase 5.

---

## 1. Email Marketing Platform Evaluation & Architecture Recommendation

We evaluated four options for a boutique café already running on **Square POS / Square Checkout** and **Resend** (integrated in Phase 4 for transactional order emails):

| Platform | Owner Account & Dashboard | Subscriber & Unsubscribe API | Campaign Builder & Templates | Native Square Checkout Coupons | Ongoing Monthly Cost (up to ~1,000 contacts) | Limitations |
|---|---|---|---|---|---|---|
| **Square Customers API + Square Marketing** *(Recommended Primary)* | Native in Square Seller Dashboard (same login as POS, menu, payouts) | Customers & Customer Groups API (`POST /v2/customers`, `PUT/DELETE .../groups/{group_id}`) | Drag-and-drop email builder, scheduling, open/click/sales attribution in Square Dashboard | **Native** — Square Marketing coupons redeem directly inside Square-hosted Checkout (`enable_coupon: true`) | Square Marketing starts at ~$15/mo (billed by Square, customer-owned) | **No public REST API** to create/send Square Marketing campaigns, read campaign analytics, or store custom consent audit logs |
| **Resend Audiences & Broadcasts** *(Recommended Optional Secondary — already wired)* | Separate Resend account (already used for Phase 4 receipts) | Full REST API for Audiences, Contacts, `unsubscribed` sync, and Broadcasts | Visual Broadcast editor, scheduling, open/click metrics | No native Square coupon generator (can paste Square coupon codes into emails) | Free tier (1,000 contacts / 3,000 emails/mo) or $20/mo Pro | Requires copying any Square coupon code into the Resend Broadcast manually |
| **Mailchimp** | Separate third-party account | Full REST API | Mature templates & automations | Requires paid Zapier/integration or manual Square coupon sync | Free tier very limited (500 contacts, Mailchimp branding); $13–$20+/mo Standard | Adds a third vendor, billing account, and subscriber sync surface |
| **Klaviyo** | Separate enterprise-oriented account | Full REST API | Advanced flows & segmentation | No native Square Checkout coupon creation | Starts at $20–$45+/mo | Overkill in cost and complexity for a single/two-location boutique café |

### Chosen Hybrid Architecture

1. **Durable Consent & Suppression Audit Store (Cloudflare KV `CHECKOUT_STORE`)**:
   - Stores a privacy-minimized record keyed by `SHA-256(normalized_email)` (`aom:club:sub:<emailHash>`) — **no raw email addresses are stored in KV** and no public endpoint ever lists subscribers.
   - Records `marketingConsent`, `consentTimestamp`, `consentSource` (`club` or `newsletter`), `unsubscribeTokenHash`, `squareCustomerId`, `squareGroupId`, `resendContactId`, and `welcomeEmailStatus`.
2. **Square Customer Directory + `"The Matcha Club"` Customer Group (Primary Campaign & Coupon Hub)**:
   - Every valid opted-in subscriber is synced to Square via `POST /v2/customers/search` → `POST /v2/customers` and added to the `"The Matcha Club"` Customer Group (`PUT /v2/customers/{id}/groups/{groupId}`).
   - Unsubscribing immediately removes the customer from `"The Matcha Club"` (`DELETE /v2/customers/{id}/groups/{groupId}`) and records an unsubscribe audit note on their Square Customer profile.
3. **Resend (Branded Welcome Email + Optional Broadcasts Sync)**:
   - Sends the branded, CAN-SPAM compliant Welcome Email via the existing Phase 4 Resend integration (or durable Sandbox Sink in development).
   - If the owner configures `RESEND_AUDIENCE_ID`, subscribers are also synced to that Resend Audience and immediately flagged `{ unsubscribed: true }` on unsubscribe (`PATCH /audiences/{id}/contacts/{contactId}` — requires only `resendContactId`, never storing raw emails in KV).

---

## 2. Join the Club Registration & Welcome Email Flow

Both homepage forms — **The Matcha Club** (`src/pages/home/Club.tsx`, `source: 'club'`) and **A Little Matcha in Your Inbox** (`src/pages/home/Newsletter.tsx`, `source: 'newsletter'`) — submit to `POST /api/club/subscribe` while preserving the existing visual layout, typography, colors, animations, and CSS Modules.

### Endpoints

| Method & Path | Access | Purpose |
|---|---|---|
| `POST /api/club/subscribe` | Public (rate-limited: 5 req / 10 min / IP) | Validates email, optional `firstName`, explicit `consent: true`, hidden honeypot `website`, and optional Cloudflare Turnstile token (`TURNSTILE_SECRET_KEY`). Creates/syncs subscriber & sends idempotent Welcome Email. |
| `GET /api/club/unsubscribe?token=...` | Public (rate-limited: 20 req / min / IP) | Immediately suppresses subscriber in KV, removes from Square `"The Matcha Club"` group, and suppresses in Resend Audience. Renders branded HTML confirmation page (or JSON when `Accept: application/json`). |
| `POST /api/club/unsubscribe` | Public | Supports RFC 8058 One-Click Unsubscribe (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`) for Gmail / Apple Mail / Yahoo inbox unsubscribe buttons. |
| `GET /api/dev/club/summary` | Dev-only (`DIAGNOSTICS_TOKEN`, 404 in prod) | Aggregate counts only (`totalRecords`, `activeSubscribers`, `unsubscribedCount`, `squareSyncedCount`). Never returns emails or lists. |
| `GET /api/dev/club/outbox?email=...` | Dev-only (`DIAGNOSTICS_TOKEN`, 404 in prod) | Masked subscriber status and captured Sandbox Welcome Email for verification. |

### Safeguards

- **Explicit Consent Only**: Submitting without `consent: true` returns `422 consent_required`. The consent checkbox is unchecked by default on both forms.
- **Checkout Separation**: Placing or paying for an order (`POST /api/checkout`) **never** subscribes a customer to marketing emails.
- **Duplicate Protection**: Re-submitting an actively subscribed email (case-insensitive) returns `200 already_subscribed`, creates no duplicate Square Customer, and sends no duplicate Welcome Email. Re-subscribing after unsubscribing requires fresh explicit consent and skips re-sending the initial welcome email (`welcomeEmailStatus: 'already_sent'`).
- **Sandbox Safety Guard**: When `EMAIL_MODE=sandbox_sink` (default in dev), welcome emails are captured in durable KV and never leave the Worker. Even when `EMAIL_MODE=resend` with `SQUARE_ENVIRONMENT=sandbox`, any non-`@resend.dev` address is automatically redirected to Resend's safe test sink `delivered@resend.dev`.

---

## 3. Owner Campaign Management Guide (No Code Required)

Once connected to the client's production Square account (and Square Marketing subscription):

1. **View Subscriber Counts**: Open **Square Dashboard → Customers → Directory → Groups → "The Matcha Club"**. Every opted-in website signup appears here automatically; unsubscribed contacts are removed automatically.
2. **Create & Schedule Seasonal Campaigns**: Open **Square Dashboard → Marketing → Campaigns → Create Campaign**. Choose **Target Audience → Customer Group → "The Matcha Club"**, pick a template, customize seasonal copy/photography, and send immediately or schedule.
3. **Review Campaign Performance**: In **Square Dashboard → Marketing → Campaigns**, inspect delivered count, open rate, click rate, coupon redemptions, and attributed online/in-store sales.
4. **Alternative — Resend Broadcasts**: If the owner prefers Resend Broadcasts instead of paying for Square Marketing, set `RESEND_AUDIENCE_ID` in Cloudflare Worker secrets/vars; subscribers sync automatically and campaigns can be sent from **Resend Dashboard → Broadcasts** with built-in open/click tracking.

---

## 4. Seasonal 10% Coupon Workflow & Honest Members-Only Security Analysis

### How Coupons Work in Checkout Today
- `POST /api/checkout` sends `checkout_options.enable_coupon: true` to Square `CreatePaymentLink` (verified live in Square Sandbox).
- When Square Marketing is active on the production Square merchant account, the owner creates a **10% off seasonal coupon** directly inside Square Marketing (with expiration date, optional minimum purchase, and redemption limits) and includes it in a campaign sent to `"The Matcha Club"`.
- Customers apply the coupon code on the Square-hosted checkout page; our Phase 3 reconciliation (`reconcileCheckoutOrder`) reads `total_discount_money` and the final `total_money` directly from Square's authoritative Order & Payment records.

### Square Sandbox Limitation
- Square's Sandbox Seller Dashboard does **not** expose the full **Square Marketing** campaign & coupon creation UI (Square Marketing is a production add-on).
- What **was** verified live in Square Sandbox: `CreatePaymentLink` accepts `checkout_options.enable_coupon: true` and our checkout reconciliation accurately handles discounted totals (`total_discount_money` tested in `tests/worker/checkoutApi.test.ts`).

### Important Limitation: Shared Coupon Codes Are NOT Strictly Members-Only
> **Honest Assessment:** If a single shared promotional code (for example, `MATCHA10` or `SPRING10`) is emailed to subscribers, **anyone who receives a forwarded email or guesses/shares the code** can enter it on Square's checkout page — even if they never joined The Matcha Club.

If Art of Matcha wants **strictly members-only** 10% discounts in the future, there are two proven options:
1. **Unique Single-Use Coupon Codes (via Square Marketing)**: Square Marketing campaigns can automatically generate **unique, single-use coupon codes per recipient** when sending an email campaign to `"The Matcha Club"` group. Each code can only be redeemed once.
2. **Server-Side Member-Verified Discount (Custom Future Enhancement)**: Before calling `CreatePaymentLink`, our Worker can verify that the customer's checkout email hash matches an active `'subscribed'` record in `aom:club:sub:<emailHash>` (and optionally limit redemptions per member per season), then attach a Square Catalog `DISCOUNT` (`FIXED_PERCENTAGE: "10.0"`) line to the Square Order server-side. This enforces strict membership without relying on a shareable code.

---

## 5. U.S. CAN-SPAM Compliance, Privacy & Data Retention

| Requirement | Implementation |
|---|---|
| **Accurate Sender Identification** | Emails send from `EMAIL_FROM` (`Art of Matcha <...>`) with `Reply-To` set to `EMAIL_REPLY_TO` (`hello@artofmatcha.example`) and non-deceptive subject lines. |
| **Working One-Click Unsubscribe** | Every welcome email includes both a visible HTML/plain-text unsubscribe link (`/api/club/unsubscribe?token=<256-bit-token>`) and RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` headers. |
| **Immediate Suppression** | Unsubscribing takes effect immediately (well within CAN-SPAM's 10-business-day requirement), updating KV, removing from Square's `"The Matcha Club"` group, and suppressing in Resend Audience. |
| **Valid Physical Postal Address** | Every promotional email footer includes `CAFE_MAILING_ADDRESS`. Currently set to a development placeholder (`mailingAddressApproved: false`) — **the business owner MUST supply their verified street address or PO Box before production marketing launch.** |
| **Data Minimization & Zero PII Leaks** | KV stores only `SHA-256(email)` hashes and masked emails (`h***@example.com`). Structured logs never record raw emails, secrets, or tokens. No public API lists or queries subscriber records. |
| **Retention & Deletion** | Suppression records (`status: 'unsubscribed'`) should be retained indefinitely as hashed suppression markers so unsubscribed addresses are not accidentally re-imported. Upon a formal deletion request, the owner deletes the customer profile in Square Customer Directory and deletes the KV key `aom:club:sub:<emailHash>`. |

---

## 6. Phase 4 Notification Reliability Review & Crash-Recovery Fix (Step 7)

### Bug Found During Audit
In Phase 4's original `worker/notifications/service.ts`:
1. Before calling Resend, the Worker stamped bare `metadata[metaKey] = 'claiming'` onto the Square Order (with **no timestamp or lease expiration**).
2. If the Worker isolate crashed after stamping `'claiming'` and before sending (or before updating metadata to `'sent'`), `'claiming'` stayed on the Square Order forever.
3. Worse, on a subsequent webhook retry, `latest.metadata[metaKey] === 'claiming'` was treated as `status = 'sent'` and saved to KV — **permanently losing the customer's email without ever sending it**.

### Fix Implemented
1. **Timestamped Leased Claims (`claiming:<epochMs>`, 30-second TTL)**:
   - `worker/notifications/service.ts` now writes `claiming:<Date.now()>` and checks `isClaimLeaseActive()`.
   - If another isolate holds an active lease (`< 30s` old), `sendOrderNotification()` returns `status: 'pending'` (**never** falsely marks `'sent'`), and `processSquareWebhook()` returns `503` so Square retries cleanly.
   - If an isolate crashed after claiming and `>= 30s` have elapsed, the expired lease is safely taken over and sent with the **identical deterministic Resend `Idempotency-Key` (`aom-email-<orderNo>-<kind>`)**, ensuring Resend deduplicates even if the crashed Worker actually reached Resend right before dying.
2. **Immediate Claim Release + Durable Recovery Outbox**:
   - On any Resend delivery failure, the claim is immediately released to `failed:<epochMs>` and the job is enqueued in Cloudflare KV (`aom:notif:pending_queue`).
3. **Automatic Cron Recovery (`worker/index.ts` `scheduled()` + `wrangler.jsonc` `triggers.crons`)**:
   - Every 5 minutes (`*/5 * * * *`), Cloudflare Workers invokes `scheduled()` → `drainPendingNotifications()`, which sweeps `aom:notif:pending_queue`, reconciles against Square, recovers any crashed or transiently failed notifications, and dequeues them once confirmed sent.

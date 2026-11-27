# Art of Matcha — Business Owner & Staff Operations Guide

This guide explains how to operate **Art of Matcha** as a café owner and staff team in the **Private Development Environment** (connected to real Square Sandbox APIs, Cloudflare KV, and Cloudflare SQLite Durable Objects), while keeping the separate **Public Portfolio Demo (`PUBLIC_DEMO_MODE=true`)** completely isolated for anonymous portfolio visitors.

> **Safety notice:** All credentials, orders, payments, refunds, and email captures in this environment use **Square Sandbox (`connect.squareupsandbox.com`)** and fictional test customers. Production payments and live customer emailing remain disabled.

---

## 1. Two Environments — Clear Separation

| Mode | Command | Square API | Orders / Payments / Refunds | Reservations | Staff Portal (`/staff`) |
|---|---|---|---|---|---|
| **Private Dev / Business Ops** | `npm run dev:api` | **Real Square Sandbox** (`SQUARE_LOCATION_ID`) | Real Square Sandbox Orders, Payment Links, Payments & Refunds + local KV | Real SQLite Durable Object (`ReservationLedgerDO`) | Live Operations Console (Orders, Reservations, Catalog, Sales, Emails) |
| **Public Portfolio Demo** | `npm run preview:demo` | None (zero external calls) | Simulated browser-only checkout (`Demo — No payment processed`) | Browser-session demo (`DEMO-RES-...`) | Interactive Browser-Isolated Owner Demo (`StaffShowcase`) |

---

## 2. How to Open & Inspect the Square Sandbox Seller Dashboard

Every real test order, payment, refund, and catalog edit made in Private Dev is stored directly inside your **Square Sandbox Merchant Account** (the location configured in `SQUARE_LOCATION_ID`):

1. Sign in to the **Square Developer Console** at `https://developer.squareup.com/apps`.
2. In the left sidebar, click **Sandbox test accounts** (or scroll to **Sandbox Test Accounts** on the Developer Dashboard).
3. Find the **Default Test Account** (matching your `SQUARE_LOCATION_ID` in `.dev.vars`) and click **Square Dashboard** (button labeled **Open** / **Launch Sandbox Dashboard**).
   - *Tip:* This opens `https://squareupsandbox.com/dashboard/` authenticated as the sandbox merchant. Keep this tab open in the same browser profile.
4. Where to inspect each live operational record inside the Sandbox Seller Dashboard:
   - **Pickup Orders:** Left navigation → **Orders** → **Order Manager** (filter by **Upcoming**, **Active**, or **Completed**). Look for orders referencing `AOM-...` with item modifiers (`Oat Milk`, `Light`, `Extra Matcha Shot`), pickup timestamps, and fulfillment states (`PROPOSED`, `RESERVED`, `PREPARED`, `COMPLETED`, `CANCELED`).
   - **Payments & Refunds:** Left navigation → **Payments** → **Transactions**. Click any transaction to inspect the Square Payment ID, card brand/last-4 (`4111` / `1111`), itemized receipt, tax, and linked Refund records.
   - **Menu & Pricing / Sold-Out:** Left navigation → **Items & orders** → **Items** → **Item library**. Every price update or location-availability ("Sold Out") edit made from `/staff` → **Menu & Sold-Out** updates these exact Square Catalog objects immediately (and edits made in Square Dashboard flow to `/api/menu` within 60 seconds).
   - **Sales Reports:** Left navigation → **Reports** → **Sales summary** and **Item sales**.

---

## 3. Square Sandbox Charges vs. Real Bank Deposits

- **In Square Sandbox:** Test cards (`cnon:card-nonce-ok` / `4111 1111 1111 1111`) authorize and settle immediately as **`COMPLETED`** test payments, and Square Refunds create real **`PENDING` / `COMPLETED`** Sandbox refund records. **No real money moves, and no bank account receives a deposit.**
- **In Production (when launching for a real café):** Square collects card funds, deducts its merchant processing fee (typically ~2.6% + 10¢ in-person or 2.9% + 30¢ online), and deposits net proceeds into the café's verified business checking account on Square's payout schedule (typically next business day, or Instant Transfer for a fee). Refunds automatically debit the merchant's Square balance or linked bank account.

---

## 4. Operating the Café via `/staff`

Start the local Worker (`npm run dev:api`) and frontend (`npm run dev`), then visit `http://localhost:5173/staff` (or `http://127.0.0.1:8787/staff` after `npm run build`).

In local development, select any of the 5 role accounts on the local dev sign-in screen (sets an `HttpOnly` session cookie; zero secrets are ever exposed to browser JavaScript):

| Staff Member (Fictional) | Role | Pickup Orders | Refunds | Menu & Sold-Out | Sales Report | Email Previews | Reservations |
|---|---|---|---|---|---|---|---|
| `sophia.bennett@artofmatcha.example` | **Owner** | View & Update | Yes | Yes | Yes | Yes | Full + Settings/Export |
| `emma.collins@artofmatcha.example` | **Café Manager** | View & Update | Yes | Yes | Yes | Yes | Full + Block Dates/Audit |
| `lucas.carter@artofmatcha.example` | **Shift Lead** | View & Update | No | No | No | No | View & Update Status |
| `mia.parker@artofmatcha.example` | **Host** | Read-only | No | No | No | No | View & Update Status |
| `noah.wilson@artofmatcha.example` | **Barista** | View & Update | No | No | No | No | Read-only |

### Daily Pickup Order Workflow (Built-in Safety Guards)
1. **Unpaid orders (`awaiting_payment` / `payment_failed`)** are visibly badged and **hard-blocked server-side (`422 payment_required`)** from entering preparation. Staff can cancel an abandoned unpaid order before prep, but can never accidentally make drinks for an unpaid order.
2. **New verified paid orders (`paid`)** appear with their Square Payment ID, full drink customizations, barista notes, and pickup time.
3. Barista/Owner clicks **Start Preparing** (`paid → preparing`) → **Mark Ready for Pickup** (`preparing → ready_for_pickup`, transitioning Square fulfillment to `PREPARED` and triggering the Ready-for-Pickup email) → **Mark Picked Up** (`ready_for_pickup → completed`).
4. **Simultaneous edits:** Every transition carries `expectedVersion` (Square Order version). If two tablets tap the same order concurrently, the second receives a safe `409 version_conflict` prompt and refreshes automatically.
5. **Refunds:** Owner or Café Manager clicks **Issue Refund** on any verified paid order to execute a real Square `POST /v2/refunds` call. Double-refunds are blocked (`409`).

---

## 5. Testing Customer Emails (Sandbox Sink vs. Real Resend Delivery)

- **Default in Dev (`EMAIL_MODE=sandbox_sink`):** Every transactional & marketing email (**Order Confirmation**, **Ready for Pickup**, **Table Reservation Confirmation/Updated/Cancelled**, and **Matcha Club Welcome**) is rendered with its real HTML/text template, saved to the durable Sandbox Email Preview Log, and inspectable right inside `/staff` → **Email Previews**. **No email is sent to any external inbox in this mode.**
- **How email states are labeled across the UI:**
  - **Email preview generated (Sandbox Sink)** — template rendered and stored locally in `/staff → Email Previews`; nothing sent externally.
  - **Email accepted by provider** — Resend's `POST /emails` API returned `200 OK` with a provider message ID (`id`). This means Resend accepted the message for queuing, **not** yet that the recipient's inbox accepted it.
  - **Email delivered (confirmed)** — the recipient mail server accepted the message and Resend confirmed delivery via a delivery event / webhook (`email.delivered`).
  - **Email failed** — the provider rejected the message (e.g. unverified domain, bounce, invalid key) or a network error occurred.

### Preparing & Testing Real Email Delivery with Resend (Owner Setup Checklist)

Do **not** enable live sending until you are ready to test with your own authorized inbox. Never send test emails to real customers or fictional `@example.com` addresses.

1. **Create a Resend Account:** Sign up at `https://resend.com` (free tier includes 3,000 emails/month and 100 emails/day).
2. **Add & Verify Your Authorized Sending Domain:**
   - In the Resend Dashboard → **Domains** → click **Add Domain** (e.g., `mail.your-cafe-domain.example` or `your-cafe-domain.example`).
   - Add the exact DNS records Resend provides at your DNS host (Cloudflare DNS):
     - **DKIM (`TXT` or `CNAME` records):** Cryptographically signs outgoing emails.
     - **SPF (`TXT` / `MX` return-path record):** Authorizes Resend's mail servers to send for your domain.
     - **DMARC (`TXT` at `_dmarc.your-cafe-domain.example`):** Recommended policy (e.g. `v=DMARC1; p=quarantine; rua=mailto:dmarc@your-cafe-domain.example`).
   - Click **Verify DNS Records** in Resend and wait until status shows **Verified**.
3. **Create a Scoped API Key:**
   - Resend Dashboard → **API Keys** → **Create API Key** → grant **Sending access** scoped to your verified domain → copy the `re_...` key once.
4. **Configure Local `.dev.vars` (never commit secrets to git):**
   ```ini
   EMAIL_MODE=resend
   RESEND_API_KEY=re_your_scoped_key_here
   EMAIL_FROM="Art of Matcha <hello@your-cafe-domain.example>"
   EMAIL_REPLY_TO="hello@your-cafe-domain.example"
   ```
   *(For production Cloudflare Workers, store `RESEND_API_KEY` via `npx wrangler secret put RESEND_API_KEY --env production`, and set `EMAIL_MODE=resend` + `EMAIL_FROM` in production vars.)*
5. **Run an Authorized Welcome Email Test to Your Own Test Inbox:**
   - Note: While `SQUARE_ENVIRONMENT=sandbox`, the Worker's built-in Sandbox safety guard automatically routes non-`@resend.dev` recipients to Resend's safe test sink `delivered@resend.dev` so fictional addresses cannot be accidentally emailed.
   - To verify the Resend API pipeline safely while staying in Sandbox, submit `delivered@resend.dev` in **Join the Club** (or inspect Resend's simulated test addresses like `bounced@resend.dev` to verify failure handling).
   - Once you have a verified real domain and want to test arrival in your own personal test inbox, send a test email from a production-configured staging Worker (or Resend Dashboard → **Emails** → **Send Test**) strictly to **your own authorized email address**.
6. **Inspect Provider Events, Failures & Delivery Status:**
   - Open **Resend Dashboard → Emails** and click the message ID to inspect the full timeline: **Sent / Accepted** → **Delivered** (or **Bounced** / **Complained** / **Suppressed** with exact SMTP diagnostic codes).
   - **Accepted vs. Delivered:** An HTTP `200` from Resend only proves the message was **accepted by provider** for delivery. True **delivered** confirmation comes from the recipient server (shown in Resend's event log and optionally pushed back to your app via a verified Resend Webhook subscribed to `email.delivered`, `email.bounced`, and `email.complained`).

---

## 6. Running the Automated "Day in the Life" Live Acceptance Test

With `npm run dev:api` running locally (connected to your configured Square Sandbox location), execute:

```bash
npm run ops:day
```

This runs the complete live verification suite (`scripts/day-in-the-life.mjs`) covering all payment edge cases, morning paid pickup fulfillment, afternoon SQLite Durable Object reservations, evening Square Catalog price & sold-out sync (automatically restored to approved prices), real Square Sandbox refunds, live Square Sales reporting, and email preview auditing.

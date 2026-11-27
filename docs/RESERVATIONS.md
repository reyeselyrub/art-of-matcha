# Art of Matcha — Table Reservations Architecture, Operations & Launch Guide (Phase 6)

---

## 1. Reservation Platform Evaluation & Architecture Recommendation

Before writing code, we compared major restaurant reservation platforms against a lightweight custom transactional backend for a small specialty matcha café with tight per-ticket margins ($7–$15 drinks):

| Option | Monthly Cost (per location) | Per-Cover / Network Fees | Website Integration & Custom UI | Public Booking API | Staff Dashboard & Floor Plan | Verdict for Art of Matcha |
|---|---|---|---|---|---|---|
| **Resy / Tock** *(Amex unified)* | **$289–$459/mo** | $0 standard (2–3% prepaid) | Drop-in JS/iFrame widget | Enterprise partner approval only (no self-serve public API) | Full hospitality floor plan & CRM | **Too expensive** ($3,468–$5,508/yr per café) for a small matcha café |
| **OpenTable** | **$149/mo Basic**, **$299/mo Core**, **$499/mo Pro** | **$1.00–$1.50/diner** network; Basic widget $0.25/cover or +$49/mo | Drop-in JS/iFrame widget | Enterprise partners only (no self-serve public API) | Mature host stand & marketplace | **Too expensive**; per-cover fees erode café beverage margins |
| **Eat App** | Free (≤100 guests/mo); **$69–$99/mo Lite**, $199/mo Core | $0 commission | Embeddable widget | Limited to higher plans | Modern host stand, Google/IG booking | Good paid fallback if owner later wants a dedicated host-stand iPad app |
| **Yelp Guest Manager** | **$129–$159+/mo** | Varies / ad bundles | Yelp widget | Restricted | Waitlist + Yelp integration | High cost; often tied to annual contracts / Yelp ad spend |
| **GloriaFood** | *Discontinued* | — | — | — | **End-of-Life April 30, 2027** (no new sign-ups) | **Do not adopt** |
| **TableAgent** | **$0/mo core** (~$20–$29/mo SMS add-on) | $0 | Basic embed widget / external booking link | No public REST API | Basic web host book | Viable **$0 third-party dashboard** if owner prefers an off-the-shelf host UI |
| **Square Bookings API** | Free basic; **$29–$69/mo** Plus/Premium for seller API | $0 | Custom API possible | Public API, **but built for salons/staff appointments — does NOT model restaurant tables or party sizes** | Appointment calendar, not dining room tables | Poor fit for table seating / party-size inventory |
| **Custom Cloudflare Durable Object (SQLite)** *(Implemented + External Provider Switch)* | **$0–$5/mo** (included in Cloudflare Workers Paid $5/mo + Resend free/existing tier) | **$0** | **100% native Art of Matcha UI** (zero redesign, zero iframe) | Full REST API + Staff Management API | Staff API ready; plus **1-switch `external_provider` mode** if owner chooses TableAgent / Eat App / Resy / OpenTable | **Recommended:** Zero recurring reservation SaaS overhead, atomic double-booking protection, and instant switch to any official third-party provider if desired |

### Chosen Dual-Mode Architecture
1. **Default (`RESERVATIONS_MODE=custom_do`)**: Per-location **Cloudflare SQLite Durable Object (`ReservationLedgerDO`)** bound via `RESERVATION_LEDGER` (`new_sqlite_classes: ["ReservationLedgerDO"]` in `wrangler.jsonc`).
   - **Never uses Cloudflare KV to prevent double bookings.** Each café location routes to its own single-threaded Durable Object (`idFromName("loc:" + locationId)`) with local SQLite and synchronous atomic transactions (`ctx.storage.transactionSync`). Simultaneous requests for the last table serialize atomically — exactly one commits, all others receive `409 slot_unavailable`.
2. **External Provider Mode (`RESERVATIONS_MODE=external_provider`)**: If the café owner later prefers an established host-stand dashboard (e.g., TableAgent at $0/mo, Eat App at $69–$99/mo, or Resy/OpenTable), setting `RESERVATIONS_MODE=external_provider` and supplying their approved `bookingUrl` in `RESERVATION_POLICIES_JSON` immediately switches the "Reserve a table" button on `LocationsPage` to open the provider's official booking experience without redesigning the site.

---

## 2. Costs & Subscription Requirements

| Component | Development / Sandbox | Production Estimate |
|---|---|---|
| Cloudflare Workers + Durable Objects (SQLite) | $0 (local Wrangler dev) | **$5/month** Workers Paid plan (generous included DO requests & SQLite storage; typical small café stays within included quota) |
| Transactional Emails (Resend — reused from Phase 4) | $0 (`sandbox_sink` / Resend test sink) | **$0/month** Free tier (up to 3,000 emails/mo) or $20/mo Pro |
| Optional External Provider (if owner prefers) | $0 | TableAgent $0/mo; Eat App $69–$99/mo; OpenTable $149–$299+/mo; Resy $289+/mo |

---

## 3. Business Owner Setup & Pending Approvals (Required Before Production)

Currently, **The Blush House** and **The Greenhouse** are fictional concept locations in `src/data/content.ts`. By design, default Sandbox placeholder policies carry `isPlaceholderConfig: true` and are **hard-blocked in production (`APP_ENV=production` → `503 reservations_not_configured`)** so fictional availability is never displayed to live customers.

Before activating production reservations, the café owner must confirm and provide:
1. **Operational Locations**: Confirm whether 1 café or 2 cafés are actually open (set `operational: true/false` per location).
2. **Verified Physical Addresses, Phone Numbers & Timezones** (IANA format, e.g., `America/Chicago`).
3. **Real Weekly Reservation Hours & Holiday Closures** (and last-seating cutoff before closing).
4. **Actual Physical Table Inventory**: Exact table IDs/labels and `minSeats` / `maxSeats` per table, seating durations (standard vs. large party), and turnover/cleaning buffer minutes.
5. **Cancellation Policy**: Self-service cancellation/modification cutoff (default 120 minutes / 2 hours).
6. **Provider Choice**: Confirm using the built-in Cloudflare Durable Object engine (`custom_do`) **or** provide the official external provider booking URL (`external_provider`).
7. **Production Secrets**: Configure `STAFF_API_TOKEN` via `npx wrangler secret put STAFF_API_TOKEN --env production` and set approved `RESERVATION_POLICIES_JSON` with `"isPlaceholderConfig": false`.

---

## 4. Website Integration (Design Preserved)

- **Locations Page (`src/pages/locations/LocationsPage.tsx`)**: Preserves `LocationsPage.module.css`, all photos, arch frames, script notes, and editorial layout.
  - Fetches `GET /api/reservations/locations`.
  - Enables **"Reserve a table"** only for operational locations, opening the mobile-responsive `ReservationDrawer` (`src/features/reservations/ReservationDrawer.tsx`) — or opening the official provider URL in `external_provider` mode.
  - Shows a clear **Sandbox Preview** banner whenever `isPlaceholderConfig === true`, and never displays fabricated slots.
- **Guest Self-Service Management Page (`/reservation/:reference?token=...`, `src/pages/reservation/ReservationPage.tsx`)**: Allows guests to view confirmed details, modify date/time/party size/special requests against live availability, or cancel within policy (immediately freeing the table).

---

## 5. Reservation Management (Staff / Owner Dashboard & API)

Staff access `/staff` via **Cloudflare Access Zero Trust (`Cf-Access-Jwt-Assertion`, RS256 JWKS verification)** mapped to 5-role RBAC (Owner, Café Manager, Shift Lead, Host, Barista) — with dev-only `HttpOnly` preview cookies in local development (`404` in production) and optional server-to-server `Authorization: Bearer <STAFF_API_TOKEN>` (constant-time comparison) for non-browser automation. See [`STAFF_DASHBOARD.md`](STAFF_DASHBOARD.md).

| Method & Endpoint | Capability |
|---|---|
| `GET /api/staff/reservations?locationId=&date=&from=&to=&status=` | View upcoming (30-day), single-date, or date-range reservations, guest details, assigned tables, special requests, blocked dates, and current table/hours/cutoff settings |
| `GET /api/staff/reservations/export?locationId=&format=csv\|json` | Owner-only filtered export (plus client-side CSV & OOXML `.xlsx` workbook export in `/staff`) with spreadsheet formula-injection sanitization |
| `PATCH /api/staff/reservations/:reference/status` | Update status: `confirmed`, `seated`, `completed`, `no_show`, or `cancelled` (staff cancellation overrides cutoff and sends cancellation email) |
| `POST /api/staff/reservations/:locationId/blocked-dates` | Block an unavailable date (holiday, private event) with optional public reason |
| `DELETE /api/staff/reservations/:locationId/blocked-dates/:date` | Re-open a previously blocked date |
| `PATCH /api/staff/reservations/:locationId/settings` | Dynamically update table inventory/capacities (`tables`), separate walk-in vs. weekly reservation hours (`weeklyHours`), and `lastSeatingMinutesBeforeClose` (`0–180 min`) stored in SQLite |

---

## 6. Customer Notifications

Reuses the Phase 4 Resend / Sandbox Sink pipeline (`worker/reservations/emails.ts`):
- **Reservation Confirmation Email**: Branded Art of Matcha HTML + plain text with reference, location, date & local time, party size, assigned table, special requests, direct tokenized Manage/Modify/Cancel URL, and café contact info.
- **Reservation Updated Email**: Sent automatically on guest modifications.
- **Reservation Cancelled Email**: Sent automatically on guest or staff cancellations.
- **Optional Reminder Support**: `sendReservationEmail(..., kind: 'reservation_reminder')` is ready for scheduled reminder dispatch.
- **Strict Marketing Separation**: Reservation emails are strictly transactional and **never** opt customers into The Matcha Club marketing list.

---

## 7. Security & Privacy Controls

- **Atomic Double-Booking Prevention**: Per-location single-threaded SQLite Durable Object (`ctx.storage.transactionSync`) with interval overlap detection (`starts_at_ms < reqBlockedUntilMs AND blocked_until_ms > reqStartMs`) including turnover buffers.
- **Zero KV Concurrency Fallback**: If `RESERVATION_LEDGER` is unbound, booking/availability fails safely with `503 reservations_storage_unavailable`.
- **Cryptographic Guest Access**: 256-bit random manage tokens are SHA-256 hashed before SQLite storage; customer `GET`/`PATCH`/`POST cancel` verify via constant-time hex comparison (`401`/`403` otherwise).
- **Idempotency & Conflict Detection**: `UNIQUE(idempotency_key)` + payload SHA-256 fingerprint (`200` replay on identical retry, `409 idempotency_conflict` on payload mismatch).
- **Abuse Protection**: Per-IP rate limiting (`10 req / 10 min` create/modify/cancel; `60 req / min` reads), strict input validation, hidden honeypot field, and zero raw guest emails/phones/tokens in structured logs.

---

## 8. Testing & Verification Summary

- **Automated Tests (`tests/worker/reservationsApi.test.ts` — real `node:sqlite` + `ReservationLedgerDO`)**: Verified available slots, best-fit table assignment, 15-min turnover buffer, simultaneous 5-way concurrent race (`Promise.all` → 1 confirmed, 4 rejected `409`), idempotency replay & conflict, closed days, invalid dates, owner-blocked dates, multi-location isolation (`blush` vs `greenhouse`), guest token auth, modification + cancellation freeing capacity + 2h cutoff policy, staff auth/status/settings, Resend Sandbox `delivered@resend.dev` guard, zero marketing auto-subscribe, production placeholder hard-block (`503`), and external provider mode.
- **Historical Phase 6 Local Cloudflare Wrangler SQLite Durable Object Check (`npm run reservations:check`):** Previously executed end-to-end against local `workerd` with real `ReservationLedgerDO` SQLite storage, concurrent HTTP booking race, idempotent replay, modification, cancellation releasing capacity, staff auth/listing, and Sandbox email outbox capture (requires a running local `npm run dev:api` instance to re-run).
- **Not Yet Tested Live**: Production deployment, real Resend live-domain delivery to real guests, or a paid third-party provider account (no subscriptions purchased, no production deployment performed).

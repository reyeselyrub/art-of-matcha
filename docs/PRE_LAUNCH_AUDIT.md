# Art of Matcha — Phase 7 Pre-Launch Audit, Security Review & Client Handoff Guide

This document is the authoritative pre-launch readiness report, security audit, staff-workflow review, business-owner configuration checklist, and operational handoff guide for **Art of Matcha**.

> **Current Status (Updated 2026-11-27):** Development, Square Sandbox integration, `/staff` 5-role RBAC & Owner Dashboard (with CSV/XLSX exports and business-hours management), Public Portfolio Demo isolation (`env.demo`), and Stage 1.2 security remediation are complete (**26 Vitest 4 suites / 219 automated tests passing**, **0 `npm audit` vulnerabilities** on Vite 7 / Vitest 4). Historical Phase 7 baseline notes (`180/180` tests and pre-dashboard findings) are preserved below with their subsequent resolution status clearly marked. **NOT deployed to production** and **NOT yet cleared for live customer traffic** until the external merchant prerequisites in Sections 4–6 are configured.

---

## 1. Google Maps Directions Implementation

- **Single Source of Truth (`worker/locations/config.ts` + `GET /api/locations`)**:
  - Uses official **Google Maps Directions URLs** (`https://www.google.com/maps/dir/?api=1&destination=<address>[&destination_place_id=<placeId>]`), which open the native Google Maps app on iOS/Android and web directions on desktop with **zero Google Maps Platform API billing or key management**.
  - **No invented addresses:** Until the café owner supplies verified physical addresses and/or Google Maps Place IDs via `CAFE_LOCATIONS_JSON` with `"addressApproved": true`, `directionsUrl` is `null` and `operational` is `false`.
  - **Selected Pickup Location Accuracy:** Both `OrderPage.tsx` and transactional pickup emails (`worker/notifications/templates.ts`) resolve `directionsUrl` from the **selected pickup location** (`blush` vs `greenhouse`)—hardcoded default fallback URLs to fictional neighborhoods have been removed.
  - **Locations Page (`src/pages/locations/LocationsPage.tsx`)**: Renders live **Get Directions** buttons only when `addressApproved === true` and `directionsUrl` is present; displays verified address, hours, phone, and contact email when approved, and honestly labels unapproved concept cafés as fictional/pending.

---

## 2. Reservation Staff Workflow Assessment (Historical Phase 7 Finding — Subsequently Resolved)

> **Resolution Update (Production Prep 1 & Owner Dashboard):** The Phase 7 browser-UI and RBAC gaps documented below were **resolved** by implementing the `/staff` Staff & Owner Operations Dashboard, server-side Cloudflare Access `RS256` JWKS JWT verification, 5-role RBAC (Owner, Café Manager, Shift Lead, Host, Barista), persistent SQLite `reservation_audit_log`, CSV/OOXML `.xlsx`/JSON exports, and the isolated Public Owner Demo (`env.demo`). See [`STAFF_DASHBOARD.md`](STAFF_DASHBOARD.md). Only external Cloudflare Access tenant provisioning and owner-approved employee email lists remain before production launch.

### Historical Audit of Phase 6 Staff APIs (Pre-Dashboard Baseline)
The Phase 6 Worker exposes authenticated staff REST endpoints (`GET /api/staff/reservations`, `GET /api/staff/reservations/export`, `PATCH /api/staff/reservations/:reference/status`, `POST/DELETE /api/staff/reservations/:locationId/blocked-dates`, `PATCH /api/staff/reservations/:locationId/settings`) protected by Bearer `STAFF_API_TOKEN`.

### Usability & Security Gaps Identified
| Capability | Current State | Gap / Assessment |
|---|---|---|
| Booking calendar UI | **API only** (no browser dashboard) | Café employees cannot view today's reservations or mark guests seated/no-show without developer tools (`curl`/Postman) |
| Staff login & individual accounts | Single shared `STAFF_API_TOKEN` | No per-employee login; `STAFF_API_TOKEN` must **never** be placed in frontend code |
| Role-based permissions (Owner vs. Host) | Not implemented | Any holder of `STAFF_API_TOKEN` can both seat guests and alter table inventory/hours |
| Employee access revocation | Manual full token rotation | Revoking one departing employee requires rotating the shared token for everyone |
| Audit logging | Structured Worker logs only (no persistent per-actor SQLite audit table) | Cannot trace *which* employee cancelled a reservation or changed hours |
| Data backup / export | **Implemented in Phase 7** (`GET /api/staff/reservations/export?format=json|csv`) | Formula-injection-safe CSV & full JSON export available |

### Classification: **LAUNCH BLOCKER** (for `RESERVATIONS_MODE=custom_do`)
We **intentionally did NOT** add an insecure client-side password gate or embed `STAFF_API_TOKEN` in React. Before enabling live table reservations in production, choose one of two clean, secure paths:

1. **Smallest Secure Custom Path (Recommended if staying on $5/mo Cloudflare DO):**
   - Enable **Cloudflare Access (Zero Trust — Free up to 50 users)** on `/staff*` and `/api/staff/*` with Google Workspace / email OTP login for each employee.
   - Verify the `Cf-Access-Jwt-Assertion` header inside the Worker, map employee emails to `owner` (settings, blocked dates, exports) vs. `host` (view calendar, seat/complete/no-show/cancel), record actor email + timestamp in a SQLite `reservation_audit_log` table, and serve a minimal `/staff` calendar page. Revoking a departing employee is 1 click in Cloudflare Access.
2. **Zero-Maintenance Third-Party Dashboard Path (`RESERVATIONS_MODE=external_provider`):**
   - Owner creates an account with **TableAgent** ($0/mo) or **Eat App** ($69–$99/mo) and provides the official booking URL in `RESERVATION_POLICIES_JSON`. Employees use the provider's native host dashboard with zero custom auth maintenance.

---

## 3. Production Security Review (Findings by Severity)

| Severity | Area | Finding | Status |
|---|---|---|---|
| **RESOLVED (Code) / Config Pending** | Staff Reservations UI & Auth | *Historical Phase 7 finding:* No browser staff dashboard; single shared `STAFF_API_TOKEN` lacked per-employee RBAC, audit actor trail, and 1-click revocation. | **RESOLVED in Production Prep 1 & Owner Dashboard** — `/staff` UI, Cloudflare Access `RS256` JWT verification, 5-role RBAC, SQLite `reservation_audit_log`, and CSV/XLSX/JSON exports implemented ([`STAFF_DASHBOARD.md`](STAFF_DASHBOARD.md)). External Cloudflare Access tenant (`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`) and owner-approved `STAFF_*_EMAILS` still required before live launch. |
| **BLOCKER (External Config)** | Production KV Binding (`wrangler.jsonc`) | `wrangler.jsonc` `env.production` does not declare a production `CHECKOUT_STORE` KV namespace ID (Cloudflare does not inherit top-level `kv_namespaces` into named environments). | **Mitigated + External Prerequisite Documented** — production KV guard in `subscribeToClub()` (`503`), `kv` & `reservationsLedger` checks in `/api/health`, and required production KV namespace provisioning documented before deploy. |
| **MEDIUM (Fixed)** | Plaintext Token in KV (`worker/checkout/store.ts`) | `StoredIdempotencyEntry` previously persisted raw customer `accessToken` in KV for 7 days. | **FIXED in Phase 7** — removed `accessToken` from `StoredIdempotencyEntry`; deterministic HMAC derivation re-generates the token on idempotent retry (verified by test). |
| **MEDIUM (Fixed)** | Directions Default & Search URL | `OrderPage.tsx` fell back to a hardcoded Blush House search URL; checkout emails used `/maps/search/` for fictional names. | **FIXED in Phase 7** — unified `worker/locations/config.ts` generates official `/maps/dir/?api=1&...` URLs per selected location only when owner-approved. |
| **MEDIUM (Fixed)** | CSV Export Formula Injection | Exporting guest names/notes to CSV could execute Excel formulas (`=`, `+`, `-`, `@`). | **FIXED in Phase 7** — `csvSafeCell()` neutralizes leading formula characters (verified by test). |
| **MEDIUM (Operational)** | Edge Rate Limiting (`worker/http/rateLimit.ts`) | In-memory per-isolate sliding window resets on cold starts and does not coordinate globally across PoPs. | **Open Production Task** — layer Cloudflare WAF Rate Limiting Rules on `/api/checkout`, `/api/club/subscribe`, `/api/reservations` before launch. |
| **LOW (Resolved in Stage 1.2)** | Dependency Audit (`npm audit`) | *Historical Phase 7 finding:* 6 vulnerabilities existed in dev-only build/test packages (`vitest@2.1.9`, `vite@5.4.21`, `tinypool`, `esbuild`, `@vitest/mocker`, `vite-node`). | **RESOLVED in Stage 1.2 (2026-11-27)** — upgraded to `vite@7.3.8`, `@vitejs/plugin-react@5.2.0`, and `vitest@4.1.12`; both `npm audit` and `npm audit --omit=dev` report **0 vulnerabilities**. |
| **VERIFIED** | Payments, Webhooks, Notifications, Consent, DO Concurrency, Logging | Server-side Square payment verification (`COMPLETED` + amount + location + `net_amount_due === 0`), HMAC-SHA256 constant-time webhook verification, 30s leased notification claims + cron crash recovery, explicit consent-only marketing, atomic SQLite DO transactions, and structured PII/secret redaction in `worker/lib/log.ts` all verified. | **Verified** |

---

## 4. Business Owner Configuration Checklist (Required Inputs — Do Not Invent)

Before production launch, the café owner must review and supply:

1. **Verified Café Locations & Addresses (`CAFE_LOCATIONS_JSON`)**:
   - Confirm whether 1 or 2 locations are open (`The Blush House`, `The Greenhouse`, or real café name(s)).
   - Exact street address(es) and optional Google Maps Place ID(s) (`ChIJ...`).
   - Verified public phone number(s), contact email (`hello@...`), and IANA timezone(s).
2. **Menu & Modifier Prices**:
   - Confirm all 11 products, milk upcharges, sweetness levels, and add-on prices in the **live Square Catalog** (mapped via `aom_id` custom attributes).
3. **Opening Hours & Pickup Preparation Policy**:
   - Real weekly opening/closing hours, closed holidays, base prep time (e.g., 10 min), large-order scaling, order cutoff before close, and explicit sign-off replacing development pickup placeholders (`businessApproved: true`).
4. **Sales Tax Configuration**:
   - Configure and enable location sales tax rules inside **Square Dashboard → Account & Settings → Taxes** (applied automatically by Square `auto_apply_taxes: true`).
5. **Refund, Cancellation & No-Show Policies**:
   - Confirm online order refund process (handled in Square Dashboard) and table reservation cancellation cutoff (default 2 hours).
6. **Table Inventory & Seating Policy (if enabling reservations)**:
   - Exact physical table list (`id`, `label`, `minSeats`, `maxSeats`), seating durations, turnover buffer, OR choice of third-party provider (`TableAgent` / `Eat App` / `Resy` / `OpenTable`) booking URL.
7. **Square Merchant Account & POS/KDS Hardware**:
   - Production Square account credentials (`SQUARE_APPLICATION_ID`, `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`), live webhook subscription pointing to `https://<domain>/api/webhooks/square` (`SQUARE_WEBHOOK_SIGNATURE_KEY`, `SQUARE_WEBHOOK_NOTIFICATION_URL`), and live test order on physical POS/KDS/kitchen printer.
8. **Email Sender Domain & CAN-SPAM Postal Address**:
   - Verify café domain DNS (`SPF`, `DKIM`, `DMARC`) in Resend (`EMAIL_FROM`, `RESEND_API_KEY`, `EMAIL_MODE=resend`).
   - Supply verified physical mailing address (`CAFE_MAILING_ADDRESS`) for CAN-SPAM marketing footers.
   - Optionally enable Square Marketing (or set `RESEND_AUDIENCE_ID`) for seasonal campaigns & coupons.
9. **Domain, Cloudflare Account & Security Secrets**:
   - Client-owned Cloudflare account + custom domain DNS, production KV namespace ID bound in `wrangler.jsonc` under `env.production`, Cloudflare Turnstile keys (`TURNSTILE_SECRET_KEY`), Cloudflare WAF rate limiting rules, and staff auth decision (Cloudflare Access vs. external reservation provider).

---

## 5. Operations: Monitoring, Recovery & Reservation Data Backup

- **Liveness & Binding Monitoring**: Poll `GET https://<domain>/api/health` every 1–5 minutes (UptimeRobot / Cloudflare Health Checks); alert if HTTP != 200 or any check (`config`, `square`, `kv`, `reservationsLedger`) is not `ok` / `configured`.
- **Log Monitoring**: Workers Observability is enabled (`"observability": { "enabled": true }`); monitor for `5xx` responses, `webhook_signature_invalid`, `notification_send_failed`, and `cron_notifications_drained`.
- **Automatic Notification Crash Recovery**: Cron trigger `*/5 * * * *` invokes `worker.scheduled()` → `drainPendingNotifications()`, recovering any transactional email interrupted by an isolate crash or transient Resend outage.
- **Reservation Backup / Export Strategy**: Schedule or run authenticated `GET /api/staff/reservations/export?locationId=<id>&format=json` (full relational snapshot including reservations, blocked dates, tables, hours) or `format=csv` (spreadsheet-safe) and archive encrypted copies outside Cloudflare.

---

## 6. Production Readiness Matrix

### Verified & Ready (Sandbox / Local Workerd Scope)
- React 18 + Vite 7 + Vitest 4 storefront, 235×2 hero frames, 11 product photos, animated basket, and editorial styling intact (`219/219` automated tests passing, `0` npm audit vulnerabilities).
- `/staff` Staff & Owner Operations Dashboard with Cloudflare Access `RS256` JWT verification, 5-role RBAC, pickup order fulfillment & refunds, menu pricing/sold-out controls, sales reporting, formula-safe CSV & OOXML `.xlsx` exports, business-hours / last-seating cutoff editor, persistent SQLite audit log, and isolated Public Portfolio Demo (`env.demo`).
- Square Catalog sync (`11` products / `53` objects), server-side cart quoting, pickup scheduling & production placeholder lock.
- Square-hosted Checkout (`CreatePaymentLink` single canonical order), server-side payment verification, HMAC-SHA256 webhook verification, idempotency (zero plaintext token in KV), live order tracking.
- Transactional order confirmation & ready-for-pickup emails with 30s leased claims, durable pending queue, and 5-minute cron crash recovery.
- Join the Club & Newsletter signup with explicit consent, honeypot/Turnstile, rate limiting, live Square Sandbox Customer + `"The Matcha Club"` group sync, branded welcome email, and one-click RFC 8058 unsubscribe.
- Atomic per-location SQLite Durable Object reservations (`ReservationLedgerDO`), concurrent race protection, modification/cancellation, CSV/JSON export, and official Google Maps Directions URL builder.

### Implemented but Not Externally Tested (Requires Live Accounts / Hardware)
- Live Square production payments, real card 3DS/Apple Pay/Google Pay flows, and live Square webhook delivery from Square production servers.
- Physical café POS / KDS / thermal ticket printer receipt formatting and staff Ready-for-Pickup flow on actual hardware.
- Live Resend delivery from verified café domain (`SPF`/`DKIM`/`DMARC`) to real Gmail/Apple Mail/Outlook inboxes.
- Square Marketing production UI campaign sending and live Square Marketing coupon redemption.
- Production Cloudflare Workers deployment (`wrangler deploy --env production`) and Cloudflare WAF rate limiting.

### Requiring Business-Owner Approval
- Real café locations (1 vs. 2), verified addresses / Google Maps Place IDs, phone numbers, and CAN-SPAM postal address.
- Approved menu/modifier prices, sales tax setup, real opening/pickup/reservation hours, prep times, and physical table inventory.
- Final choice of reservation staff operations (Cloudflare Access + `/staff` UI vs. external provider like TableAgent/Eat App).

### Launch Blockers (Must Complete Before Enabling Live Customer Traffic)
1. **Production `CHECKOUT_STORE` KV Namespace Binding** in `wrangler.jsonc` `env.production`.
2. **Owner-Approved Production Configs** replacing all `isPlaceholderConfig` / `businessApproved: false` defaults (locations/directions, pickup hours, reservation hours/tables, CAN-SPAM postal address).
3. **Cloudflare Access Setup for `/staff` Dashboard**: Staff dashboard UI, RS256 Cloudflare Access JWT verification, Host/Owner RBAC, and SQLite audit logging are now implemented ([STAFF_DASHBOARD.md](./STAFF_DASHBOARD.md)); owner must configure the Cloudflare Access application (`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`) and approve `STAFF_OWNER_EMAILS` / `STAFF_HOST_EMAILS` (or select `external_provider` / `disabled`).
4. **Live Square Production Credentials, Verified Webhook Subscription & Physical POS/KDS Test**.
5. **Verified Resend Sender Domain (`SPF`/`DKIM`/`DMARC`) & Production Secrets**.
6. **Cloudflare WAF Edge Rate Limiting Rules** on public write endpoints.

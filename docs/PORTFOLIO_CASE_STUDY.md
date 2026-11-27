# Art of Matcha — Full-Stack Boutique Café Portfolio Case Study

> **Portfolio Demonstration Notice:** *Art of Matcha Café LLC*, its simulated owner (*Sophia Bennett*), its two Dallas-area cafés (*The Blush House* and *The Greenhouse*), its five employee accounts (`@artofmatcha.example`), and promotional preview codes (`WINTERMATCHA10`) are **fictional**. No real payments are processed, no real customer email addresses are contacted, and no fictional street addresses are presented as real businesses.

---

## 1. Project Overview

**Art of Matcha** is a production-grade full-stack web application designed for a boutique Japanese-inspired matcha café and pastry shop. It pairs a high-craft editorial brand experience (235-frame scroll-driven hero animation, custom drag-to-basket illustrated shopping cart, live drink builder) with a resilient serverless backend on **Cloudflare Workers**, **Cloudflare KV**, **Cloudflare SQLite Durable Objects**, **Square Sandbox APIs**, **Resend transactional email**, and **Cloudflare Access Zero Trust RBAC**.

---

## 2. Architecture & Technology Stack

| Layer | Technologies | Key Engineering Highlights |
|---|---|---|
| **Frontend** | React 18, TypeScript (strict), Vite 7, custom History API router, CSS custom properties | Preserved pixel-accurate editorial design, 235×2 WebP hero frames (lazy manifest + bounded mobile frame memory), physics-inspired illustrated basket, zero-dependency CSV & OOXML `.xlsx` report exporters, zero backend secrets in client JS |
| **API & Edge Runtime** | Cloudflare Workers (`worker/index.ts`), structured JSON logging, per-IP rate limiting | Single-Worker deployment serving built SPA (`dist/`) and `/api/*` edge APIs with secret redaction and timing-safe token comparisons |
| **Commerce & Catalog** | Square Catalog API, Orders API, Checkout Payment Links API, Webhooks (HMAC-SHA256) | Hidden `aom_id` custom attribute mapping across 11 products (53 catalog objects), server-side pricing validation, idempotency keys, single canonical order per checkout, webhook payment verification |
| **Durable Reservation Engine** | Cloudflare SQLite Durable Objects (`ReservationLedgerDO`) | Per-location atomic SQLite transactions preventing concurrent double-bookings, best-fit table allocation (`2-top` / `4-top` / `6-top`), 60/90-minute seating + 15-minute turnover buffer, signed guest self-service modify/cancel tokens |
| **Staff Operations & Security** | Cloudflare Access (`RS256` JWT + JWKS verification), 5-role RBAC, persistent SQLite `reservation_audit_log` | Least-privilege permissions across Owner, Café Manager, Shift Lead, Host, and Barista; CSV formula-injection neutralization; dev-only HttpOnly preview cookies hard-disabled (`404`) in production |
| **Email & Loyalty** | Resend REST API (Sandbox Sink by default), Square Customers & Customer Groups API | Explicit marketing consent logging, leased crash-recovery notification queue (`5-min` Cron drain), branded HTML/text emails with XSS escaping and one-click RFC 8058 unsubscribe |

---

## 3. Business Problems Solved

1. **Authoritative Pricing Without Stale Cart Manipulation:** Client-side baskets only send item IDs and modifier selections; the Cloudflare Worker fetches fresh prices from Square Catalog (`POST /api/cart/quote`, `POST /api/checkout`) and rejects tampered totals (`409 price_mismatch`), excessive order sizes (`>20` items or `>$250` subtotal), or closed pickup times.
2. **Zero Double-Bookings Under Concurrency:** Placing each café's reservation ledger inside an isolated Cloudflare SQLite Durable Object (`loc:blush` and `loc:greenhouse`) serializes overlapping booking requests atomically while enforcing real table capacities (Blush House: 8 tables / 26 seats; Greenhouse: 7 tables / 24 seats), turnover buffers, holiday closures (`2026-11-26`, `2026-12-25`), and 2-hour modification cutoffs.
3. **Reliable Post-Payment Fulfillment & Crash Recovery:** Square webhooks (`payment.updated`, `order.updated`) verify HMAC-SHA256 signatures and reconcile payment state server-side before issuing customer confirmation and ready-for-pickup emails via a 30-second leased KV claim with automatic 5-minute Cron recovery if an email provider fails transiently.
4. **Zero-Trust Multi-Role Staff Management:** Staff access `/staff` without ever shipping an API secret to browser JavaScript. Production requires cryptographically verified Cloudflare Access `RS256` JWTs (`iss`, `aud`, `exp`, `alg`, JWKS signature) mapped to 5 distinct roles; local portfolio reviewers can test every role safely via dev-only `HttpOnly` cookies that return `404` in production.

---

## 4. Capability Matrix (Honest Functional Boundaries)

### Working Functionality (Fully Implemented & Verified Locally)
- Responsive SPA across Home, Menu, Product Customization, Locations, Checkout, Order Tracking, Reservation Self-Service, and `/staff` Dashboard.
- 235-frame scroll-driven hero animation, custom drag-to-basket illustrated cart, persistent `localStorage` basket sync, and real-time drink builder preview.
- Authoritative server-side cart quoting, pickup time scheduling (ASAP + scheduled, 15m base prep + 5m for `>4` items, 20m min notice, 7-day advance, 30m cutoff, max 20 items / `$250` subtotal).
- Atomic per-location SQLite Durable Object table reservation engine (`blush` and `greenhouse`), guest confirmation/modification/cancellation flows, and concurrent race protection.
- Protected `/staff` Staff & Owner Dashboard with 5-role RBAC enforcement, pickup order queue & refunds, menu price/sold-out controls, sales reports, live search/date-range filters, seating status updates, blocked-date management, table inventory editor, separate walk-in vs. weekly reservation hours with configurable last-seating cutoff, formula-safe CSV, real Excel (`.xlsx`), and JSON exports, email preview viewer, and persistent SQLite audit logs.
- Isolated **Public Portfolio Demo (`env.demo`)** with a Worker API firewall (`worker/demo/publicDemo.ts`), build-mode guards (`scripts/verify-build-mode.mjs`), and per-visitor browser-`sessionStorage` Owner Demo sandbox requiring zero credentials or external API calls.
- Complete Google Maps official directions URL builder (`worker/locations/config.ts`) ready to activate once real, verified addresses are supplied.

### Square Sandbox Functionality (Live External API Integration in Sandbox Only)
- **Square Catalog API (Synchronized 2026-11-22):** 11 mapped menu items (53 catalog objects total including categories, milks, sweetness levels, and add-ons) synced via hidden `aom_id` custom attributes on the configured Square Sandbox Location (`SQUARE_LOCATION_ID`). All 8 owner-approved simulation price updates were applied in-place with Square optimistic concurrency version checks (`strawberry-cloud` $7.00, `vanilla-cloud` $7.50, `everyday` $6.50, `honey-glow` $7.25, `coconut-kiss` $7.50, `dirty-little` $8.00, `melt-cookie` $4.50, `pink-croissant` $6.00), while the 3 excluded products (`blueberry-dream` $7.75, `strawberry-mochi` $4.50, `matcha-cheesecake` $6.50) and all 14 modifiers remained untouched.
- **Runtime Frontend Price Consistency:** `src/store/menu.ts` overlays live prices from `GET /api/menu` across Home, Menu, Product, Search, Drink Builder, Basket, and Checkout, while `CheckoutPage.tsx` quotes live totals via `POST /api/cart/quote` and auto-refreshes on `409 price_mismatch`.
- **Square Orders & Checkout API:** Live Sandbox `CreateOrder` and `CreatePaymentLink` calls generating real Square-hosted checkout URLs and verifiable Sandbox order/payment records (no real money charged).
- **Square Customers & Customer Groups API:** Live Sandbox subscriber registration into `"The Matcha Club"` customer group upon explicit marketing opt-in.

### Simulated Functionality (Clearly Labeled Portfolio Demonstration Data)
- **Fictional Business & Locations:** *The Blush House* (Fictional Blossom District, Dallas, TX) and *The Greenhouse* (Fictional Garden District, Dallas, TX) with `America/Chicago` operating hours and Thanksgiving/Christmas 2026 closures. Both simulated sites safely share the configured Square Sandbox merchant location (`SQUARE_LOCATION_ID`) with distinct `siteLocationId` metadata and isolated SQLite Durable Objects.
- **Email Delivery (`EMAIL_MODE=sandbox_sink`):** Transactional order confirmation, ready-for-pickup, reservation lifecycle, and `"Welcome to The Matcha Club ♡"` emails render full branded HTML/text payloads into the inspectable Sandbox outbox without sending emails to external recipients.
- **Seasonal Promotional Preview:** The Welcome Email includes a clearly labeled simulated preview (`WINTERMATCHA10`, Dec 1–31, 2026 — *"portfolio simulation only"*) and does **not** claim an active live Square Marketing campaign.
- **Fictional 5-Employee Staff Roster (`@artofmatcha.example`):** Sophia Bennett (Owner), Emma Collins (Café Manager), Lucas Carter (Shift Lead), Mia Parker (Host), and Noah Wilson (Barista) selectable in local development via dev-only `HttpOnly` preview sessions.

### Production-Disabled Functionality (Intentionally Gated for Safety)
- **Live Payments & Production Deployment:** `SQUARE_ENVIRONMENT=sandbox` only; no production Square credentials, real card charges, or live Cloudflare production deployment.
- **Live Google Maps Directions for Demo Cafés:** `addressApproved: false` keeps directions buttons disabled with a clean `"Demo location"` indicator rather than generating misleading links to fabricated street addresses or coordinates.
- **Production Dev-Preview Shortcuts:** `/api/staff/dev-login`, `/api/dev/*`, and `X-Debug-Now` time overrides are hard-disabled (`404` / ignored) whenever `APP_ENV=production`.
- **Production Placeholder Guards:** Production mode blocks unapproved placeholder pickup/reservation policies (`businessApproved: false`) and requires real Cloudflare KV + Cloudflare Access configuration before going live.

---

## 5. Verification & Quality Assurance

- **Automated Test Suite (Offline — No Credentials Required):** `npm test` — **26 Vitest 4 test files, 219 automated tests** covering frontend pricing/cart/cup layers, runtime Square live-menu overlay, version-checked Sandbox price sync, Worker security, Square Catalog/Orders/Checkout/Webhooks, notification crash recovery, club compliance, SQLite DO reservation concurrency, directions hardening, Cloudflare Access `RS256` JWT + 5-role RBAC, CSV/OOXML `.xlsx` exports, last-seating cutoff persistence, Public Demo isolation, and build-mode safety guards.
- **Type Safety, Assets & Dual-Mode Builds (Offline):** `npm run typecheck`, `npm run check:assets` (`11/11` product photos, `2/3` location [intentional `hero` fallback to `blush`], `2/2` story photos, `235×2` hero frames, 0 errors/warnings), `npm run build:demo`, and `npm run build` (Vite 7.3.8 with pre/post build-mode guards).
- **Optional Live External / Local Worker Checks (Require Running Worker & Sandbox Credentials for Square Scripts):** `npm run demo:check` (against `wrangler dev --env demo`), plus `npm run catalog:prices:preview`, `npm run catalog:prices:verify`, `npm run audit:e2e`, and `npm run staff:check` against local `wrangler dev` connected to Square Sandbox, Cloudflare KV, and SQLite Durable Objects. Live production payments, live Resend domain sending, and Cloudflare Access production tenant login require external merchant configuration and have intentionally not been activated.

# Art of Matcha

A full-stack specialty matcha café web application and operations platform built as a commercial-grade portfolio and client-simulation project.

**Art of Matcha** pairs an editorial storefront—featuring a 235-frame scroll-driven hero animation, interactive layered drink customizer, and drag-and-drop illustrated basket—with a Cloudflare Workers backend integrating **Square Sandbox** (Catalog, Checkout Payment Links, Orders, Refunds, Customers), **Cloudflare KV**, **SQLite Durable Objects** for atomic table reservations, and a **5-role Staff & Owner Operations Dashboard**.

> **Portfolio & Environment Notice:** Art of Matcha is a fictional boutique café simulation created to demonstrate production-grade full-stack engineering. Live payments are intentionally disabled; commerce integrations target **Square Sandbox** in local development, and an isolated **Public Portfolio Demo (`env.demo`)** lets reviewers explore the entire storefront and Owner Dashboard with zero credentials, zero external API calls, and zero real customer data.

---

## Key Features

### Customer Experience
- **Scroll-Driven Hero (`/`):** 235-frame WebP canvas sequence illustrating the preparation of the *Strawberry Cloud Matcha* across six stages, backed by a high-priority LCP poster image and `prefers-reduced-motion` single-frame support.
- **Signature Menu & Pastries:** 7 signature matcha drinks (*Whisked Into Wonderland* carousel) and 4 house pastries (*Sweet Little Things*), paired with brand story, editorial reviews, and search overlay.
- **Menu & Product Customization (`/menu`, `/menu/:productId`):** Shared *Make It Yours* drink customizer with live layered SVG cup preview, base-milk pricing rules (plant milk +$0.75 unless included in the recipe), sweetness selection, and add-ons—dynamically overlaid with live prices and sold-out state from `/api/menu`.
- **Custom Illustrated Basket:** Persistent `localStorage` basket (`aom_cart_v2`) synced across tabs, displaying miniature drink/pastry illustrations that users can drag directly from `/menu` into the basket dock (mouse, touch, pen, or keyboard) and edit in place. Only product IDs, options, and quantities are stored client-side; totals are always recomputed server-side.
- **Square-Hosted Checkout & Order Tracking (`/checkout`, `/order/:orderNo`):** Server-authoritative cart quoting (`POST /api/cart/quote`), pickup slot scheduling (ASAP + scheduled windows, prep-time rules, cutoff guards), idempotent Square Payment Link creation, stale-price `409` protection, HMAC-verified Square webhooks, and server-side payment reconciliation.
- **Table Reservations (`/locations`, `/reservation/:reference`):** Atomic per-location booking engine backed by Cloudflare **SQLite Durable Objects** (`ReservationLedgerDO`), featuring best-fit table allocation, turnover buffers, last-seating cutoff enforcement, concurrent double-booking prevention, and guest self-service modification/cancellation.
- **Join the Club & Customer Communications:** Explicit opt-in signup syncing into a Square Customer Group (`The Matcha Club`), CAN-SPAM compliant unsubscribe flow, and branded HTML/plain-text transactional emails (captured in a safe sandbox preview log during development so no external inbox is emailed accidentally).
- **Locations (`/locations`):** Two fictional Dallas cafés (*The Blush House* and *The Greenhouse*) with timezone-aware (`America/Chicago`) walk-in hours vs. reservation hours and an owner-gated Google Maps directions builder.

### Owner & Staff Operations Dashboard (`/staff`)
- **Pickup Orders Queue:** Authoritative server/Square timestamps in the café's local timezone, server-enforced unpaid-order prep blocking (`422 payment_required`), fulfillment transitions (`paid → preparing → ready_for_pickup → completed`) with optimistic concurrency checks (`expectedVersion`), and Square refunds with double-refund protection.
- **Table Reservations, Tables & Weekly Hours:** Upcoming 30-day, single-date, and date-range filters; date sorting; seating status workflow (`confirmed → seated → completed / no_show / cancelled`); full Table Inventory editor; separate Café Walk-In Hours vs. Weekly Reservation Hours; configurable Last-Seating Cutoff (`0–180 min`); live customer slot preview; holiday/date blocking; and persistent audit log.
- **Menu & Sold-Out Manager:** Live Square Catalog price updates (version-checked) and Sold-Out toggles that propagate to the customer storefront.
- **Reports, Sales & Multi-Format Exports:** Revenue, tax, tips, refunds, and item-level sales reporting plus Owner-only exports to **CSV** (with spreadsheet formula-injection sanitization), real **Excel (`.xlsx`)** workbooks, and **JSON**.
- **Transactional Email Previews:** Sandboxed HTML and plain-text preview viewer for order confirmations, ready-for-pickup alerts, reservation notices, and Matcha Club welcome emails.

### Roles & Permissions (Backend-Enforced RBAC)
| Role | Pickup Orders | Refunds | Menu & Sold-Out | Sales & Exports | Reservations | Tables, Hours & Audit |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| **Owner** | View & Update | Yes | Yes | Yes (CSV / XLSX / JSON) | Full | Edit Tables, Hours, Cutoffs, Blocked Dates & Audit |
| **Café Manager** | View & Update | Yes | Yes | View Sales (No Exports) | Full | Blocked Dates & Audit Log (Read-Only Settings) |
| **Shift Lead** | View & Update | No | No | No | View & Update Status | Read-Only |
| **Host** | Read-Only | No | No | No | View & Update Status | Read-Only |
| **Barista** | View & Update | No | No | No | Read-Only | Read-Only |

### Authentication & 2FA / MFA Architecture
- **Production Staff Auth:** Protected via **Cloudflare Access Zero Trust** (`Cf-Access-Jwt-Assertion`), verified server-side on every request using RS256 JWKS signature verification (`iss`, `aud`, `exp`, `alg`) mapped against role-specific email allowlists (`STAFF_*_EMAILS`). Owner accounts are designed for mandatory 2FA/MFA enforcement at the Cloudflare Access identity provider policy layer.
- **Local Development Preview:** A development-only `HttpOnly` cookie session (`/api/staff/dev-login`) enables testing all five fictional staff personas locally and is **hard-disabled (`404`)** whenever `APP_ENV=production`.
- **Fail-Closed Guarantee:** No staff token or secret is ever shipped in frontend bundles; all `/api/staff/*` routes fail closed (`401`/`403`) without verified identity.

---

## Public Portfolio Demo vs. Local Development vs. Production

Art of Matcha enforces strict isolation across three environments configured in [`wrangler.jsonc`](wrangler.jsonc):

| Environment | Commands | Backend & Secrets | Storage & External Calls | `/staff` Behavior |
|---|---|---|---|---|
| **Local Demo Dev (Default `npm run dev`)** | `npm ci` + `npm run dev` | **0 secrets** (runs local `env.demo` Worker + Vite together in one terminal) | Zero calls to Square or Resend; zero KV/DO writes. Interactive demo state lives strictly in browser `sessionStorage` with 30-min idle expiry and 1-click Reset. | Realistic disabled Staff Sign-In Gate + clearly separated **Explore Owner Demo** (fictional owner Sophia Bennett + 4 staff perspectives) at `http://localhost:5173/staff`. |
| **Public Portfolio Demo Build (`env.demo`)** | `npm run build:demo` + `npm run preview:demo` | **0 secrets** (`PUBLIC_DEMO_MODE=true`) | Compiled production demo bundle served directly by Wrangler `env.demo` on `http://127.0.0.1:8787`. | Same isolated Staff Showcase & Owner Demo; protected `/api/staff/*` routes remain fail-closed (`401`/`403`). |
| **Local Private Development (Square Sandbox)** | `npm run dev:sandbox` *(or `npm run dev:api` + `npm run dev:frontend`)* | Local `.dev.vars` (git-ignored) with **Square Sandbox** credentials | Real Square Sandbox APIs, local Cloudflare KV, local SQLite Durable Objects, and `EMAIL_MODE=sandbox_sink` (no external emails sent). | Dev-only `HttpOnly` cookie sign-in for all 5 fictional staff roles connected to live Square Sandbox & SQLite DOs. |
| **Production (`env.production`)** | `npm run build` (deploy gated & disabled by default) | Live Square + Cloudflare Access secrets (unconfigured in repo) | Fails closed (`square: not_configured`, placeholder policies rejected) until real verified merchant credentials and KV/Access bindings are provisioned. | Cloudflare Access Zero Trust JWT + mandatory owner MFA. |

Build safety guards (`scripts/verify-build-mode.mjs`) prevent `VITE_PUBLIC_DEMO_MODE=true` from leaking into standard/production builds and prevent standard builds from being mistaken for isolated demo bundles.

---

## Tech Stack & Architecture

- **Frontend:** React 18, TypeScript (strict), Vite 7, CSS Modules, custom History API router, lightweight reactive stores, custom zero-dependency OOXML `.xlsx` & CSV exporters.
- **Backend / Edge:** Cloudflare Workers (`worker/index.ts`), Cloudflare Workers Static Assets (`dist/`), Cloudflare KV (`CHECKOUT_STORE` for checkout sessions, idempotency keys, webhook dedupe, and notification leases), Cloudflare SQLite Durable Objects (`ReservationLedgerDO`), and a 5-minute Cron Trigger for transactional notification crash recovery.
- **Testing & Tooling:** Vitest 4 (26 suites, 219 tests including an in-memory `node:sqlite` Durable Object harness), TypeScript strict mode across frontend and Worker, and Wrangler local Workers runtime.
- **External Integrations:** Square APIs (Catalog, Orders, Checkout Payment Links, Payments, Refunds, Customers, Webhooks — Sandbox in dev; requires external Square credentials for live integration checks), Resend API (optional; `sandbox_sink` default in dev), Cloudflare Access JWKS (production staff auth; requires external Zero Trust tenant setup), optional Cloudflare Turnstile.

```text
src/
  app/                App shell, route-level code splitting & RouteErrorBoundary
  assets/             Optimized WebP product/story/location photos & 235×2 hero frames
  components/         Header, Footer, Grain, SearchDialog, Overlays
  data/               Catalog defaults, editorial content, synthetic demo dataset
  domain/             Pure money (integer cents), drink pricing, pickup & validation logic
  features/           Hero canvas sequence, drink customizer, illustrated basket, reservations drawer
  lib/                Reactive store factory, CSV & OOXML Excel (.xlsx) report generators
  pages/              Home, Menu, Product, Locations, Checkout, Order, Reservation, Staff
    staff/shared/     Presentation-only shared UI (TablesAndHoursEditor, StaffExportButtons, staffFormat)
  services/           Typed frontend API clients
  store/              Cart, live menu overlay, UI overlays, isolated demo sandbox
worker/
  catalog/            Square Catalog sync, aom_id mapping, server-side basket quoting
  checkout/           Hosted Payment Links, payment verification, webhook & notification drain
  club/               Matcha Club subscription & Square Customer Group sync
  demo/               Stateless Public Portfolio Demo API firewall
  http/               Router, CORS, rate limiting, structured error responses
  locations/          Location policies & official Google Maps directions URL builder
  notifications/      HTML/text email templates, Resend client & sandbox preview sink
  orders/             Pickup policies, scheduling & order lifecycle
  reservations/       SQLite Durable Object ledger, availability solver & concurrency guards
  staff/              Cloudflare Access RS256 JWT verification, 5-role RBAC & Square operations
tests/                26 Vitest test suites (219 tests, including in-memory SQLite DO harness)
scripts/              Asset checks, build-mode safety guards, and Sandbox verification scripts
```

---

## Responsive Design, Performance & Accessibility

Verified across five viewports (**375×667**, **390×844**, **768×1024**, **1366×768**, **1920×1080**) with **0 px horizontal overflow** on both `/` and `/menu`.

The table below summarizes **Laboratory (Synthetic) Lighthouse** measurements collected with official Lighthouse CLI (cold cache, simulated 4G mobile throttling and desktop preset) against the compiled production bundle served by local Wrangler before and after optimization:

| Route & Device Profile | Performance | Accessibility | FCP | LCP | CLS | TBT | Total Transfer | Requests |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`/` Mobile (Before)** | 62 | 100 | 1.66 s | 4.63 s | 0.016 | 805 ms | 4,030 KB | 146 |
| **`/` Mobile (After — Runs 1–2)** | **95–96** | **100** | **0.79–0.86 s** | **2.02–2.09 s** | **0.0005–0.0016** | **182–219 ms** | **330 KB** | **15** |
| **`/` Desktop (Before)** | 98 | 96 | 0.62 s | 1.01 s | 0.008 | 0 ms | 5,494 KB | 218 |
| **`/` Desktop (After)** | **100** | **100** | **0.26 s** | **0.59 s** | **0.008** | **0 ms** | **346 KB** | **15** |
| **`/menu` Mobile (Before)** | 90 | 100 | 1.50 s | 1.50 s | 0.046 | 382 ms | 769 KB | 25 |
| **`/menu` Mobile (After)** | **100** | **100** | **0.82 s** | **0.82 s** | **0.042** | **17 ms** | **522 KB** | **20** |
| **`/menu/strawberry-cloud` Mobile (After)** | **97** | **100** | **0.80 s** | **2.42 s** | **0.000** | **67 ms** | **392 KB** | **15** |

- **Main JS Bundle (`dist/assets/index-*.js`):** Reduced from **561.5 KB → 277.4 KB** raw (**159.6 KB → 91.3 KB** gzip, **−50.6%** raw) with zero Vite chunk warnings.
- **Initial Homepage Transfer (Mobile):** Reduced from **4,030 KB → 330 KB** (**−91.8%**), with initial hero media reduced from 118 eager frames (2,417 KB) to 1 high-priority poster frame (10 KB).
- **Automated Test Suite:** **219 / 219 tests passing** across 26 Vitest suites.

*Note: Lighthouse metrics represent reproducible local laboratory conditions; real-world (CrUX/field) metrics vary with visitor devices, network latency, and edge CDN caching.*

---

## Engineering Highlights

- **Optimized 235-Frame Scroll-Driven Hero:** Preserved the full 235-frame WebP canvas experience (desktop `1080×1080` and mobile `540×540` sets) while rendering Frame 1 as an `<img fetchPriority="high">` LCP poster and caching canvas geometry via `ResizeObserver` to eliminate forced synchronous layout during playback.
- **Progressive & Engagement-Gated Hero Loading:** Split the 470-URL frame manifest (`heroFrameManifest.ts`) into a lazy chunk loaded only when the visitor interacts or scrolls (or immediately if landing mid-scroll or under `prefers-reduced-motion`).
- **Bounded Mobile Frame Memory:** Implemented a 56-frame resident cap on phones that evicts distant non-anchor frames while pinning coarse anchors (`i % 16 === 0`) so rapid scrubbing stays smooth without exhausting mobile browser memory.
- **Route & Feature Code Splitting:** Deferred secondary routes (`LocationsPage`, `CheckoutPage`, `OrderPage`, `ReservationPage`, `StaffPage`), `ReservationDrawer`, `StaffShowcase`, `demoStaffSandbox`, and spreadsheet exporters behind `React.lazy` + `<RouteErrorBoundary>`, while intentionally keeping core storefront routes (`HomePage`, `MenuPage`, `ProductPage`) eager to prevent Suspense layout shift (`CLS`).
- **Native Lazy Image Loading:** Converted below-the-fold product, story, and café photos from eager CSS `background-image` rules to `<img loading="lazy" decoding="async" />`, cutting initial non-hero image transfer on `/` from 1,225 KB to 0 KB while preserving identical styling.
- **Strict TypeScript (`0` Explicit `any`):** Enabled strict compilation across both `tsconfig.json` and `worker/tsconfig.json` with zero explicit `any` annotations across `src/` and `worker/`.
- **Shared Presentation-Only Staff Components:** Consolidated duplicated Tables & Weekly Hours, last-seating cutoff, export buttons, and formatting logic into `src/pages/staff/shared/` (removing ~1,250 lines of duplication across `StaffPage.tsx` and `StaffShowcase.tsx`) without coupling Private Dev API calls to the Public Demo sandbox.
- **Strict Public Demo vs. Private Isolation:** Enforced a Worker entrypoint API firewall (`worker/demo/publicDemo.ts`), decoupled `src/store/menu.ts` from `demoStaffSandbox.ts`, and added automated build-mode verification (`scripts/verify-build-mode.mjs`) to ensure demo flags never enter production bundles.

---

## Getting Started

Requires **Node.js `^20.19.0` or `>=22.12.0`** (**Node 22 LTS recommended**; see [`.nvmrc`](.nvmrc)).

### 1. Quick Start — Full App in Demo Mode (Zero Credentials Required)
Clone the repository and run two commands:
```bash
npm ci
npm run dev
```
`npm run dev` automatically boots the local Cloudflare Worker API (`http://127.0.0.1:8787`, isolated Demo Mode), waits for `/api/health` readiness, and launches the Vite frontend (`http://localhost:5173`) in one terminal. Press `Ctrl+C` to cleanly stop both processes.

- **Customer Storefront:** `http://localhost:5173` (scroll hero, live menu, drink customizer, basket, simulated checkout, table reservations, Matcha Club)
- **Staff & Owner Dashboard Demo:** `http://localhost:5173/staff` → click **Explore Owner Demo (as Sophia Bennett)**

### 2. Optional — Local Private Development with Square Sandbox
1. Copy the local secrets template and add your **Square Sandbox** credentials:
   ```bash
   cp .dev.vars.example .dev.vars
   ```
2. Start both services together against your local `.dev.vars`, or run them independently for debugging:
   ```bash
   npm run dev:sandbox   # Single terminal — Private Sandbox Worker + Vite frontend

   # Or run independently in separate terminals for debugging:
   npm run dev:api       # Private Sandbox Worker only (http://127.0.0.1:8787)
   npm run dev:api:demo  # Demo Mode Worker only (http://127.0.0.1:8787)
   npm run dev:frontend  # Vite frontend only (http://localhost:5173)
   ```

### 3. Compiled Portfolio Demo Preview
Build and preview the compiled `dist/` portfolio demo bundle served directly by Wrangler:
```bash
npm run build:demo
npm run preview:demo
```
Visit `http://127.0.0.1:8787/staff` and click **Explore Owner Demo (as Sophia Bennett)**.

### 4. Production Build (Standard Mode)
```bash
npm run build
```
This runs the pre-build clean-environment guard, TypeScript check, Vite 7 production build, and post-build guard confirming `PUBLIC_DEMO_MODE` is not baked into `dist/`.

### 5. Testing & Quality Checks (Offline — No Credentials Required)
```bash
npm run typecheck     # Frontend + Worker strict TypeScript checks
npm test              # 26 Vitest 4 suites (219 unit & integration tests)
npm run check:assets  # Verify all product, story, location & 235×2 hero assets
npm run build:demo    # Verify isolated Public Portfolio Demo build & guard
npm run build         # Verify clean standard production build & guard
```
*(Optional live-worker verification scripts such as `npm run demo:check` for `env.demo` and `npm run square:check` / `npm run catalog:prices:verify` / `npm run audit:e2e` for Square Sandbox require a running local Worker and, for Sandbox scripts, configured `.dev.vars` credentials.)*

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) automatically runs `npm ci`, typecheck, tests, asset verification, and build checks on Node 22 on pushes and pull requests.

---

## Environment Variables

All environment variables are documented with safe placeholders in [`.env.example`](.env.example) and [`.dev.vars.example`](.dev.vars.example). Never commit `.env` or `.dev.vars`.

| Category | Key Variables | Notes |
|---|---|---|
| **Required for Local Dev (`.dev.vars`)** | `APP_ENV`, `SQUARE_ENVIRONMENT`, `SQUARE_APPLICATION_ID`, `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`, `DIAGNOSTICS_TOKEN`, `ALLOWED_ORIGINS` | Must use Square **Sandbox** credentials (`sandbox-*`). |
| **Required for Production (`wrangler secret put`)** | Live `SQUARE_*` credentials, `SQUARE_WEBHOOK_SIGNATURE_KEY`, `SQUARE_WEBHOOK_NOTIFICATION_URL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `STAFF_OWNER_EMAILS` (+ role lists), `RESERVATION_POLICIES_JSON`, `CAFE_LOCATIONS_JSON`, `CAFE_MAILING_ADDRESS` | Production fails closed until verified merchant config and KV bindings are provisioned. |
| **Optional Features** | `EMAIL_MODE` (`sandbox_sink` / `resend` / `disabled`), `RESEND_API_KEY`, `RESEND_AUDIENCE_ID`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `RESERVATIONS_MODE`, `STAFF_API_TOKEN`, `TURNSTILE_SECRET_KEY`, `CAFE_CONTACT_JSON` | Defaults safely to `sandbox_sink` in Sandbox so real customers are never emailed. |
| **Public Demo Only** | `PUBLIC_DEMO_MODE=true` (`wrangler.jsonc` `env.demo`), `VITE_PUBLIC_DEMO_MODE=true` (`npm run build:demo`) | Blocked from standard/production builds by `scripts/verify-build-mode.mjs`. |

---

## Security Notes

- **Zero Secrets in Frontend or Repository:** Square access tokens, webhook signing keys, Resend API keys, and staff service tokens exist only in server-side Worker secrets (`.dev.vars` locally, Cloudflare Secrets when deployed).
- **Cryptographic Verification:** Square webhooks verify HMAC-SHA256 signatures (`x-square-hmacsha256-signature`), and `/staff` authenticates via Cloudflare Access RS256 JWKS JWT verification.
- **Safe Data Handling:** Server-side structured logging redacts sensitive fields, CSV exports neutralize formula injection (`=`, `+`, `-`, `@`), guest contact details are masked by default in the staff UI, and [`public/_headers`](public/_headers) sets HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Cross-Origin-Opener-Policy`, `Referrer-Policy`, and `Permissions-Policy`.

---

## Additional Documentation

- [`SETUP.md`](SETUP.md) — Detailed local backend, Cloudflare, and Square Sandbox setup
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Frontend & Worker architecture
- [`docs/DEPLOYMENT_PORTFOLIO.md`](docs/DEPLOYMENT_PORTFOLIO.md) — Three-environment isolation & portfolio deployment guide
- [`docs/OWNER_OPERATIONS_GUIDE.md`](docs/OWNER_OPERATIONS_GUIDE.md) — Café owner & staff daily operations walkthrough
- [`docs/PORTFOLIO_CASE_STUDY.md`](docs/PORTFOLIO_CASE_STUDY.md) — Honest capability matrix & engineering case study
- [`docs/CATALOG.md`](docs/CATALOG.md) · [`docs/ORDERS.md`](docs/ORDERS.md) · [`docs/CHECKOUT.md`](docs/CHECKOUT.md) · [`docs/RESERVATIONS.md`](docs/RESERVATIONS.md) · [`docs/STAFF_DASHBOARD.md`](docs/STAFF_DASHBOARD.md) · [`docs/PRE_LAUNCH_AUDIT.md`](docs/PRE_LAUNCH_AUDIT.md)

# Architecture — Art of Matcha Full-Stack Platform

> **Current Stack:** React 18, TypeScript (strict), **Vite 7**, **Vitest 4** (26 suites / 219 tests), **Node.js 22 LTS recommended** (`^20.19.0 || >=22.12.0`), Cloudflare Workers (`worker/index.ts`), Cloudflare KV (`CHECKOUT_STORE`), Cloudflare SQLite Durable Objects (`ReservationLedgerDO`), Square APIs (Sandbox in dev), Resend transactional email (`sandbox_sink` default), Cloudflare Access RS256 JWT authentication + 5-role RBAC, and an isolated stateless Public Portfolio Demo (`env.demo`).

## Historical Baseline (Before Phase 1)

| Area | Original Baseline |
|---|---|
| Frontend | React 18 + TypeScript (strict), CSS Modules, in-house router and stores. Runtime deps: `react`, `react-dom` only. |
| Build / tests | `tsc --noEmit && vite build` → `dist/`, Vitest unit tests in `tests/`, GitHub Actions CI (`npm ci`, typecheck, test, asset check, build). |
| Cloudflare | `wrangler.jsonc` initially deployed `dist/` as static assets only (SPA fallback), with no Worker code or bindings. `public/_headers` sets caching/security headers. |
| Backend / API | None initially; `src/services/orderService.ts` provided the clean seam for the real Worker API. |
| Basket | `src/store/cart.ts` persists only `{ pid, config, qty }` per line (`localStorage`, versioned). Names and prices are always recomputed server-side from catalog truth. |

## Current Unified Worker Architecture

One Cloudflare Worker serves both the built React SPA (`dist/`) and the server-side `/api/*` surface:

```
                 ┌──────────────────── Cloudflare Worker (wrangler.jsonc) ────────────────────┐
 browser ──────▶ │ /api, /api/*  → worker/index.ts (run_worker_first)                         │
                 │                  ├─ Public Demo Firewall (when PUBLIC_DEMO_MODE=true)      │
                 │                  ├─ CORS check (own origin + ALLOWED_ORIGINS)              │
                 │                  ├─ loadConfig(env) → validated AppConfig                  │
                 │                  ├─ Router → route handlers:                               │
                 │                  │     /api/health, /api/locations, /api/menu, /api/cart/* │
                 │                  │     /api/pickup/*, /api/orders/*, /api/checkout/*       │
                 │                  │     /api/webhooks/square, /api/club/*                   │
                 │                  │     /api/reservations/*  ──▶ ReservationLedgerDO (SQLite)│
                 │                  │     /api/staff/*         ──▶ CF Access JWT + 5-Role RBAC│
                 │                  │     /api/dev/*           ──▶ dev + sandbox + token only │
                 │                  ├─ KV (CHECKOUT_STORE): sessions, idempotency, leases     │
                 │                  ├─ Cron (*/5 * * * *): notification crash recovery        │
                 │                  ├─ ApiError → structured JSON error envelope              │
                 │                  └─ redacted JSON log line per request                     │
                 │ everything else → ASSETS binding → dist/ (SPA fallback)                    │
                 └────────────────────────────────────────────────────────────────────────────┘
```

```
worker/
  index.ts              Worker entry: API vs. static assets, cron handler, error boundary, logging
  env.ts                Env bindings & loadConfig() validation (variable names only, never values)
  demo/                 Stateless Public Portfolio Demo API firewall (PUBLIC_DEMO_MODE=true)
  catalog/              Square Catalog aom_id sync, priceSync, live menu cache & cart quoting
  orders/               Pickup policies, slot scheduling, idempotency & 6-stage order lifecycle
  checkout/             Square Payment Links, KV session store, reconciliation & webhook handling
  notifications/        Branded HTML/text templates, Resend client, leases & sandbox preview sink
  club/                 Matcha Club subscriptions, Square Customer Group sync & RFC 8058 unsubscribe
  locations/            Location policies & owner-gated official Google Maps directions URLs
  reservations/         SQLite Durable Object (ReservationLedgerDO), availability solver & emails
  staff/                Cloudflare Access RS256 JWKS JWT verification, 5-role RBAC & Square ops
  square/               Fetch-based Square client (pinned Square-Version) & HMAC webhook verifier
  http/                 Method/path router, CORS allowlist, rate limiter, devGuard & JSON responses
  routes/               Thin HTTP route adapters for health, diagnostics, catalog, orders,
                        checkout, club, locations, reservations & staff operations
  lib/log.ts            Structured JSON logger with key/value PII & credential redaction
tests/                  26 Vitest 4 suites (219 automated tests, incl. node:sqlite DO harness)
```

### Phase 2A — menu & Square Catalog

`worker/catalog/` joins the website menu to Square Catalog by a hidden `aom_id` attribute.
New endpoints: `GET /api/menu` (public, cached), `POST /api/cart/quote` (server-side pricing),
`GET /api/dev/catalog/preview` and `POST /api/dev/catalog/import` (development + Sandbox only).
See [`CATALOG.md`](CATALOG.md).

### Phase 2B — order & pickup management

`worker/orders/` connects the basket to Square's Orders API (`POST /v2/orders`, `GET /v2/orders/{id}`)
with fresh catalog pricing verification, timezone-aware pickup validation (ASAP and scheduled),
a 6-stage lifecycle state machine, server-side idempotency, rate limiting, and webhook signature
verification preparation (`worker/square/webhook.ts`).
New endpoints: `GET /api/pickup/config`, `POST /api/orders`, `GET /api/orders/:orderId`, and
`GET /api/dev/orders/:orderId` (development + Sandbox only).
See [`ORDERS.md`](ORDERS.md).

### Phase 3 — Square-hosted checkout & payment verification

`worker/checkout/` integrates Square's Checkout API (`POST /v2/online-checkout/payment-links`) and
Payments API (`GET /v2/payments/{id}`). To prevent duplicate Square Orders, `POST /api/checkout`
uses the non-persistent `prepareOrderSpec()` step and lets `CreatePaymentLink` create the single
canonical Square Order. Sessions, idempotency keys, and processed webhook event IDs are stored
durably in Cloudflare KV (`CHECKOUT_STORE`) and mirrored in Square Order `metadata`.
New endpoints: `POST /api/checkout`, `GET /api/checkout/:orderNo`,
`POST /api/checkout/:orderNo/reconcile`, `POST /api/webhooks/square`, and
`POST /api/dev/checkout/:orderNo/pay` (development + Sandbox only).
See [`CHECKOUT.md`](CHECKOUT.md).

### Phase 4 — pickup notifications & staff fulfillment workflow

`worker/notifications/` renders and dispatches branded transactional emails (`order_confirmed` upon
verified payment, `order_ready` upon authorized staff `PREPARED` transition) via Resend
(`POST https://api.resend.com/emails`) or the durable Sandbox outbox (`EMAIL_MODE=sandbox_sink`).
Three-layer idempotency (in-isolate mutex + Square Order `version` optimistic concurrency lock +
Resend `Idempotency-Key` header) guarantees customers never receive duplicate emails across
webhook retries or edge PoPs.
See [`NOTIFICATIONS_AND_STAFF.md`](NOTIFICATIONS_AND_STAFF.md).

### Phase 5–7 & Operations Dashboard — Club, SQLite DO Reservations, Staff RBAC & Demo Isolation

- **`worker/club/`:** Matcha Club & newsletter subscriptions with explicit consent, honeypot/Turnstile, Square Customer Group sync, and RFC 8058 one-click unsubscribe ([`MARKETING_AND_CLUB.md`](MARKETING_AND_CLUB.md)).
- **`worker/reservations/`:** Per-location atomic **Cloudflare SQLite Durable Objects** (`ReservationLedgerDO`) preventing double-bookings, supporting configurable table inventory, weekly walk-in vs. reservation hours, last-seating cutoffs, holiday blocking, and tokenized guest self-service ([`RESERVATIONS.md`](RESERVATIONS.md)).
- **`worker/staff/`:** `/staff` Staff & Owner Operations Dashboard authenticated via **Cloudflare Access RS256 JWKS JWTs** (with dev-only `HttpOnly` cookies disabled `404` in production), 5-role least-privilege RBAC (Owner, Café Manager, Shift Lead, Host, Barista), order fulfillment/refunds, live catalog pricing/sold-out toggles, sales reporting, CSV/OOXML `.xlsx`/JSON exports, and persistent SQLite audit logs ([`STAFF_DASHBOARD.md`](STAFF_DASHBOARD.md)).
- **`worker/demo/`:** Stateless **Public Portfolio Demo (`env.demo`)** firewall blocking all mutating commerce/payment/staff endpoints (`403`/`401`/`404`) while enabling an isolated browser-`sessionStorage` Owner Demo experience with zero external API calls or secrets ([`DEPLOYMENT_PORTFOLIO.md`](DEPLOYMENT_PORTFOLIO.md)).

### Key Architectural Decisions

- **No Square SDK.** Calling Square REST APIs directly over `fetch` keeps the Worker dependency-free, small, and Workers-native, with `Square-Version` pinned (`2026-11-18`) inside `worker/square/client.ts`.
- **Fail-safe configuration.** Any `APP_ENV` other than `development` is treated as `production`. Development requires Sandbox credentials; production rejects Sandbox credentials and unapproved placeholder policies.
- **Diagnostics are invisible in production.** `/api/dev/*` and `/api/staff/dev-login` return `404` unless `APP_ENV=development` and `SQUARE_ENVIRONMENT=sandbox` (and `PUBLIC_DEMO_MODE !== 'true'`).
- **Secrets never leave the server.** Tokens and API keys exist only in server-side Worker bindings/secrets (`.dev.vars` locally, Cloudflare Secrets when deployed) and are redacted by `worker/lib/log.ts`.
- **Right-sized edge storage.** Square remains the source of truth for catalog/orders/payments; Cloudflare KV (`CHECKOUT_STORE`) handles sessions, idempotency, and notification leases; per-location Cloudflare SQLite Durable Objects (`ReservationLedgerDO`) guarantee atomic reservation concurrency without a traditional external database server.
- **Strict build separation.** `vite.config.ts` and `scripts/verify-build-mode.mjs` enforce that `VITE_PUBLIC_DEMO_MODE=true` can only be built via `npm run build:demo` and never leaks into standard/production builds (`npm run build`).

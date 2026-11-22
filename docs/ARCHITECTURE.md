# Architecture — Phase 1 (backend foundation)

## What existed before Phase 1

| Area | Finding |
|---|---|
| Frontend | React 18 + TypeScript (strict), Vite 5, CSS Modules, in-house router and stores. Runtime deps: `react`, `react-dom` only. |
| Build / tests | `npm run build` = `tsc --noEmit && vite build` → `dist/`. Vitest unit tests in `tests/`. GitHub Actions CI: typecheck, test, asset check, build. |
| Cloudflare | `wrangler.jsonc` deployed `dist/` as **static assets only** (SPA fallback), no Worker code, no bindings. `public/_headers` sets caching/security headers for static files. |
| Backend / API | None. |
| Orders | `src/services/orderService.ts`: an `OrderService` interface with a `MockOrderService` (simulated delay, demo order number, idempotency key). This is the seam where the real API plugs in. |
| Basket | `src/store/cart.ts` persists only `{ pid, config, qty }` per line (localStorage, versioned). Names and prices are always re-derived from `src/data/catalog.ts` — so the server can (and must) recompute prices itself. |
| Environment variables | Effectively none (only Vite's `BASE_URL`). `.gitignore` already covered `.env*`, `.dev.vars`, `.wrangler/`. |
| Third-party integrations | Google Fonts only. No payments, analytics or email. |

**Missing for production features:** server-side code, secret handling, a Square integration,
an API surface with consistent errors/CORS/logging, and separate dev/prod configuration.

## What Phase 1 adds

One Worker serves both the website and the API — no second application:

```
                 ┌──────────────── Cloudflare Worker (wrangler.jsonc) ────────────────┐
 browser ──────▶ │ /api, /api/*  → worker/index.ts  (run_worker_first)                 │
                 │                  ├─ CORS check (own origin + ALLOWED_ORIGINS)       │
                 │                  ├─ loadConfig(env)  → validated AppConfig          │
                 │                  ├─ Router → route handler                          │
                 │                  │     GET /api/health                              │
                 │                  │     GET /api/dev/square  (dev + sandbox + token) │──▶ Square Sandbox
                 │                  ├─ ApiError → JSON error envelope                  │    connect.squareupsandbox.com
                 │                  └─ redacted JSON log line per request              │
                 │ everything else → ASSETS binding → dist/ (unchanged, SPA fallback)  │
                 └──────────────────────────────────────────────────────────────────────┘
```

```
worker/
  index.ts              entry: API vs. static assets, error boundary, request log
  env.ts                Env bindings, loadConfig() validation (names only, never values)
  http/router.ts        tiny method + path router (404 / 405 handling)
  http/errors.ts        ApiError and the error envelope contract
  http/respond.ts       JSON responses (no-store, nosniff, request id)
  http/cors.ts          origin allowlist, preflight
  lib/log.ts            structured logs with key/value redaction
  square/client.ts      fetch-based Square client (sandbox/production hosts, pinned Square-Version)
  routes/health.ts      GET /api/health
  routes/diagnostics.ts GET /api/dev/square
  services/*.ts         interfaces only for orders, checkout, newsletter, reservations, notifications
tests/worker/           backend tests (run by the existing `npm test`)
```

### Phase 2A — menu & Square Catalog

`worker/catalog/` joins the website menu to Square Catalog by a hidden `aom_id` attribute.
New endpoints: `GET /api/menu` (public, cached), `POST /api/cart/quote` (server-side pricing),
`GET /api/dev/catalog/preview` and `POST /api/dev/catalog/import` (development + Sandbox only).
See [`CATALOG.md`](CATALOG.md).

### Decisions

- **No Square SDK.** The REST API over `fetch` keeps the Worker dependency-free, small and
  Workers-native. The client centralizes the host, `Square-Version` (pinned to `2026-11-18`),
  timeouts and error mapping, so swapping in the SDK later stays local to `square/client.ts`.
- **Fail safe configuration.** Any `APP_ENV` other than `development` is production.
  Development may only use the Sandbox (and Sandbox application IDs); production may not use
  the Sandbox. Missing or invalid credentials disable Square features with a clear message
  instead of failing at request time.
- **Diagnostics are invisible in production.** `/api/dev/square` returns the same 404 as an
  unknown path unless `APP_ENV=development` *and* `SQUARE_ENVIRONMENT=sandbox`, and it requires
  a bearer token compared in constant time. It only calls ListLocations (read-only).
- **Secrets never leave the server.** The access token lives only in the Square client's private
  field and the outbound `Authorization` header; responses and logs are tested for leaks.
- **No database.** Nothing needs storing yet; Square holds orders and payments. Revisit for
  reservations or newsletter if Square/a provider can't own that data (Cloudflare D1/KV).
- **Frontend untouched.** The only frontend-adjacent change is a Vite dev-server proxy for `/api`
  (development only; it doesn't affect the production bundle).

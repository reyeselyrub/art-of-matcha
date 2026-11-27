# Art of Matcha — Public Portfolio Deployment & Environment Isolation Guide

> **Deployment Safety Notice:** Do **not** deploy to Cloudflare without explicit authorization. Live payments (`env.production`) remain intentionally disabled.

---

## 1. Three-Environment Cloudflare Workers Architecture

Art of Matcha enforces strict isolation across three distinct environments defined in [`wrangler.jsonc`](../wrangler.jsonc):

| Environment | Worker Name | `APP_ENV` | `PUBLIC_DEMO_MODE` | Square / Resend Secrets | Purpose & Security Boundary |
|---|---|---|---|---|---|
| **Public Portfolio Demo (`--env demo`)** | `art-of-matcha-demo` | `production` | `"true"` | **NONE (0 secrets)** | Publicly shareable interactive portfolio site. Stateless demo menu/quote/pickup/reservation availability, browser-session reservation demo, unmistakable `"Demo — No payment processed"` checkout confirmation, synthetic client-side `/staff` showcase. All `/api/dev/*` and `/api/staff/dev-login` return `404`; all mutating order/payment/reservation/staff routes return `403`/`401`. |
| **Private Square Sandbox Dev (default)** | `art-of-matcha-dev` | `development` | `"false"` | Square Sandbox + Resend Sink (`.dev.vars`) | Private engineering & live Square Sandbox integration testing (real Sandbox Payment Links, KV checkout sessions, SQLite Durable Object reservations, Sandbox customer groups). Never exposed publicly. |
| **Production (`--env production`)** | `art-of-matcha` | `production` | `"false"` | **UNCONFIGURED (Disabled)** | Reserved for a real business client only. Fails closed (`square: not_configured`, placeholder policies blocked, Cloudflare Access required on `/staff`) until real verified credentials are provisioned. |

---

## 2. Why `art-of-matcha-demo` Is Safe for Public Portfolio Hosting

1. **Zero Credentials in Runtime:** `env.demo` has no Square access token, no Resend API key, no `STAFF_API_TOKEN`, no `DIAGNOSTICS_TOKEN`, and no Cloudflare KV or Durable Object write bindings. Even if a secret were misconfigured, `loadConfig()` strips credentials when `PUBLIC_DEMO_MODE=true`.
2. **Entrypoint API Firewall (`worker/demo/publicDemo.ts`):** Every `/api/*` request is intercepted at the top of `handleApi()` before the main router is ever reached. Outbound `fetch` to Square or Resend is architecturally unreachable.
3. **Zero Shared State Exhaustion:** Anonymous visitors cannot write to shared KV or SQLite Durable Objects. Demo checkout orders (`AOM-DEMO-...`) and demo table reservations (`RES-DEMO-...`) live exclusively inside each visitor's browser `sessionStorage`.
4. **Hardened Security Headers (`public/_headers`):**
   - `/assets/*`: `Cache-Control: public, max-age=31536000, immutable`
   - `/*`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`

---

## 3. Recommended Publishing Workflow (When Authorized)

### Step A — Pre-Publish Local Checks
```bash
npm run typecheck
npm test
npm run check:assets
npm run build:demo
```

### Step B — Local Preview of the Exact Public Demo Worker
```bash
npm run preview:demo
```
Verify:
- `GET /api/health` returns `{"environment":"demo","publicDemoMode":true,"checks":{"config":"ok","square":"demo_isolated",...}}`.
- `GET /api/dev/square` returns `404`.
- `POST /api/checkout` returns `403 demo_mode_read_only`.
- Checkout shows `"Demo — No payment processed"` and produces a local `AOM-DEMO-...` confirmation.
- `/staff` opens the synthetic **Portfolio Showcase** using fictional `@example.invalid` guests.

### Step C — Deploy Public Portfolio Demo (Only When Explicitly Authorized)
```bash
npx wrangler login
npm run build:demo
npx wrangler deploy --env demo
```

### Step D — Custom Domain & DNS (Recommended)
Attach a clearly portfolio-branded subdomain in Cloudflare Dashboard → **Workers & Pages → `art-of-matcha-demo` → Settings → Domains & Routes**, for example:
- `matcha-demo.<your-portfolio-domain>` (recommended — keeps the portfolio context unmistakable), or
- `art-of-matcha-demo.<your-subdomain>.workers.dev`.

Do **not** bind real commercial domains or configure live Square/Resend production secrets on `art-of-matcha-demo`.

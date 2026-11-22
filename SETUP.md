# Art of Matcha — setup

The website (React + Vite) and its API (a Cloudflare Worker in `worker/`) live in this one
project and deploy together as one Worker. See `docs/ARCHITECTURE.md` for the design.

> **Phase 1 status:** infrastructure only. The API has a health check and a development-only
> Square Sandbox connectivity check. No orders, checkout or payments are implemented, and the
> website still uses its simulated checkout.

---

## 1. Install and start

Requirements: Node.js 22 (see `.nvmrc`; 18.18+ works) and npm.

```bash
npm install
npm install -D wrangler      # Cloudflare CLI, once (scripts fall back to npx wrangler)
npm run dev                  # website → http://localhost:5173
```

Other commands: `npm test` (all unit tests, frontend + backend), `npm run typecheck`
(frontend + worker), `npm run build` (production build into `dist/`).

## 2. Configure Cloudflare

1. Create a free Cloudflare account, then sign in from the terminal: `npx wrangler login`.
2. Everything else is in `wrangler.jsonc` — you don't need to create anything in the dashboard first:
   - **default (development):** Worker `art-of-matcha-dev`, `APP_ENV=development`, `SQUARE_ENVIRONMENT=sandbox`.
   - **`env.production`:** Worker `art-of-matcha`, `APP_ENV=production`, `SQUARE_ENVIRONMENT=production`.
3. Requests to `/api/*` run the Worker; every other path is served from `dist/` exactly as before.

## 3. Get Square Sandbox credentials

Use **your developer Sandbox only**. Sandbox payments are never charged.

1. Sign in at <https://developer.squareup.com/apps> (create a free developer account if needed)
   and create an application (e.g. "Art of Matcha Dev").
2. At the top of the application page, switch to **Sandbox**.
3. **Credentials** page → copy the **Sandbox Application ID** (starts with `sandbox-sq0idb-`)
   and the **Sandbox Access token** (starts with `EAAA`).
4. **Locations** page → copy the ID of the default test location (letters and numbers, e.g. `L…`).

## 4. Where environment variables live

| Variable | Secret? | Local development | Deployed |
|---|---|---|---|
| `APP_ENV`, `SQUARE_ENVIRONMENT`, `ALLOWED_ORIGINS` | no | `wrangler.jsonc` `vars` | `wrangler.jsonc` (per environment) |
| `SQUARE_APPLICATION_ID`, `SQUARE_LOCATION_ID` | no, but per account | `.dev.vars` | `wrangler secret put` |
| `SQUARE_ACCESS_TOKEN` | **yes** | `.dev.vars` | `wrangler secret put` |
| `DIAGNOSTICS_TOKEN` | **yes** | `.dev.vars` | `wrangler secret put` (development Worker only) |

Locally:

```bash
cp .dev.vars.example .dev.vars    # Windows PowerShell: Copy-Item .dev.vars.example .dev.vars
```

Fill in the four Square values and a long random `DIAGNOSTICS_TOKEN`
(`node -e "console.log(crypto.randomUUID() + crypto.randomUUID())"`).

- `.dev.vars` (and `.dev.vars.*`) are git-ignored; only `.dev.vars.example` (no values) is committed.
- Never paste tokens into source files, `wrangler.jsonc`, chat, issues or screenshots.
- The access token is only ever used by the Worker. It is never sent to the browser, logged or returned.

## 5. Run the backend locally

```bash
npm run dev:api        # Worker + API on http://127.0.0.1:8787 (reads .dev.vars)
```

- `http://127.0.0.1:8787/api/health` should show `"config":"ok","square":"configured"`.
  In development the health check names any missing or invalid variable (never its value).
- To use the API from the Vite site, run `npm run dev` in a second terminal: Vite proxies `/api` to port 8787.
- `npm run preview:cf` builds the site and serves the real production bundle + API together on port 8787.
- Restart `npm run dev:api` after editing `.dev.vars`.

## 6. Test the Square connection

With `npm run dev:api` running:

```bash
npm run square:check
```

A successful run prints:

```
✓ Square sandbox authenticated (connect.squareupsandbox.com, API 2026-11-18, 180 ms)
✓ Location verified: Default Test Account · L… · ACTIVE · US USD
```

This calls `GET /api/dev/square`, which lists locations through Square's Locations API
(read-only — nothing is created and no payment is made) and confirms `SQUARE_LOCATION_ID`
belongs to the account and is `ACTIVE`. You can call it directly too:

```bash
curl -H "Authorization: Bearer <DIAGNOSTICS_TOKEN>" http://127.0.0.1:8787/api/dev/square
```

The endpoint only exists when `APP_ENV=development` and `SQUARE_ENVIRONMENT=sandbox`; in
production it returns 404.

## 6b. Menu and Square Catalog

With `npm run dev:api` running: `npm run catalog:preview` shows what the website would create or
map in your Sandbox catalog (read-only), and `npm run catalog:import -- --confirm <hash>` creates
exactly that. `http://127.0.0.1:8787/api/menu` then shows Square's prices and availability.
Details, safety rules and how the café owner manages the menu: [`docs/CATALOG.md`](docs/CATALOG.md).

## 7. Deploy the development environment

```bash
npx wrangler secret put SQUARE_APPLICATION_ID
npx wrangler secret put SQUARE_ACCESS_TOKEN
npx wrangler secret put SQUARE_LOCATION_ID
npx wrangler secret put DIAGNOSTICS_TOKEN
npm run deploy:dev         # builds and deploys art-of-matcha-dev (Square Sandbox)
```

Wrangler prints the URL (`https://art-of-matcha-dev.<your-subdomain>.workers.dev`). Check it with
`<url>/api/health` and `API_URL=<url> npm run square:check` (it sends the `DIAGNOSTICS_TOKEN` from
`.dev.vars`, so use the same value for the deployed secret). Stream logs with
`npx wrangler tail art-of-matcha-dev`.

`npm run deploy` deploys **production** (`--env production`). Until the client's live Square
credentials are added (section 9), production serves the website normally and `/api/health`
reports `"square":"not_configured"`.

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| `/api/health` shows `config: incomplete` | The `issues` list names the variable. Check `.dev.vars` spelling, no quotes or spaces, then restart `npm run dev:api`. |
| `SQUARE_APPLICATION_ID: invalid` | You pasted a production ID (`sq0idp-…`). Switch the Developer Console to **Sandbox** and copy that ID. |
| `square_unauthorized` (502) | Square rejected the token: it's the production token, expired/rotated, or from another app. Copy the **Sandbox Access token** again. |
| `location_not_found` (422) | The token works but the location belongs to another account. The response lists the IDs available to this token. |
| `square_unreachable` (504) | No connection to `connect.squareupsandbox.com` (offline, VPN/proxy, firewall). |
| `diagnostics_disabled` (503) / `unauthorized` (401) | Set `DIAGNOSTICS_TOKEN` in `.dev.vars` and restart; `square:check` reads it automatically. |
| `/api/dev/square` returns 404 | You're on production config (`APP_ENV` isn't `development` or Square isn't `sandbox`). That's intended. |
| `forbidden_origin` (403) | The calling site's origin isn't the Worker's own and isn't in `ALLOWED_ORIGINS` (wrangler.jsonc). |
| `Could not reach http://127.0.0.1:8787` | Start `npm run dev:api` first. |
| Wrangler says `Ready on http://127.0.0.1:8788` (not 8787), or the site 404s while the API works | Another `wrangler dev` is still running and holds 8787 (an old one started before `dist/` was built serves an empty site). Close that terminal, or point the check at the new port: `API_URL=http://127.0.0.1:8788 npm run square:check`. |
| `localhost:8787` doesn't respond but `127.0.0.1:8787` does | Wrangler listens on IPv4 only; some Windows tools resolve `localhost` to IPv6 first. Use `127.0.0.1`. |
| `wrangler: command not found` / prompts to install | Run `npm install -D wrangler`. |
| Site 404s at :8787 | Run `npm run build` (or `npm run preview:cf`) so `dist/` exists. |

## 9. Connecting the client's live Square account (production)

Never use your developer Sandbox credentials for live payments, and never put live
credentials in `.dev.vars` or the development Worker.

1. **The client owns the account.** The client's Square business account holds the money, the
   locations and the customer data. Either the client creates the application in *their own*
   Square Developer account and adds you as a collaborator, or you build an OAuth flow so they
   authorize your app (needed only if you'll serve several merchants). For one café the first is simpler.
2. **Production credentials** (Developer Console switched to **Production**): the production
   Application ID (`sq0idp-…`), a production access token, and the production Location ID of the
   café location that should receive orders. Have the client enter them directly:
   ```bash
   npx wrangler secret put SQUARE_APPLICATION_ID --env production
   npx wrangler secret put SQUARE_ACCESS_TOKEN  --env production
   npx wrangler secret put SQUARE_LOCATION_ID   --env production
   ```
3. **Domain:** add the client's domain as a custom domain on the `art-of-matcha` Worker, and to
   `env.production.vars.ALLOWED_ORIGINS` only if the API will be called from another origin.
4. **Before go-live (later phases):** set the Square webhook signature key as a production secret,
   test a full order end-to-end in Sandbox, confirm tax and pickup settings with the client in
   their Square Dashboard, and agree who can rotate tokens (rotate immediately if one is exposed).
5. Production deliberately has no diagnostics endpoint. Use `/api/health` and `npx wrangler tail art-of-matcha`.

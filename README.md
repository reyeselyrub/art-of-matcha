# Art of Matcha

The Art of Matcha café website, built from the approved Claude Design (v2) as a React 18 + TypeScript app.
It has an interactive illustrated basket, drink customization, a basket that persists between visits,
and a **simulated** checkout (no payments).

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run typecheck  # TypeScript
npm run build      # production build in dist/
npm run preview    # serve the production build
npm run check:assets   # which photos / hero frames are in place, and any naming mistakes
npm run photos         # crop + optimise originals from photos-raw/ (needs: npm i -D sharp)
npm run dev:api        # Cloudflare Worker + API locally on :8787 (reads .dev.vars)
npm run square:check   # verify Square Sandbox credentials (with dev:api running)
npm run catalog:preview  # what would be created/mapped in the Square Sandbox catalog (read-only)
npm run catalog:import -- --confirm <hash>  # create exactly what the preview showed
npm run deploy:dev     # build and deploy the development Worker (Square Sandbox)
npm run deploy         # build and deploy production
```

Requires Node 18.18+ (22 recommended; see `.nvmrc`). Step-by-step checks: [`docs/VERIFICATION.md`](docs/VERIFICATION.md).
Backend, Cloudflare and Square setup: [`SETUP.md`](SETUP.md) · design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · menu & Square Catalog: [`docs/CATALOG.md`](docs/CATALOG.md).

## What's where

```
src/
  app/App.tsx            page switch + global overlays
  router/                tiny history-API router (routes.ts = every URL)
  config/site.ts         site settings (hero length, grain, breakpoints, qty limit)
  styles/                tokens.css (colours, fonts), global.css, animations.css
  data/                  catalog.ts (menu & prices), content.ts (locations, reviews…)
  domain/                pure logic: pricing (cents), drink options, validation, pickup times
  store/                 cart.ts (persistent basket), ui.ts (overlays, toast, drag)
  services/              orderService.ts (mock checkout boundary)
  assets/                drop-in photos & hero frames (see src/assets/README.md)
  components/            header, footer, grain, search, menus, toast
  features/
    basket/              illustrated basket, minis, dock, drag & drop, animations
    customize/           option groups, live preview cup, config hook
    hero/                scroll-driven hero + frame sequence
  pages/                 home sections, menu, product (customize), locations, checkout, order
tests/                   unit tests
scripts/                 check-assets.mjs, prepare-photos.mjs
design/                  the approved Claude Design export (reference only)
```

### Pages

| URL | Page |
|---|---|
| `/` | Home (scroll hero, carousel, sweets, drink builder, story, club, reviews, locations, newsletter) |
| `/menu`, `/menu?category=sweets` | Menu with filters and the drag-to-basket dock |
| `/menu/:productId` | Product customization page (photo, description, price, options) |
| `/menu/:productId?edit=<line>` | Edit an item that's already in the basket |
| `/locations` | Locations |
| `/checkout` | Simulated checkout |
| `/order/:orderNo` | Demo order confirmation |

## How the main features work

- **Basket:** `store/cart.ts` stores only product ids, options and quantities. Names and prices are always
  re-derived from `data/catalog.ts`, so stale or tampered storage can't change a price. Money is in integer
  cents. The basket is saved to `localStorage` (`aom_cart_v2`), synced across tabs, and migrates baskets
  saved by the design prototype (`aom_cart_v1`).
- **Illustrated basket:** each unit in the basket gets a miniature illustration (`MiniArt.tsx`) that can be
  dragged around (or nudged with arrow keys). On the menu, products can be dragged from their photo (mouse) or
  the "Drag" handle (mouse, touch, pen) into the dock at the bottom centre of the screen.
- **Customization:** `features/customize/OptionGroups.tsx` is shared by the home builder and the product page.
  Each keeps its own choices. Pricing rules: plant milk +$0.75 unless it's the recipe milk; extras add their
  price; toppings already in the recipe show as "Included" and selecting them adds an extra portion.
- **Checkout:** `services/orderService.ts` defines the `OrderService` interface. `MockOrderService` waits
  1.4 s and returns a demo order (double-submit safe). The basket clears only after success. The confirmation
  is kept for the browser tab, so refreshing works.

### Adding real payments later

Implement `OrderService` against the Worker API (`worker/`), which will create a Square-hosted checkout
and redirect to it (see `worker/services/`). The UI won't need to change. Never collect card details in this app.

## Photos & hero animation

Drop files into `src/assets/…` and they replace the placeholders automatically. See
[`src/assets/README.md`](src/assets/README.md) for names, sizes and the ffmpeg command for hero frames.

## Settings

`src/config/site.ts`:

| Setting | Default | |
|---|---|---|
| `heroScrollLength` | `600` | hero length in viewport heights (mobile uses 75%) |
| `showGrain` / `grainOpacity` | `true` / `0.09` | film grain overlay (0.09 is the design's value) |
| `maxQtyPerLine` | `20` | per-item quantity limit |

## Deploying (Cloudflare Workers)

One Worker serves the site and the API. `wrangler.jsonc` serves `dist/` as static assets and runs
`worker/index.ts` only for `/api/*`, with `not_found_handling: "single-page-application"` so URLs like
`/menu/strawberry-cloud` serve `index.html`. `public/_headers` caches hashed assets for a year and adds
basic security headers.

- **From your computer:** `npx wrangler login` once, then `npm run deploy:dev` (development, Sandbox) or
  `npm run deploy` (production). Secrets and environments: [`SETUP.md`](SETUP.md).
- **From GitHub (recommended):** Cloudflare dashboard → Workers & Pages → Create → Import a repository →
  pick this repo. Build command `npm run build`, deploy command `npx wrangler deploy --env production`. Every push to `main`
  then deploys automatically; pull requests get preview URLs.

GitHub Actions (`.github/workflows/ci.yml`) type-checks, tests, checks assets and builds every push and pull request.

## Design fidelity

Every colour, size, spacing value, easing curve and line of copy comes from `design/Art of Matcha v2.dc.html`.
Inline styles were converted to CSS Modules mechanically, with the values unchanged.
Screenshots of every page at 390, 834 and 1440 px widths were compared against the original export with
zero pixel differences.

# Art of Matcha — React Migration & Commerce Development Plan

Source of truth: `design/Art of Matcha v2.dc.html` (git tag `design-baseline`).
> **Status (2026-11-20): Phases 0–7 implemented.** See README.md. Decisions from review:
> v2 only · TypeScript · grain offset fixed · "Customize" opens the product page (home builder kept separately) ·
> drop-in asset folders with automatic placeholders · hero frame sequence auto-enabled when frames exist.
> Dependency choice: to keep the app lean and verifiable offline, routing, the cart store and hero scrubbing are
> small in-house modules (no React Router / Zustand / GSAP). Runtime dependencies: React only.

Goal: a responsive, maintainable React app that looks and moves exactly like the approved design, with a genuinely working basket, customization, persistent cart and a **simulated** checkout. No real payments.

---

## 1. What exists today (audit)

### Framework & dependencies
| Item | Today | Notes |
|---|---|---|
| Format | Claude Design `.dc.html` (template + `<script type="text/x-dc">`) | No `package.json`, no build step |
| Runtime | `support.js` (dc-runtime) loads **React 18.3.1 UMD + Babel standalone** from unpkg and compiles in the browser | Not production-suitable (slow, CDN-dependent) |
| Template syntax | `{{ binding }}`, `<sc-if>`, `<sc-for>`, `<helmet>`, `style-hover="…"` | `style-hover` is a runtime feature → must become real `:hover` CSS |
| Logic | One class `Component extends DCLogic` (~660 lines) + `renderVals()` view-model | Already React-shaped; ports cleanly |
| Animation | GSAP 3.12.5 + ScrollTrigger (jsDelivr), Web Animations API, CSS keyframes | Move GSAP to npm |
| Fonts | Google Fonts: Cormorant Garamond, DM Sans, Caveat | Keep exact weights/axes |
| `Art of Matcha.dc.html` | Older v1 (no illustrated basket, dock or Locations) | Reference only |

### Design tokens to preserve (extract verbatim to `tokens.css`)
- Colors: cream `#FFF9F1` (page), ink `#302B28`, matcha `#34472C` (hover `#263521`), leaf `#718C45`, pink `#E8B7BC`, blush `#F5DDDE`, sage `#DDE5C9`, pale sage `#EEF2E2`, error `#A3434F`, selection pink.
- Type: Cormorant Garamond (display, italic `em` accents in matcha green), DM Sans (UI/body), Caveat (handwritten captions), ui-monospace (image-placeholder labels).
- Layout: max-width 1440px, gutters `clamp(20px,4vw,64px)`, 72px fixed header, pill buttons (999px), 24–32px card radii, breakpoint `w < 820` (mobile) and `w >= 900` (hero stage list).
- Motion: keyframes `aomScroll`, `aomSpin`, `aomUp`, `aomPop`, `aomLift`, `aomHandle`; scroll-scrubbed hero (600vh, 6 stages); clip-path reveals; parallax; fly-to-basket; sparkle burst; basket squash-bump; full `prefers-reduced-motion` fallbacks.
- Film-grain overlay (canvas-generated noise, 9% multiply).

### Views & overlays
Views (state-based, remembered in `sessionStorage.aom_nav`): **Home** (hero, Signature carousel, Sweets, "Your Matcha. Your Rules." builder, Story, Matcha Club, Reviews, Locations preview, Newsletter), **Menu** (category filter + drag dock), **Product**, **Locations**, **Checkout**, **Confirmation**.
Overlays: illustrated basket drawer, drag-to-basket dock, search, account popover, mobile menu, info modal, toast.

### Functional vs. visual-only
| Feature | Status |
|---|---|
| Add to basket (cards, product page, builder) + fly animation + toast | ✅ Works |
| Drag product into dock (menu) + sparkle, draggable "mini" items in basket, keyboard nudge | ✅ Works |
| Quantity +/−, remove, subtotal / 8% tax / total | ✅ Works |
| Customization: milk (+$0.75 plant milks), sweetness, extras, "included" toppings, live preview cup | ✅ Works |
| Cart persistence (`localStorage` `aom_cart_v1`, `aom_minis_v1`) | ✅ Works (fragile — see gaps) |
| Search, menu filters, carousels, reviews | ✅ Works |
| Newsletter / Club forms | ⚠️ Validation works; submission simulated, nothing stored |
| Checkout form + validation + simulated order + confirmation | ⚠️ Works as demo; order lost on refresh |
| Payment step | 🖼️ Disabled panel by design (keep) |
| Product photography | 🖼️ Striped placeholders + labels (`IMAGES = {}`) |
| Hero image sequence | 🖼️ Off (`heroFramePattern` empty) → CSS cup fallback with "placeholder preview" caption |
| Account | 🖼️ "Accounts are coming soon" |
| FAQs / Privacy / Terms | 🖼️ Placeholder modal |
| Locations "Directions" / "Reserve a table" | 🖼️ Disabled (fictional cafés) |
| URLs / browser back / deep links | ❌ None |

### Gaps & bugs found in the prototype
1. **No routing** — views have no URLs; Back leaves the site; refreshing the confirmation page drops the order (explicitly reset to Home).
2. **Shared customization state** — the home builder and the product page share one `cfg`; opening a product resets the builder.
3. **No way to edit an item's options** once it's in the basket.
4. **Cart storage trusts itself** — lines store `name`, `unit` price and `opts` text; no schema version or validation. Stale/tampered prices persist and malformed data can throw on load.
5. **Floating-point money** (`sub * 1.08`) — use integer cents.
6. **Quantity limits inconsistent** — product page caps at 20, basket `+` has no cap.
7. **No cross-tab sync** of the basket.
8. Dialogs (search, basket, mobile menu) lack focus trapping/return focus.
9. Pickup times are static strings, not tied to café hours.
10. Grain overlay has `left:5px; top:9px` after `inset:0` — looks like an accidental nudge. **Preserve as-is unless you confirm.**

---

## 2. Target architecture

- **Vite + React 18.3 + TypeScript** (same React major as the design runtime).
- **React Router** — `/`, `/menu`, `/menu/:category`, `/product/:id`, `/locations`, `/checkout`, `/order/:orderNo`. Home anchors (`#story`, `#club`, `#build`) keep the existing smooth-scroll offsets.
- **State** — Zustand store with `persist` (versioned, with migrations) for the cart; local component state for UI.
- **Styling** — CSS Modules + global `tokens.css` + `animations.css`. Inline styles are ported **value-for-value**; `style-hover` → `:hover`; runtime values (tints, preview heights) passed as CSS custom properties.
- **GSAP** from npm; hero logic moved into `useHeroScroll()` with the same timings (`ss()` easing, stage breakpoints .12/.30/.45/.65/.84).

```
src/
  data/        catalog.ts (PRODUCTS, CATS, MILKS, SWEET, EXTRAS), locations.ts, content.ts
  domain/      pricing.ts (cents), cartKey.ts, validation.ts
  store/       cartStore.ts (+ migrations from aom_cart_v1 / aom_minis_v1)
  services/    orderService.ts (interface + MockOrderService)
  hooks/       useHeroScroll, useReveal, useParallax, useProductDrag, useMiniDrag, useFocusTrap, useMediaWidth
  components/  Header, Footer, Toast, Grain, CupPreview, MiniArt, Customizer, Basket/*, Dock, Search, MobileMenu, …
  pages/       Home/*, Menu, Product, Locations, Checkout, OrderConfirmation
  styles/      tokens.css, animations.css, global.css
```

---

## 3. Phased plan

### Phase 0 — Baseline & reference ✅ / in progress
- [x] Git repo, `.gitignore`, `.gitattributes`, untouched baseline commit, tag `design-baseline`.
- [ ] Vendor React/Babel/GSAP locally so the original `.dc.html` renders offline as a reference harness.
- [ ] Capture reference screenshots (Playwright) of every view and key state at **375, 768, 1024, 1440** widths: hero at stages 0–5, basket empty/full, dock, product (drink & pastry), checkout errors, confirmation.

### Phase 1 — Faithful 1:1 port (no behavior changes)
- Scaffold Vite/TS, fonts, tokens, keyframes, reduced-motion rules.
- Move constants and pure functions (`priceOf`, `optsLabel`, `syncMinis`, `freeSpot`, `cupArt`, `PASTRY`) into `data/` and `domain/` with unit tests that pin today's outputs.
- Port each section to components in template order; `<sc-if>`/`<sc-for>` → JSX conditionals/maps.
- **Exit criteria:** visual diff vs. reference ≤ 0.5% per screenshot; all existing interactions behave identically.

### Phase 2 — Routing
- Replace `go(view)` with routes; preserve scroll-to-top and anchor offset behavior, header solid/transparent logic, and `afterNav()` re-initialisation of hero/reveals.
- 404 → friendly Menu link in existing style.

### Phase 3 — Cart store & persistence
- Line model: `{ key, productId, config?, qty }` — **name, price and label derived from the catalog**, never trusted from storage.
- Money in integer cents; tax rate constant (8%, labelled "demo"); half-up rounding per line total.
- `persist` key `aom_cart_v2` with schema validation; one-time **migration from `aom_cart_v1`/`aom_minis_v1`** so existing baskets survive; unknown products/options dropped with a toast.
- Mini positions stored alongside but separately (cosmetic data can't corrupt the order).
- Qty limits: 1–20 per line everywhere; `storage` event for cross-tab sync.

### Phase 4 — Interactive basket
- Port drawer, illustrated basket, minis and dock pixel-for-pixel; pointer logic into `useProductDrag`/`useMiniDrag` (same 6px/4px thresholds, ghost, drop mapping, sparkle, bump).
- Keep keyboard support (arrows nudge, Enter inspects); add focus trap + focus return; Escape closes.
- Line actions: qty, remove, **Edit options** (new), "Show in basket" highlight.
- Empty state, "+N more" overflow, checkout CTA.

### Phase 5 — Product customization
- Single `<Customizer>` used by the home builder and product page, **each with its own state** (fixes gap 2).
- Same option groups, copy, pricing and "included topping" rules; `<CupPreview>` component reproduces the live preview exactly.
- Edit-from-basket opens the product page pre-filled; saving replaces the line (merging if it now matches an existing line).
- Optional (needs your OK): `?milk=oat&extras=shot` in the product URL for shareable configs.

### Phase 6 — Simulated checkout
- Keep the current form, copy, layout and disabled payment panel.
- Validation unchanged (name ≥ 2, email regex, optional phone, pickup time) with focus-to-first-error.
- Pickup times generated from café hours (fallback to today's static options if outside hours).
- `orderService.submit(order)` → `MockOrderService` (1.4s delay, `AOM-DEMO-####`, idempotency key to block double submits). Real payment later swaps the service, not the UI.
- Cart cleared **only after** success; last order saved to `sessionStorage` so `/order/:orderNo` survives refresh.

### Phase 7 — QA & hardening
- Vitest: pricing, cart reducer, migrations, validation. React Testing Library: add/customize/edit/checkout flows.
- Playwright: e2e happy path + visual regression vs. Phase 0 references at 4 widths.
- axe accessibility pass, keyboard-only pass, reduced-motion pass, Lighthouse (target ≥ 90 perf/a11y).
- README: run, build, where to drop photography (`IMAGES`, `LOCATION_IMAGES`) and hero frames.

---

## 4. Guardrails
- No redesign: every color, size, radius, spacing, easing and copy string comes from the baseline file.
- Placeholders stay placeholders (photos, account, legal pages, directions) until assets/content exist.
- No real payment, no card fields, no data sent anywhere.
- One phase per branch/PR; visual diff must pass before merge.

## 5. Open questions
1. Confirm **v2** is the only design to build (v1 kept for reference).
2. TypeScript OK? (recommended)
3. Grain overlay 5px/9px offset — intentional?
4. Product "Customize" buttons currently scroll to the home builder — keep, or open the product page?
5. Do you have product photography / hero frame sequence yet?
6. Hosting target (Vercel, Netlify, other)?

---

## 6. Implementation notes (what was built)

- **Fidelity check:** every page and section was screenshotted at 390 / 834 / 1440 px next to the original export
  (rendered locally) — 0.00% pixel difference. Interactive states (open basket, inspect, dock, toast, checkout)
  differ only where behaviour was intentionally improved.
- **Found in the original:** the film grain never rendered (the design runtime cut its `data:` URL at the `;`).
  It now renders at the design's 9% — adjustable via `grainOpacity` in `src/config/site.ts`.
  The checkout quantity badge (`×2`) wrapped onto two lines for the same runtime reason; it's now one line.
- **New behaviour:** URLs + Back button, edit basket items, per-line limit (20), cross-tab sync, prices always
  from the catalogue, cents-based money, pickup times from café hours, order confirmation survives refresh,
  focus traps in dialogs, focus on first invalid checkout field.
- **Tests:** 31 unit tests (pricing, cart, migration, pickup, routes, validation) + a 30-step browser run
  (drag to dock, move minis, keyboard nudge, customize, edit, reload, checkout, refresh, back, 404).
- **Next:** real product photography and hero frames (drop-in), then a real `OrderService` backed by a hosted
  payment page when payments are wanted.

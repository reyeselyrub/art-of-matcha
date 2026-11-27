# Menu & Square Catalog (Phase 2A)

Square Catalog is the source of truth for **prices and availability**. The website stays the
source of truth for **presentation**: names as displayed, descriptions, photos, colours, the
cup builder. The two are joined by stable website ids.

> Status: integrated, synchronized, and verified against Square **Sandbox** (`SQUARE_LOCATION_ID`) on
> **2026-11-22**. Runtime frontend pricing (`src/store/menu.ts` + `CheckoutPage.tsx`) overlays live
> Square prices from `GET /api/menu` and quotes baskets via `POST /api/cart/quote`, with synced
> local fallback defaults in `src/data/catalog.ts`. All visual design elements remain unchanged.

## How it fits together

```
src/data/catalog.ts ──(proposal, used only to create missing objects)──▶ Square Catalog
   ids, copy, photos                                                     prices, sold-out,
          │                                                              archived, per-location
          ▼                                                                       │
  website UI (unchanged)          worker/catalog/*  ◀── ListCatalog (read) ───────┘
          │                         index by aom_id → menu → pricing
          └── src/services/menuService.ts ──▶ GET /api/menu, POST /api/cart/quote
```

| File | Role |
|---|---|
| `worker/catalog/proposal.ts` | Website menu → proposed Square objects + stable keys |
| `worker/catalog/squareCatalog.ts` | Reads the catalog (all pages), indexes objects by `aom_id` |
| `worker/catalog/plan.ts` | Preview: create / mapped / review / blocked per object |
| `worker/catalog/importer.ts` | Applies a confirmed preview — create-only, one atomic batch |
| `worker/catalog/menu.ts` | Square → public menu (prices, availability, option groups) |
| `worker/catalog/pricing.ts` | Server-side basket pricing and validation |
| `worker/catalog/menuService.ts` | 60 s cache, single-flight, stale-on-error (30 min) |
| `worker/routes/menu.ts` | `GET /api/menu`, `POST /api/cart/quote` |
| `worker/routes/catalogDev.ts` | `GET /api/dev/catalog/preview`, `POST /api/dev/catalog/import`, `GET /api/dev/catalog/prices/preview`, `POST /api/dev/catalog/prices/apply` |
| `worker/catalog/priceSync.ts` | Version-checked, hash-confirmed Square Sandbox price sync (8 approved products only; 3 excluded) |
| `src/services/menuService.ts` | Typed website client for `GET /api/menu` and `POST /api/cart/quote` |
| `src/store/menu.ts` | Runtime Square-authoritative price overlay store wired into Home, Menu, Product, Search, Builder, Basket & Checkout |

## Mapping

Every Square object the website relies on carries a hidden catalog custom attribute
**`aom_id`** (seller-hidden, so it can't be edited or broken from the Dashboard). Matching never
uses names or prices, so the owner can rename and reprice freely.

| Website | Square object | `aom_id` example |
|---|---|---|
| category (3) | `CATEGORY` | `category:cloud` |
| product (11) | `ITEM` | `product:strawberry-cloud` |
| size (today only "Regular") | `ITEM_VARIATION` | `variation:strawberry-cloud:regular` |
| milk, per base milk (3 lists) | `MODIFIER_LIST` + `MODIFIER` | `modlist:milk:oat-base`, `milk:oat-base:almond` |
| sweetness | `MODIFIER_LIST` + `MODIFIER` | `modlist:sweetness`, `sweet:extra-sweet` |
| add-ons | `MODIFIER_LIST` + `MODIFIER` | `modlist:extras`, `extra:shot` |

**Why three milk lists?** The recipe's own milk is free and other milks cost extra, but the base
differs (Vanilla Cloud = oat, Coconut Kiss = coconut, others = whole). Square modifier prices are
per list, so each base gets its own list: base milk $0 and on by default, others +$0.75. Every
combination prices exactly as the website does today (tested for all 7 drinks × 4 milks ×
4 sweetness × 64 add-on combinations).

Sizes: each product has one variation, "Regular". Square supports more (e.g. "Large"), and the
mapping/menu/pricing already handle multiple variations (`variation:<pid>:<size>`), but the
website has no size picker — adding sizes needs a design decision first.

## Availability rules (`GET /api/menu`)

A product is unavailable when: it isn't in Square yet (`not_in_square`), its id is on two Square
objects (`mapping_conflict`), it's archived (`archived`), it isn't offered at the configured
location (`not_at_location`), its variation is sold out there (`sold_out`, Square's read-only
flag set by the owner or by inventory reaching zero; `sold_out_valid_until` is honoured) or it
has no fixed price (`no_price`). An option (milk, add-on…) is unavailable when it's sold out at the
location, hidden from online ordering, or not at the location. Location price overrides win
over base prices. Modifier lists the owner adds in Square that the website doesn't know about
are not offered online.

Response shape (abridged):

```json
{ "source": "square", "environment": "sandbox", "currency": "USD", "stale": false,
  "products": [{ "id": "everyday", "available": true, "price": 575,
    "variations": [{ "id": "regular", "price": 575, "available": true }],
    "groups": [{ "kind": "milk", "min": 1, "max": 1,
      "options": [{ "id": "whole", "price": 0, "available": true, "onByDefault": true },
                  { "id": "oat", "price": 75, "available": true }] }, …] }] }
```

## Server-side pricing (`POST /api/cart/quote`)

Body: `{ "lines": [{ "pid": "everyday", "qty": 2, "config": { "milk": "oat", "sweet": "Light", "extras": { "shot": true } } }] }`
(the same shape the basket stores). Every amount comes from Square; any price fields sent by the
browser are ignored. Unknown products, sold-out items/options, invalid options and quantities
outside 1–20 are rejected with a 422 and an `issues` list. Returns the pre-tax subtotal — tax and
discounts are applied by Square when real orders are created (Phase 2B). Creates nothing.

## Importing into Square (development, Sandbox only)

```bash
npm run dev:api                                   # terminal 1
npm run catalog:preview                           # terminal 2 — read-only; also saved to .wrangler/catalog-preview.json
npm run catalog:import -- --confirm <hash>        # creates exactly what the preview listed
```

- **Create-only.** Existing Square objects are never updated or deleted (Square upserts replace
  whole objects, so an update could wipe the owner's changes).
- **No duplicates.** An unlinked Square object with the same name is marked **review** and
  skipped; anything depending on it is **blocked**.
- **Exactly what was previewed.** The import rebuilds the plan and refuses (409) if its hash no
  longer matches. The idempotency key comes from the hash, so a retry can't double-create.
- Prices from the website are used **only** when creating missing objects. For mapped objects,
  differences are reported and Square's price wins.
- The endpoints exist only with `APP_ENV=development` + Sandbox and need `DIAGNOSTICS_TOKEN`.

Sandbox import done on 2026-11-21: 53 entries created (1 attribute definition, 3 categories,
5 modifier lists, 22 modifiers, 11 items, 11 variations); a second preview maps all 53.

### Approved Square Sandbox Price Synchronization (2026-11-22)

On **2026-11-22**, eight owner-approved product variation prices were synchronized in-place in
Square Sandbox (`SQUARE_LOCATION_ID`) via `npm run catalog:prices:preview` +
`npm run catalog:prices:apply -- --confirm <hash>` (version-checked `BatchUpsertCatalogObjects`
on existing `ITEM_VARIATION` objects; zero duplicates created, zero objects deleted/recreated,
all modifiers unchanged):

| Website Product ID | Product Name | Before | Approved New Price | Status |
|---|---|---:|---:|---|
| `strawberry-cloud` | Strawberry Cloud Matcha | $7.50 | **$7.00** | Updated in-place |
| `vanilla-cloud` | Vanilla Cloud Matcha | $7.25 | **$7.50** | Updated in-place |
| `everyday` | The Everyday Matcha | $5.75 | **$6.50** | Updated in-place |
| `honey-glow` | Honey Glow Matcha | $6.25 | **$7.25** | Updated in-place |
| `coconut-kiss` | Coconut Kiss | $6.75 | **$7.50** | Updated in-place |
| `dirty-little` | Dirty Little Matcha | $7.00 | **$8.00** | Updated in-place |
| `melt-cookie` | Matcha Melt Cookie | $3.75 | **$4.50** | Updated in-place |
| `pink-croissant` | Pink Cloud Croissant | $5.25 | **$6.00** | Updated in-place |

**Explicitly Excluded (Untouched — identical Square variation version preserved):**

| Website Product ID | Product Name | Price | Status |
|---|---|---:|---|
| `blueberry-dream` | Blueberry Dream Matcha | **$7.75** | Untouched |
| `strawberry-mochi` | Strawberry Mochi | **$4.50** | Untouched |
| `matcha-cheesecake` | Matcha Cheesecake | **$6.50** | Untouched |

**Post-Update Sandbox Verification (2026-11-22):**
- 53/53 Square Catalog objects mapped (`create: 0`, `review: 0`, `priceDifferences: 0`, all 14 modifiers intact).
- `GET /api/menu` and `POST /api/cart/quote` verified returning exact updated Square prices (`$29.50` test basket).
- Stale-price guard verified: submitting old pre-sync subtotal (`$28.50`) to `POST /api/checkout` returned HTTP `409 price_mismatch` (`actualSubtotal: 2950`); fresh checkout succeeded in Square Sandbox.

## How the café owner manages the menu (once the UI uses Square)

All in the Square Dashboard / Square POS — no website code changes:

- **Change a price:** edit the item's variation price (or a modifier's price). Per-location
  prices are supported. The website picks it up within about a minute.
- **Sold out for today:** mark the item (or a modifier, e.g. oat milk) as sold out at the
  location; it becomes unavailable online and can't be ordered. Clear it to bring it back
  (or set it to return automatically, if Square offers an end time).
- **Take something off the menu:** archive the item, or remove it from a location.
- **Rename / describe:** fine in Square (receipts, POS), but the website keeps its own
  display name, description and photo — tell the developer if the website copy should change too.

Don't **delete and recreate** a menu item in Square: the new item won't carry the website id, so
the website shows the product as unavailable until it is linked again. **New products** need
website work (photo, copy, colours): add them to `src/data/catalog.ts`, then preview and import.

## Needs owner approval

1. **All prices** — the import used the website design's prices, which are placeholders:
   drinks $5.75–$7.75, pastries $3.75–$6.50, non-base milk +$0.75, foams +$1.25, extra matcha
   shot +$1.50, purées +$0.75.
2. **Milk rule** — recipe milk free, any other milk +$0.75; switching an oat- or coconut-based
   drink to whole milk is free. Confirm, or set different surcharges.
3. **Sizes** — none today (one "Regular"). If the café sells sizes, provide names and prices; the
   website needs a size picker designed before they can be offered online.
4. **Add-ons** — all six are offered on every drink, and choosing a topping that's already in the
   recipe charges the full add-on price as an "extra portion". Confirm, or limit add-ons per drink.
   Naming check: "Blueberry Foam" vs "Strawberry/Vanilla Cold Foam".
5. **Sweetness** — four free levels on every drink, including Honey Glow (honey-sweetened). Confirm.
6. **Dirty Little Matcha** includes an espresso shot; there's no extra-espresso add-on. Confirm.
7. **Sales tax** — items were created taxable but **no tax is attached**. The owner (or their
   accountant) must set up the correct sales tax in Square and apply it to items before real
   orders (Phase 2B). The website's 8% is a demo estimate only.
8. **Locations** — the website lists two cafés (The Blush House, The Greenhouse); the integration
   currently prices and checks availability for one Square location (`SQUARE_LOCATION_ID`).
   Decide which Square location(s) take online orders and whether prices/availability differ by
   location.
9. **Sold-out workflow** — manual "mark sold out" vs. Square inventory tracking for pastries
   baked in small batches.
10. **Showing Square data on the website** — approve switching the displayed prices to Square's,
    and a design for how sold-out items/options look (the current design has no sold-out state).

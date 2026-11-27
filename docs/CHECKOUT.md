# Square-Hosted Checkout & Payment Verification (Phase 3)

Phase 3 connects the Art of Matcha shopping basket and pickup selector to Square's official
Checkout API (`POST /v2/online-checkout/payment-links`) and Payments API (`GET /v2/payments/{id}`),
with authenticated webhook verification (`POST /api/webhooks/square`), durable session storage
(`CHECKOUT_STORE` KV + Square Order `metadata`), and a token-protected confirmation experience.

> **Current status:** Implemented and verified end-to-end against the **Square Sandbox**
> (`connect.squareupsandbox.com`). Production payments remain hard-locked off until the café owner
> approves live menu prices, sales tax rules, operating hours, preparation times, and refund policies.

---

## 1. Architecture & Canonical Order Ownership

### Why `CreatePaymentLink` Owns Order Creation
Square's `CreatePaymentLink` API (`POST /v2/online-checkout/payment-links`) accepts an inline
`order` specification and **creates a new Square Order itself** (`payment_link.order_id`). It does
not accept an existing `order_id` string.

If a backend called `POST /v2/orders` first and then called `POST /v2/online-checkout/payment-links`,
Square would create **two separate Square Orders** for one customer purchase (an orphaned unpaid
order and the payment-link order).

To guarantee **exactly one canonical Square Order** per checkout while preserving Phase 2B's direct
order endpoint and tests:

1. **Non-Persistent Order Preparation (`prepareOrderSpec()` in `worker/orders/service.ts`):**
   - Validates customer details, basket quantities, and pickup rules (ASAP / scheduled, operating
     hours, closed dates, minimum advance notice, preparation buffer, and cutoff times).
   - Performs a **fresh** (uncached, non-stale) read of the Square Catalog and Square Location.
   - Resolves authoritative Square `ITEM_VARIATION` and `MODIFIER` `catalog_object_id`s, verifies
     prices (`expectedSubtotal`), and builds the complete `SquareOrderInput` (`auto_apply_taxes: true`,
     `PICKUP` fulfillment in `PROPOSED` state, and `metadata`).
2. **Checkout Creation (`POST /api/checkout` → `worker/checkout/service.ts`):**
   - Calls `prepareOrderSpec()` (creating nothing in Square yet) and passes `squareOrderInput`
     directly to `POST /v2/online-checkout/payment-links`.
   - Square atomically creates the **single canonical Square Order** and the hosted Payment Link.
3. **Phase 2B Compatibility (`POST /api/orders`):**
   - Also uses `prepareOrderSpec()`, followed by `POST /v2/orders`, keeping all Phase 2B workflows
     and tests intact.

```
Customer Basket & Pickup Form (/checkout)
       │
       │  POST /api/checkout (Idempotency-Key)
       ▼
┌───────────────────── Cloudflare Worker (worker/) ─────────────────────┐
│ 1. prepareOrderSpec()  ──(fresh ListCatalog + RetrieveLocation)──────▶│ Square Sandbox
│ 2. createPaymentLink() ──(POST /v2/online-checkout/payment-links)────▶│  Creates 1 Order
│ 3. Persist session in CHECKOUT_STORE (KV) + Square Order metadata     │  + 1 Payment Link
└──────┬────────────────────────────────────────────────────────────────┘
       │  { checkoutUrl, orderNo, squareOrderId, accessToken }
       ▼
Browser redirects to Square-Hosted Checkout (square.link / checkout.square.site)
       │
       ├──▶ Webhook: POST /api/webhooks/square (HMAC-SHA256 verified)
       │       │
       │       ├─ RetrieveOrder + RetrievePayment from Square
       │       ├─ Verify location, order_id, currency, amount >= total, due === 0, COMPLETED
       │       └─ Transition Square Fulfillment: PROPOSED ──▶ RESERVED (kitchenEligible: true)
       │
       └──▶ Customer Redirect: /order/:orderNo?token=<accessToken>
               │
               └─ GET /api/checkout/:orderNo?token=...&reconcile=1
                  (Never trusts redirect alone; actively reconciles with Square if needed)
```

---

## 2. Coupons & Discounts

- `createCheckoutSession()` passes `checkout_options.enable_coupon: true` to Square's
  `CreatePaymentLink` API, enabling the promo-code field on Square's hosted checkout page for
  eligible **Square Marketing** coupons.
- If a merchant account tier does not support `enable_coupon`, the service catches the field error
  and automatically retries `CreatePaymentLink` without `enable_coupon` (`couponsSupported: false`).
- **Verification of Discounted Orders:** When a customer redeems a coupon on Square-hosted checkout,
  Square adds the discount to `order.discounts`, populates `order.total_discount_money`, and reduces
  `order.total_money` and `order.net_amount_due_money`. During payment verification,
  `reconcileCheckoutOrder()` reads Square's updated `total_discount_money` and `total_money` and
  verifies that the completed Square Payment covers the authoritative post-coupon `order.total_money`.
- **Known Limitations:**
  - `enable_coupon: true` evaluates coupons created in **Square Marketing** on the Square-hosted
    checkout page; custom promo codes entered outside Square's hosted page require attaching a
    Square Catalog `DISCOUNT` object to `order.discounts`.
  - The Square Sandbox Seller Dashboard does not provide the Square Marketing campaign builder UI,
    though `enable_coupon: true` is accepted by the Sandbox `CreatePaymentLink` API and order-level
    discount reconciliation is tested in our automated suite.

---

## 3. Payment Verification, Webhooks & Durable Storage

### Dual-Layer Durable Storage (`worker/checkout/store.ts`)
Critical payment and idempotency state never relies solely on per-isolate Worker memory:

1. **Cloudflare KV Namespace (`CHECKOUT_STORE` in `wrangler.jsonc` / `Env`):**
   - `aom:checkout:session:<orderNo>` — Durable `CheckoutSessionRecord` (7-day TTL)
   - `aom:checkout:sqorder:<squareOrderId>` — Reverse lookup index (`squareOrderId → orderNo`)
   - `aom:checkout:idem:<scopeKey>` — Durable idempotency record (`fingerprint`, `orderNo`, `accessToken`)
   - `aom:checkout:webhook:<eventId>` — Processed Square webhook `event_id` ledger
2. **Canonical Square Order `metadata` Recovery:**
   - Every order stores `aom_order_no`, `aom_token_hash` (SHA-256 of the customer's 256-bit
     `accessToken`), `aom_app_state`, `aom_pickup_mode`, and `aom_site_location` directly on the
     Square Order in Square's database.
   - If a request arrives at a cold KV edge location, `reconcileCheckoutOrder()` recovers the order
     directly from Square (`RetrieveOrder` / `SearchOrders`) and verifies the customer's
     `accessToken` against `metadata.aom_token_hash` in constant time.

### Server-Side Payment Verification Rules (`reconcileCheckoutOrder()`)
An order is **never** marked paid by the browser redirect. It only transitions to `paid` /
`preparing` (`paymentVerified: true`, `kitchenEligible: true`) after the backend fetches the live
Square Order (`GET /v2/orders/{id}`) and Square Payment (`GET /v2/payments/{id}`) and confirms:

1. `order.location_id === SQUARE_LOCATION_ID` and `payment.location_id === SQUARE_LOCATION_ID`
2. `payment.order_id === order.id`
3. `payment.amount_money.currency === order.total_money.currency`
4. `payment.status === "COMPLETED"`
5. `order.total_money.amount > 0`, `payment.amount_money.amount >= order.total_money.amount`, and
   `order.net_amount_due_money.amount === 0`

Once verified, `reconcileCheckoutOrder()` calls `PUT /v2/orders/{id}` (`UpdateOrder`) to transition
the pickup fulfillment from `PROPOSED` to `RESERVED`, releasing the order to Square POS / KDS.

---

## 4. Required Square Permissions & Environment Variables

### Minimum Square OAuth / Access Token Scopes
- `ITEMS_READ` — Read Square Catalog items, variations, modifiers, and taxes (`GET /v2/catalog/list`)
- `MERCHANT_PROFILE_READ` — Read location status, currency, and timezone (`GET /v2/locations/{id}`)
- `ORDERS_READ` & `ORDERS_WRITE` — Create, retrieve, search, and update orders and pickup fulfillments (`/v2/orders`, `/v2/online-checkout/payment-links`)
- `PAYMENTS_READ` (& `PAYMENTS_WRITE` for Payment Links / Sandbox payment testing) — Create hosted payment links and verify payment status (`GET /v2/payments/{id}`)

### Environment Variables
| Variable | Secret? | Purpose |
|---|---|---|
| `APP_ENV` | No | `"development"` or `"production"` (anything else fails safe to `"production"`) |
| `SQUARE_ENVIRONMENT` | No | `"sandbox"` (development) or `"production"` (live) |
| `ALLOWED_ORIGINS` | No | Comma-separated extra origins allowed by CORS |
| `SQUARE_APPLICATION_ID` | Secret / per account | Square Application ID (`sandbox-sq0idb-...` in Sandbox, `sq0idp-...` in Production) |
| `SQUARE_ACCESS_TOKEN` | **Secret** | Square API Bearer token (server-side only) |
| `SQUARE_LOCATION_ID` | Secret / per account | Target Square Location ID |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | **Secret** | Webhook subscription signature key for `x-square-hmacsha256-signature` |
| `SQUARE_WEBHOOK_NOTIFICATION_URL` | No (or secret) | Exact HTTPS webhook URL registered in Square Developer Console (e.g. `https://your-cafe-domain.example/api/webhooks/square`) |
| `DIAGNOSTICS_TOKEN` | **Secret (dev only)** | Bearer token protecting `/api/dev/*` endpoints in development |

---

## 5. Webhook Configuration

In the Square Developer Console (*Application → Webhooks → Subscriptions*):
1. **Notification URL:** `https://<your-domain>/api/webhooks/square`
2. **API Version:** `2026-11-18`
3. **Events to subscribe:**
   - `payment.created`
   - `payment.updated`
   - `order.updated`
   - `order.fulfillment.updated`
4. Copy the generated **Signature Key** and store it in `.dev.vars` (local) or via:
   ```bash
   npx wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY [--env production]
   npx wrangler secret put SQUARE_WEBHOOK_NOTIFICATION_URL [--env production]
   ```

---

## 6. Sandbox Testing Procedure

With `.dev.vars` configured for Square Sandbox:

```bash
npm test                # Run all 159 automated unit & integration tests
npm run dev:api         # Start local Cloudflare Worker on http://127.0.0.1:8787
npm run checkout:check  # Execute end-to-end live Square Sandbox checkout + payment verification
```

Or run the all-in-one verification script:

```powershell
powershell -ExecutionPolicy Bypass -File .wrangler\checks\p3-check.ps1
```

---

## 7. Remaining Client Approvals & Production Go-Live Checklist

Before enabling live production payments (`APP_ENV=production`, `SQUARE_ENVIRONMENT=production`):

1. **Menu Prices & Modifiers:** Café owner must review and sign off on every drink, pastry, milk surcharge, and topping price in their live Square Catalog.
2. **Sales Tax Setup:** Café owner / accountant must configure the local sales tax rule in the live Square Dashboard and apply it to taxable items.
3. **Pickup Hours, Lead Times & Cutoffs:** Café owner must approve real opening/closing hours, IANA timezone, holiday `closedDates`, base `prepTimeMinutes`, `minAdvanceMinutes`, and `cutoffMinutesBeforeClose` so a `businessApproved: true` policy replaces the development placeholders.
4. **Refund & Cancellation Policy:** Café owner must approve customer cancellation cutoff windows and refund handling in Square POS / Dashboard.
5. **Provision Production Cloudflare KV Namespace:** Create the production KV namespace (`npx wrangler kv namespace create CHECKOUT_STORE --env production`) and add its ID to `env.production.kv_namespaces` in `wrangler.jsonc`.
6. **In-Café POS / KDS / Printer Verification:** Verify on the physical café iPad / Square Stand / Square KDS that *Settings → Hardware → Printers → Order Tickets → Online and API Orders* is enabled for all three catalog categories.

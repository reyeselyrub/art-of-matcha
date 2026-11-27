# Order & Pickup Management (Phase 2B)

Phase 2B connects the shopping basket to Square's Orders API (`POST /v2/orders`, `GET /v2/orders/{id}`)
and implements server-side pickup fulfillment validation, duplicate order prevention, and a
6-stage order lifecycle.

> **Current status:** Implemented and verified against the **Square Sandbox**. Payments are not
> processed in Phase 2B, and the customer-facing checkout UI (`src/pages/checkout/CheckoutPage.tsx`)
> remains in simulated demo mode until Square-hosted checkout (Payment Links + webhooks) lands in
> Phase 3 and the business owner approves live operating hours and pricing.

---

## 1. Order API Architecture

```
Browser Basket (src/store/cart.ts)
  Only { pid, config, qty } — never prices
       │
       │  src/services/orderService.ts
       ▼
┌─────────────────── Cloudflare Worker (worker/) ───────────────────┐
│                                                                   │
│  GET  /api/pickup/config       → worker/routes/orders.ts          │
│    └─ resolvePickupPolicy() & getPickupAvailability()             │
│                                                                   │
│  POST /api/orders              → worker/routes/orders.ts          │
│    ├─ Rate Limiter (10 req / 60s per IP)                          │
│    ├─ Input & Quantity Limits (max 50 lines, 20/line, 50 total)   │
│    ├─ Pickup Policy & Window Validation (ASAP / Scheduled)        │
│    ├─ Idempotency Ledger (SHA-256 fingerprint + in-flight lock)   │
│    ├─ Fresh Square Catalog & Location Read (bypasses stale cache) │
│    ├─ Server-Side Pricing & Catalog Object ID Resolution          │
│    └─ Square Orders API: POST /v2/orders (PICKUP fulfillment)     │──▶ Square Sandbox
│                                                                   │    connect.squareupsandbox.com
│  GET  /api/orders/:orderId     → public status (PII redacted)     │
│  GET  /api/dev/orders/:orderId → dev-only raw Square diagnostics  │
└───────────────────────────────────────────────────────────────────┘
```

### Module Responsibilities

| File | Responsibility |
|---|---|
| `worker/orders/types.ts` | Contracts for order lifecycle states, pickup policies/slots, and order creation/status payloads |
| `worker/orders/lifecycle.ts` | Deterministic mapping between the 6 application states and Square Order, Payment, and Fulfillment states |
| `worker/orders/pickup.ts` | ASAP and scheduled pickup validation, timezone conversion, dynamic prep times, cutoff times, closed days, and production placeholder lock |
| `worker/orders/idempotency.ts` | `Idempotency-Key` validation, canonical payload fingerprinting, in-flight request coalescing, and deterministic Square keys |
| `worker/orders/service.ts` | Fresh Square Catalog resolution, price verification, Square `CreateOrder` / `RetrieveOrder` orchestration, and PII redaction |
| `worker/routes/orders.ts` | HTTP handlers for `/api/pickup/config`, `/api/orders`, `/api/orders/:orderId`, and `/api/dev/orders/:orderId` |
| `worker/http/rateLimit.ts` | Per-IP sliding-window rate limiter with standard `RateLimit-*` and `Retry-After` headers |
| `worker/square/webhook.ts` | Web-Crypto HMAC-SHA256 Square webhook signature verifier (`x-square-hmacsha256-signature`) prepared for Phase 3 |
| `src/services/orderService.ts` | Typed frontend client (`fetchPickupConfig`, `submitPickupOrder`, `fetchOrderStatus`, `ApiOrderService`) alongside existing `MockOrderService` |

---

## 2. Authoritative Pricing & Fresh Catalog Verification

1. **Frontend prices are never trusted.** `POST /api/orders` accepts only product IDs (`pid`),
   customization option IDs (`milk`, `sweet`, `extras`), and integer quantities (`qty`). Any price
   fields sent by a browser or tampering proxy are ignored.
2. **No stale cache for order authorization.** While `GET /api/menu` caches catalog reads for 60 s
   and falls back to 30-minute stale data during outages to keep browsing up, `POST /api/orders`
   **always reads a fresh catalog index and location status directly from Square**. If Square is
   unreachable, order creation fails closed (`503` / `504`).
3. **Catalog Object ID resolution.** Every order line is mapped to its live Square
   `ITEM_VARIATION` `catalog_object_id` (`variation:<pid>:regular`), and every drink customization
   is mapped to its live Square `MODIFIER` `catalog_object_id` (`milk:<base>-base:<milkId>`,
   `sweet:<slug>`, `extra:<extraId>`).
4. **Price mismatch protection.** When the caller includes `expectedSubtotal` (the pre-tax cents
   subtotal displayed to the customer), the server compares it against the fresh Square Catalog
   subtotal and rejects mismatches with `409 Conflict` (`code: "price_mismatch"`, returning both
   `expectedSubtotal` and `actualSubtotal`).
5. **Taxes.** Orders are created with `pricing_options: { auto_apply_taxes: true }`, instructing
   Square to apply all enabled location tax rules from Square Catalog and return the exact
   `total_tax_money`.

---

## 3. Pickup Fulfillment & Production Placeholder Guard

Each pickup order creates a Square `PICKUP` fulfillment (`fulfillments: [{ type: "PICKUP", state: "PROPOSED", pickup_details: { ... } }]`) containing:

- `recipient`: `display_name`, `email_address`, and optional `phone_number`
- `schedule_type`: `"ASAP"` or `"SCHEDULED"`
- `pickup_at`: RFC 3339 UTC timestamp
- `prep_time_duration`: ISO 8601 duration (e.g. `"PT10M"` for standard orders, scaling dynamically for larger orders above 4 items up to a configurable cap)
- `note`: optional barista instructions (sanitized, max 280 characters)

### Backend Pickup Validation Rules

- **Operating hours & timezone:** All timestamps are evaluated in the café's configured IANA
  timezone (`America/Chicago` in Sandbox) using `Intl.DateTimeFormat`.
- **Closed days:** Validates both weekly closed days (`operatingHours[day].closed`) and explicit
  holiday/closure dates (`closedDates: ["YYYY-MM-DD"]`).
- **Preparation buffer after opening:** The earliest scheduled pickup on any open day is
  `open + prepTimeMinutes` so baristas have time after opening to prepare the order.
- **Minimum advance notice:** Scheduled orders require at least
  `max(minAdvanceMinutes, prepTimeMinutes)` lead time from the current time.
- **Order cutoff time:** No new ASAP or same-day scheduled orders are accepted within
  `cutoffMinutesBeforeClose` minutes of closing.
- **Production placeholder lock:** Because the business owner has not yet finalized live operating
  hours, preparation times, and cutoff rules, current pickup policies carry
  `businessApproved: false` and `source: "development_placeholder"`. If `APP_ENV === "production"`,
  `resolvePickupPolicy()` refuses to activate any unapproved placeholder policy (`503 pickup_not_approved`).

---

## 4. Order Status Lifecycle & Square Mapping

Application lifecycle:

```
Draft ──▶ Awaiting Payment ──▶ Paid ──▶ Preparing ──▶ Ready for Pickup ──▶ Completed
                   │             │          │
                   └─────────────┴──────────┴──▶ Canceled
```

Square's Orders API does **not** have native enum states for `Awaiting Payment`, `Paid`, or
`Preparing`. Instead, `worker/orders/lifecycle.ts` maps the application state from the combination
of Square's `Order.state`, verified payment tenders (`tenders` + `net_amount_due_money`), and
`OrderFulfillment.state`:

| Application State | Square `Order.state` | Square Payment / Tenders | Square `Fulfillment.state` | `kitchenEligible` |
|---|---|---|---|---|
| **`draft`** | None or `DRAFT` | None | None or `PROPOSED` | `false` |
| **`awaiting_payment`** | `OPEN` | Unpaid (`tenders` empty, `net_amount_due_money > 0`) | `PROPOSED` | **`false`** |
| **`paid`** | `OPEN` | Verified (`COMPLETED` tender covering `total_money`, `net_amount_due_money === 0`) | `PROPOSED` | **`true`** |
| **`preparing`** | `OPEN` | Verified | `RESERVED` | **`true`** |
| **`ready_for_pickup`** | `OPEN` | Verified | `PREPARED` (`ready_at` set) | `false` |
| **`completed`** | `COMPLETED` | Verified | `COMPLETED` (`picked_up_at` set) | `false` |
| **`canceled`** | `CANCELED` | None or Refunded | `CANCELED` / `FAILED` | `false` |

**Hard Payment Gate:** `deriveOrderLifecycle()` and `canTransitionOrderState()` enforce that an
order with `paymentVerified === false` can **never** enter `paid`, `preparing`,
`ready_for_pickup`, or `completed`, and `kitchenEligible` is always `false`. Unpaid orders are
never exposed as confirmed kitchen orders.

---

## 5. Staff Workflow: How Orders Appear in Square POS, KDS & Printers

Orders created through Square's Orders API (`POST /v2/orders`) **do not automatically appear on
barista screens or print tickets unless specific API and hardware conditions are met:**

1. **Fulfillment object is mandatory:** Square POS Order Manager and Square KDS ignore API orders
   that lack a `fulfillments` array. Every order created by `POST /api/orders` includes a
   `PICKUP` fulfillment with `recipient`, `pickup_at`, and `prep_time_duration`.
2. **Payment & Fulfillment State (`PROPOSED` → `RESERVED`):**
   - While an order is unpaid (`OPEN` + `PROPOSED`, `net_amount_due_money > 0`), it remains in
     `awaiting_payment` and does **not** trigger kitchen ticket printing.
   - When payment completes in Phase 3 (via Square-hosted Checkout Payment Link or after
     webhook verification transitions the fulfillment to `RESERVED`), Square POS moves the order
     into the active **Orders → Active / Upcoming** queue, routes it to **Square KDS**, and triggers
     printer tickets.
3. **Required In-Café Device Configuration (must be verified on physical hardware before go-live):**
   - **Square POS App (iPad / Square Stand / Square Terminal):**
     - Enable *Settings → Orders → Online & Pickup Orders* and turn on visual/audio new-order alerts.
     - Under *Settings → Hardware → Printers → Create/Edit Printer Station → Order Tickets*,
       enable **"Online and API Orders"**, choose **"Auto-print new orders"**, and enable all three
       catalog categories (*The Cloud Collection*, *Matcha Classics*, *Sweet Little Things*).
   - **Square KDS (if used):**
     - Enable routing for **Pickup** fulfillments and all menu categories.
   - **Scheduled Order Firing Window:**
     - Square POS uses `pickup_at` minus `prep_time_duration` to decide when to fire scheduled
       orders to the kitchen printer/KDS (or prints immediately upon payment if configured for
       immediate printing).

---

## 6. How Square-Hosted Checkout Connects in Phase 3

Phase 2B builds the exact order foundation that Square's Checkout API consumes:

1. **Order Creation (Phase 2B — done):** The backend validates the basket against fresh Square
   Catalog prices, validates the pickup slot, and creates a Square Order (`squareOrderId`) in
   `OPEN` / `PROPOSED` (`awaiting_payment`) state.
2. **Payment Link Creation (Phase 3):** `POST /api/checkout` will call Square's Checkout API
   (`POST /v2/online-checkout/payment-links`) passing the already-created order or order payload
   and `checkout_options.redirect_url` pointing back to `/order/:orderNo`. The browser redirects
   to Square's hosted checkout page (`square.link` / `checkout.square.site`) — card data never
   touches our domain.
3. **Signed Webhook Verification (prepared in Phase 2B):** Square sends `payment.updated` and
   `order.updated` webhooks to `POST /api/webhooks/square`. The Worker verifies the
   `x-square-hmacsha256-signature` header using `verifySquareWebhookSignature()` in
   `worker/square/webhook.ts` with the `SQUARE_WEBHOOK_SIGNATURE_KEY` secret.
4. **Kitchen Release:** Once the verified webhook (and server-side `RetrieveOrder` / `GetPayment`
   check) confirms `payment.status === "COMPLETED"` and `net_amount_due_money.amount === 0`, the
   Worker transitions the order's pickup fulfillment state to `RESERVED`, releasing the paid order
   to the café's Square POS / KDS preparation queue.

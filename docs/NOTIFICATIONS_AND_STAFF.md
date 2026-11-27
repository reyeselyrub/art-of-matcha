# Pickup Notifications & Staff Order Workflow (Phase 4)

Phase 4 makes the post-payment order experience operational for customers and café employees:
- **Transactional Customer Notifications (`worker/notifications/`):** Branded HTML + plain-text
  order confirmation (`order_confirmed`) and ready-for-pickup (`order_ready`) emails with 3-layer
  idempotency, retry handling, and Sandbox customer protection.
- **Staff Order Management & Fulfillment Transitions:** Complete integration with Square POS Order
  Manager, Square KDS, and thermal ticket printers, plus verified fulfillment state transitions
  (`RESERVED` → `PREPARED` → `COMPLETED`).
- **Live Customer Order Tracking (`src/pages/order/OrderPage.tsx`):** Token-protected live
  preparation status (`Paid` → `Preparing in Café` → `Ready for Pickup` → `Completed`),
  notification delivery indicators, and Google Maps directions.

---

## 1. Transactional Email Provider Evaluation

We evaluated transactional email providers compatible with Cloudflare Workers (where raw TCP/SMTP
sockets are unavailable or discouraged in favor of HTTPS REST APIs):

| Provider | Workers `fetch` API | Native Provider `Idempotency-Key` | Deliverability & DX | Cost (Café Volume) | Verdict |
|---|---|---|---|---|---|
| **Resend** | First-class (`POST https://api.resend.com/emails`) | **Yes** (`Idempotency-Key` header, 24h window, 409 on payload conflict) | Modern JSON API, tags, webhook delivery tracking, clean DKIM/SPF setup | Free up to 3,000 emails/mo (~1,500 orders/mo); $20/mo for 50,000 | **Selected Primary Provider** |
| **Postmark** | Yes (`POST https://api.postmarkapp.com/email`) | No native HTTP idempotency header on `/email` | Excellent transactional deliverability, separate message streams | $15/mo for 10,000 emails (100/mo free trial only) | Strong alternative, lacks native HTTP idempotency header |
| **Amazon SES** | Requires AWS SigV4 request signing in Workers | No native idempotency header on `SendEmail` | High reliability, complex IAM + SigV4 + bounce SNS setup | $0.10 / 1,000 emails | Too much operational overhead for a single boutique café |
| **SendGrid** | Yes (`POST https://api.sendgrid.com/v3/mail/send`) | No native idempotency header | Legacy v3 API, shared IP reputation variability on lower tiers | Free 100/day; $19.95/mo | Inferior DX and no provider-side idempotency |

---

## 2. Three-Layer Exactly-Once Notification Delivery Architecture

Cloudflare KV is eventually consistent across global edge PoPs (up to ~60 s). Relying on KV alone
could allow two duplicate Square webhooks landing on different edge PoPs at the same second to
both pass a KV check and send two emails.

`dispatchOrderNotification()` in [`worker/notifications/service.ts`](../worker/notifications/service.ts)
prevents duplicate emails across all failure and concurrency modes using **three layers**:

1. **Layer 1 — In-Isolate In-Flight Coalescing (`inflightMap`) + Durable KV Record (`CHECKOUT_STORE`):**
   - Coalesces concurrent calls for `${orderNo}:${kind}` in the same isolate and checks
     `aom:notif:record:${orderNo}:${kind}` in `CHECKOUT_STORE`.
2. **Layer 2 — Strongly Consistent Optimistic Concurrency Lock on the Canonical Square Order:**
   - Before calling the email provider, the Worker claims the notification slot on the canonical
     Square Order (`PUT /v2/orders/{id}`) with the order's exact `version` and sets
     `metadata.aom_notif_confirmed = "claiming"` (or `metadata.aom_notif_ready = "claiming"`),
     stamping `"sent:<providerMessageId>"` upon completion.
   - Because Square's Orders database enforces strict optimistic concurrency on `version`, if two
     edge PoPs race on duplicate webhooks before KV replicates, Square accepts only one
     `UpdateOrder(version)` and rejects the second with `409 VERSION_MISMATCH`. The losing isolate
     re-reads the Square Order, sees the lock, and exits without sending a duplicate email.
3. **Layer 3 — Provider-Level `Idempotency-Key` Header (`Resend`):**
   - Every `POST https://api.resend.com/emails` call includes
     `Idempotency-Key: aom-email-${orderNo}-${kind}`. Even if a network drop occurs after Resend
     accepts the request and the Worker retries, Resend deduplicates at the provider edge.

### Hard Trigger Invariants
- **`order_confirmed` (Confirmation Email):** Dispatched **only** when `session.paymentVerified === true`.
  Unpaid (`draft` / `awaiting_payment`) or declined-payment orders never trigger a confirmation email.
- **`order_ready` (Ready-for-Pickup Email):** Dispatched **only** when `session.paymentVerified === true`
  **AND** `session.status === 'ready_for_pickup'` (`fulfillment.state === 'PREPARED'`). It is
  **never** triggered by a timer or estimated `prepTimeMinutes` elapsing.
- **Sandbox Customer Safety Guard:** In `SQUARE_ENVIRONMENT=sandbox`, `EMAIL_MODE` defaults to
  `"sandbox_sink"` (storing rendered messages in `aom:notif:outbox:${orderNo}:${kind}` without
  external delivery). Even when `EMAIL_MODE="resend"` is tested in Sandbox, any non-`@resend.dev`
  recipient address is automatically routed to Resend's official test sink (`delivered@resend.dev`)
  so actual customer email addresses are never emailed from Sandbox.

---

## 3. Staff Order Management Workflow (Square POS, Square KDS & Printers)

We prioritize Square's existing merchant tools (Square Point of Sale and Square KDS) rather than
introducing a separate tablet dashboard for baristas to juggle.

### End-to-End Staff Lifecycle in the Café

| Stage | Barista / System Action | Square `Order.state` | Square `Fulfillment.state` | App `status` | Customer Notification |
|---|---|---|---|---|---|
| **1. Checkout Created** | Customer clicks *Continue to Square Checkout* | `DRAFT` / `OPEN` | `PROPOSED` | `awaiting_payment` | None (`kitchenEligible: false`) |
| **2. Payment Verified** | Customer pays on Square; Worker verifies `RetrievePayment` + `RetrieveOrder` and calls `UpdateOrder` | `OPEN` | `PROPOSED` ──▶ **`RESERVED`** | `preparing` | **`order_confirmed` email sent** (`kitchenEligible: true`) |
| **3. In Preparation** | Order appears in Square POS **Orders** tab & **Square KDS**; kitchen ticket prints at bar | `OPEN` | `RESERVED` | `preparing` | Live tracking page shows *Preparing in Café* |
| **4. Ready for Pickup** | Barista taps **"Mark as Ready"** in Square POS (or bumps ticket on Square KDS) → `order.fulfillment.updated` webhook | `OPEN` | **`PREPARED`** (`ready_at` set) | `ready_for_pickup` | **`order_ready` email sent**; tracking page shows *Your Matcha Is Ready* |
| **5. Picked Up** | Customer picks up drinks; barista taps **"Picked Up / Complete"** in Square POS → `order.fulfillment.updated` webhook | **`COMPLETED`** | **`COMPLETED`** (`picked_up_at` set) | `completed` | Tracking page shows *Order Completed* |

### Required Square Hardware, Subscriptions & Device Configuration
An order with `RESERVED` pickup fulfillment in the Square Orders API **does not automatically print
a kitchen ticket** until the café's physical Square devices are configured as follows:

1. **Square POS (iPad / Square Stand / Square Terminal / Square Register):**
   - Free Square POS (or Square for Restaurants Free/Plus) supports **Order Manager** for `PICKUP`
     orders created via the Square Orders & Checkout APIs once paid.
   - On each counter POS terminal: open *More → Settings → Orders* and enable **Order Manager** and
     **New Order Alerts** (visual + chime).
2. **Kitchen Ticket Printer (Star Micronics Ethernet / Wi-Fi / USB Impact or Thermal Printer):**
   - On the Square POS device connected to the bar printer: open
     *Settings → Hardware → Printers → Create / Edit Printer Station → Order Tickets*.
   - Toggle **ON**: *"Use this printer for Order Tickets"* and *"Online and API Orders"*.
   - Select *"Auto-print new orders"* (or *"Enter number of tickets"*).
   - Under **Categories to Print**, check all three mapped catalog categories:
     - *The Cloud Collection*
     - *Matcha Classics*
     - *Sweet Little Things*
3. **Square Kitchen Display System (Square KDS — Optional):**
   - If the café uses an iPad or Android screen running the **Square KDS** app (requires Square KDS
     subscription or Square for Restaurants), enable routing for **Pickup** fulfillments and all
     three menu categories. Bumping an order on Square KDS transitions the Square fulfillment from
     `RESERVED` to `PREPARED`, which fires the `order.fulfillment.updated` webhook to our Worker
     and sends the customer's `order_ready` email.

> **Verification Boundary (API-Verified vs. Physical Hardware):**
> - **Verified live in Square Sandbox:** Payment Link & canonical Order creation, payment
>   verification, automatic `PROPOSED` → `RESERVED` transition, staff `RESERVED` → `PREPARED`
>   (`ready_for_pickup`) transition, staff `PREPARED` → `COMPLETED` transition, and both
>   `order_confirmed` and `order_ready` notification dispatches.
> - **Unverified until physical café hardware test:** Physical thermal ticket printing and Square
>   KDS screen display cannot be verified in Square's cloud Sandbox without a physical Square POS
>   tablet and Star Micronics printer paired to the merchant's account. This physical check must be
>   performed on-site before public launch.

# worker/services — planned feature modules (interfaces only)

These files describe the server-side services that later phases will implement. **None of them
are wired to an endpoint yet** — there are no placeholder or fake routes. Each module documents
its responsibilities, the data it needs and the rules it must follow, so the next phase can
implement it without re-deciding the architecture.

| Module | Phase | Responsibility |
|---|---|---|
| `orders.ts` | 2B | Turn a basket into a priced Square order (pricing done: `worker/catalog/pricing.ts`) |
| `checkout.ts` | 3 | Create a Square-hosted checkout (Payment Link) for an order; handle webhooks |
| `newsletter.ts` | later | "Join the Club" sign-ups with double opt-in |
| `reservations.ts` | later | Table reservation requests and availability |
| `notifications.ts` | later | Customer emails/SMS (order ready, booking confirmed) |

Shared rules for every service:

- Never trust prices, totals or discounts from the browser — recompute from the catalogue.
- Every write takes an idempotency key (the frontend `OrderService.submit` already sends one).
- Personal data (names, emails, phone numbers) is never logged.
- Credentials come from `AppConfig` (validated in `worker/env.ts`), never from `Env` directly.
- No database until a feature needs to store something Square can't hold for us.

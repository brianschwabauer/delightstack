---
"@delightstack/stripe": minor
---

Subscriptions:

- Fix: every subscription sync failed. The subscription list asked Stripe to expand `data.items.data.price.product`, one level past Stripe's limit of four, so the webhooks, `GET /subscription` and the sync after `POST` / `DELETE /subscription` all answered 400, and entitlements were never granted. The list now expands the price only and reads the plan from the price's `plan_id` metadata, then its lookup key.
- `PATCH /subscription` with `{ cancel_at_period_end: true | false }` schedules a cancel at the period's end, or undoes one that is pending, on the active, trialing or past_due subscription, then re-syncs. Its action is `update_subscription`, under the same admin rule as `cancel_subscription`. The client has `billing.api.setCancelAtPeriodEnd()`.
- `SubscriptionState` has `cancel_at_period_end` and the plan's price: `amount`, `currency` and `interval`.
- A sync stores the subscription state in the org's `json` under `billing_subscription` (`SUBSCRIPTION_JSON_KEY`), with the customer id, so an app can show it without calling Stripe. It needs an auth RPC with `getOrg`, and goes in the same write as the plan bits.

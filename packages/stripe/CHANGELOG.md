# @delightstack/stripe

## 1.8.0

### Minor Changes

- 352183c: Subscriptions:

  - Fix: every subscription sync failed. The subscription list asked Stripe to expand `data.items.data.price.product`, one level past Stripe's limit of four, so the webhooks, `GET /subscription` and the sync after `POST` / `DELETE /subscription` all answered 400, and entitlements were never granted. The list now expands the price only and reads the plan from the price's `plan_id` metadata, then its lookup key.
  - `PATCH /subscription` with `{ cancel_at_period_end: true | false }` schedules a cancel at the period's end, or undoes one that is pending, on the active, trialing or past_due subscription, then re-syncs. Its action is `update_subscription`, under the same admin rule as `cancel_subscription`. The client has `billing.api.setCancelAtPeriodEnd()`.
  - `SubscriptionState` has `cancel_at_period_end` and the plan's price: `amount`, `currency` and `interval`.
  - A sync stores the subscription state in the org's `json` under `billing_subscription` (`SUBSCRIPTION_JSON_KEY`), with the customer id, so an app can show it without calling Stripe. It needs an auth RPC with `getOrg`, and goes in the same write as the plan bits.

## 1.7.1

### Patch Changes

- bc85dba: `checkout_ui: 'elements'` works on a Stripe account that has Managed Payments on by default

## 1.7.0

### Minor Changes

- 2c54bfa: `checkout_ui: 'elements'` opens checkout sessions for a payment form on your own page (Stripe's Payment Element) instead of Stripe's embedded one, and `POST /checkout` says which form its `client_secret` is for

### Patch Changes

- Updated dependencies [a71516c]
  - @delightstack/utilities@2.2.0

## 1.6.0

### Minor Changes

- de77ce5: Works with SvelteKit 3 as well as SvelteKit 2.

  - The peer range is `^2.0.0 || ^3.0.0`, and the types resolve in both.
  - `createDevHandle` takes `env`: pass `env` from `cloudflare:workers`, where SvelteKit 3's Cloudflare adapter keeps the bindings. Without it, it patches `event.platform.env` as before.
  - Auth reads a visitor's place from the request when there is no `event.platform`, so sessions keep their city and country.
  - The auth and billing guards can send people to a sign-in or pricing page on another domain, which SvelteKit 3 otherwise refuses.

### Patch Changes

- Updated dependencies [de77ce5]
  - @delightstack/utilities@2.1.0

## 1.5.1

### Patch Changes

- 8754a75: `secret_key` takes a Stripe restricted key (`rk_...`) as well as a secret key

## 1.5.0

### Minor Changes

- 8304360: `managed_payments: true` creates checkouts through Stripe Managed Payments (Stripe is the merchant of record), and a plan's `tax_code` is synced to its Stripe product

## 1.4.4

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [9e06ebd]
  - @delightstack/utilities@2.0.1

## 1.4.3

### Patch Changes

- aba3680: `POST /checkout` for a recurring plan now returns 409 when the customer already has an active, trialing or past_due subscription, instead of starting a second subscription billed alongside the first. Send plan changes for such customers to `POST /subscription`. One-time purchases are unaffected.

  A plan's `trial_days` now apply only to a customer's first subscription. A customer who has had any subscription before, canceled ones included, gets no trial from `POST /subscription` or `POST /checkout`, so canceling and subscribing again no longer restarts the trial.

  `POST /subscription` and `POST /checkout` now return 400 for a plan marked `archived`, matching `GET /plan`, which already hides those plans.

  `MeterDefinition.aggregation` no longer accepts `'max'`, which Stripe meters reject. A config that used it must switch to `'sum'`, `'count'` or `'last'`. The install instructions no longer tell you to add `stripe` yourself; it is already a dependency.

- Updated dependencies [e1c7472]
  - @delightstack/utilities@2.0.0

## 1.4.2

### Patch Changes

- 0475738: The routes of the database, auth, billing and image handles no longer send the text of a server failure to the browser. From status 500 up the answer is "Something went wrong on our side. Try again in a moment." with the status and code, and the error itself goes to the server log with the package's name in front. Below 500 the message and code are the ones that were thrown.

  A request body that isn't valid JSON is a 400 (`invalid_json`, "The request couldn't be read.") in the auth, billing and database routes. In auth it was a 500.

  `@delightstack/utilities` exports what they use: `publicError(error, context)` for the answer and the log, `readJson(request)` for the body, and `SERVER_ERROR_MESSAGE`.

- Updated dependencies [91e6bbe]
- Updated dependencies [0475738]
  - @delightstack/utilities@1.7.0

## 1.4.1

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- 0a740bd: - `onOneTimePurchase` runs only once a purchase is paid. A delayed method such as a bank debit completes checkout before the money arrives; that purchase is now granted from `checkout.session.async_payment_succeeded` instead of at checkout, and a debit that fails is never granted. Register that event on any production webhook endpoint you created yourself (dev mode registers it for you).
- Updated dependencies [a3b6364]
- Updated dependencies [22e5232]
  - @delightstack/utilities@1.5.0

## 1.4.0

### Minor Changes

- b7a2b33: `checkout_options` in the billing config: extra Stripe Checkout Session parameters for POST /checkout (terms-of-service consent, custom text, and the like), as an object or a function of the plan. The package's own parameters (mode, customer, line items, return URL, metadata, invoice and trial settings) always win.

## 1.3.1

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1

## 1.3.0

### Minor Changes

- e876f30: Harden Stripe billing routes and webhooks, and let the rate limiter take options per call.

  `@delightstack/stripe`:

  - Webhook signatures are verified with `constructEventAsync` and Web Crypto. The sync check threw on Cloudflare Workers, so every webhook was rejected as an invalid signature.
  - Outside dev mode a missing `webhook_secret` is now a `billing/webhook_secret_missing` error on every webhook; endpoints are only auto-registered in dev mode. Unsigned webhook requests are rejected before any Stripe call.
  - A `customer_id` cached in `org_state` is used only after Stripe confirms the customer's metadata names the caller's org (or user), or names no owner at all; a customer naming another org or user, or a deleted or missing one, is looked up by metadata instead and the cache is rewritten. Customers created outside the package should carry the same `org_id` / `user_id` metadata keys.
  - New `authorize(event, action)` config option. Without it, in org scope, billing changes return 403 when `locals.is_org_admin === false`; read-only routes stay open to members.
  - New `allowed_coupons` config option. `POST /subscription` rejects any client coupon not in the list (every coupon when there is no list).
  - `POST /subscription` switches a `trialing` or `past_due` subscription instead of creating a second one, and creates subscriptions with an idempotency key. The key includes the customer's newest subscription, so subscribing again straight after a cancel is not swallowed as a replay.
  - In org scope, routes that create a customer return 400 when there is no `org_id`.

  `@delightstack/rate-limiter`:

  - `consume`, `check` and `getStatus` accept bucket options per call, remembered per key, so two limits sharing a Durable Object no longer overwrite each other's settings.
  - New `consumeIfAllowed(key, cost?, options?)` checks and consumes in one call and returns the bucket status.
  - New `rateLimitKey(ip)` helper: the /64 prefix for IPv6, the address itself for IPv4.
  - `check` and `consume` throw a `RangeError` for a negative or non-finite cost instead of corrupting the bucket.

### Patch Changes

- Updated dependencies [6e97deb]
  - @delightstack/utilities@1.4.0

## 1.2.1

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3

## 1.2.0

### Minor Changes

- 50161f1: Subscription syncs no longer wipe plan bits the package does not own. The package owns only the bits of entitlements some configured plan grants; a sync reads the org (`getOrg`, now typed to return `plan`), sets or clears those bits, leaves every other bit alone, and skips the write when nothing changes. Without `getOrg` on the auth RPC it still replaces the whole integer.

  `onSubscriptionChange` now runs on every re-sync: `POST /sync`, `POST /subscription` and `DELETE /subscription` always, subscription-mode `checkout.session.completed`, and subscription webhooks whose customer has only an `incomplete`, `unpaid` or `paused` subscription (reported with its real status, `plan_id: null` and no entitlements). A customer with no subscription at all is still not reported.

  New optional `stripe_api_url` config points the Stripe client at a fake server for tests and local development. The client now always uses the SDK's fetch HTTP client, so it works on Cloudflare Workers.

## 1.1.7

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2

## 1.1.6

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1

## 1.1.5

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0

## 1.1.4

### Patch Changes

- 8d69525: Every relative import in the built `dist/` is now a complete ESM specifier.

  The source files imported their siblings the way a bundler lets you — `from './error.helper'`,
  `from './helpers'`, `from './auth.client.svelte'` — and `svelte-package` copies specifiers
  through untouched, so the published `dist/` inherited them. Vite, esbuild and Rollup resolve
  those by probing for extensions and `index` files; Node's ESM loader does not. So the packages
  worked in every bundled context and failed the moment plain Node imported them — a SvelteKit
  SSR render step, a Vitest file that had not inlined the dependency, a one-off script — with
  `Cannot find module`.

  Relative specifiers now carry `.js` (a `.svelte.ts` rune module is `./x.svelte.js`), and
  directory imports name their `index.js`. `scripts/check-dist-specifiers.mjs`, wired into the
  root `build` and `test`, walks every `packages/*/dist/**/*.js` and fails the build on an
  incomplete relative specifier, so this cannot come back. No public API changed.

- Updated dependencies [8d69525]
  - @delightstack/utilities@1.2.2

## 1.1.3

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1

## 1.1.2

### Patch Changes

- Updated dependencies [a3e0a38]
  - @delightstack/utilities@1.2.0

## 1.1.1

### Patch Changes

- Updated dependencies [d86752e]
  - @delightstack/utilities@1.1.0

## 1.1.0

### Minor Changes

- b63d04e: Harden billing against Stripe's at-least-once delivery and eventual consistency. `customers.create` now sends a stable per-org/user idempotency key, so concurrent first requests (double-submits, parallel routes) and the ~1-minute lag in Stripe's customer search can no longer create duplicate customers — Stripe returns the same customer to every create. All webhook hooks now receive `event_id` (the Stripe event id) so apps can key grant-shaped side effects idempotently; `onOneTimePurchase`/`onPaymentSuccess`/`onPaymentFailed` docs now call this out explicitly. For cross-isolate webhook deduplication, a minimal `StripeEventStore` Durable Object is available from `@delightstack/stripe/worker` with a `durableObjectEventStore(binding)` adapter for `webhook_event_store` — optional, nothing new to deploy unless you opt in. When grant-shaped hooks run against the default in-memory (per-isolate) store, a one-time warning now explains the double-fire risk instead of staying silent.

### Patch Changes

- 0c92f48: Type-level fixes so consumer apps typecheck cleanly: the database schema's `Table` constraint no longer degenerates into an impossible `table_definition` union when a field generator's shape is `any`, and `StringFieldInputType` now matches the runtime (`tel` / `datetime-local` instead of `phone` / `datetime`); stripe's `PlanDefinition.entitlements` accepts `readonly string[]`; the images and ai request handles and utilities' `createDevHandle` are now generic over the event so they compose with SvelteKit's `Handle` without casts; the editor package no longer emits an `Editor` component export shadowed by the `Editor` class type (which made the component import type-only for consumers).
- Updated dependencies [0c92f48]
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/utilities@1.0.0

## 0.2.0

### Minor Changes

- **One-time plans.** A plan may now omit `interval` to become a one-time purchase: product sync creates non-recurring prices, `POST /checkout` uses `mode: 'payment'` (with invoice creation) and stamps `plan_id` metadata on every session, and the webhook resolves that metadata on `checkout.session.completed` to fire a new `onOneTimePurchase` hook — the app decides what a purchase grants (a credit, a timed pass, a permanent entitlement). Recurring plans are unchanged; `PlanInfo.interval` is now optional.

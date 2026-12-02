# @delightstack/rate-limiter

## 1.1.0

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

## 1.0.1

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

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

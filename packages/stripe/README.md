# @delightstack/stripe

Stripe billing for Cloudflare Workers and SvelteKit — products, metered usage, webhooks, and
subscription guards. Part of the [Delightstack](https://thedelight.co).

## Install

```bash
pnpm add @delightstack/stripe
```

## Entry points

| Import | Use |
| --- | --- |
| `@delightstack/stripe/server` | Worker-side billing: products, metered usage, webhook handling |
| `@delightstack/stripe/client` | Reactive Svelte 5 billing client |
| `@delightstack/stripe/sveltekit` | SvelteKit subscription guards |
| `@delightstack/stripe/types` | Shared types |

`svelte` and `@sveltejs/kit` are optional peer dependencies, required only when you use the
`client` / `sveltekit` entry points respectively.

## Who can change billing

Every billing route except the webhook needs a signed-in session. In org scope, routes that change
billing state (`change_subscription`, `update_subscription`, `cancel_subscription`, `add_payment_method`,
`set_default_payment_method`, `remove_payment_method`, `create_portal_session`,
`create_checkout_session`, `sync`) return 403 when `locals.is_org_admin` is `false`. Read-only
routes (`read_subscription`, `list_invoices`, `list_payment_methods`, `list_plans`, `read_config`)
stay open to every member. When `is_org_admin` is `undefined` (the auth config has no admin
permission, or the auth version does not set the flag) every route stays open. User-scoped billing is not restricted. `is_org_admin` is the admin permission bit from the
session token, so an org owner whose admin permission was removed is refused too; pass `authorize`
if ownership alone should count.

To decide yourself, pass `authorize`. It replaces the default rule and runs in both scopes:

```ts
defineBillingConfig({
	// ...
	authorize: (event, action) =>
		action.startsWith('list_') || action.startsWith('read_') || isBillingManager(event),
});
```

In org scope, routes that create a Stripe customer (`POST /subscription`, `/checkout`,
`/payment-method`) return 400 when the request has no `org_id`.

The `customer_id` cached in the `org_state` cookie is checked against Stripe before use. It is
used when the customer's metadata names the current org (org scope) or user (user scope), or
carries neither `org_id` nor `user_id`. When the metadata names another org or user, or the
customer is deleted or missing, the package finds the customer by that metadata instead and
rewrites the cache. Give customers created outside the package (imported, or made in the Stripe
dashboard) the same `org_id` / `user_id` metadata keys: the metadata search only finds customers
that carry them.

## Coupons

`POST /subscription` applies a client-supplied `coupon` only when it is listed in
`allowed_coupons`; any other coupon is a 400, and with no list every coupon is a 400.

```ts
defineBillingConfig({
	// ...
	allowed_coupons: ['LAUNCH20'],
});
```

A customer with an `active`, `trialing` or `past_due` subscription is switched to the new plan
rather than given a second subscription. New subscriptions are created with an idempotency key, so
a double submit returns the same subscription. `POST /checkout` for a recurring plan returns 409
for such a customer, since Checkout can only start a new subscription; switch plans with
`POST /subscription` instead.

A plan's `trial_days` apply only to a customer's first subscription: a customer who has had any
subscription before, canceled ones included, gets no trial on either route. Both routes return 400
for an `archived` plan.

## Checkout options

`checkout_options` adds Stripe Checkout Session parameters to `POST /checkout`: an object, or a
function of the plan being bought. The package's own parameters (`mode`, `customer`, `line_items`,
`ui_mode`, `return_url`, `metadata`, and the invoice and trial settings) always win.

```ts
defineBillingConfig({
	// ...
	checkout_options: {
		consent_collection: { terms_of_service: 'required' },
		custom_text: {
			terms_of_service_acceptance: { message: 'I agree to the [terms](https://example.com/terms).' },
		},
	},
});
```

Stripe rejects `terms_of_service: 'required'` until a terms of service URL is set in the
dashboard's public business details.

## Your own payment form

`checkout_ui: 'elements'` opens sessions for a form on your own page (Stripe's Payment Element)
instead of Stripe's embedded page. Load Stripe.js from `https://js.stripe.com/endive/stripe.js`,
the release that matches the session, and mount it with the returned secret:

```ts
const { client_secret } = await (await fetch('/api/billing/checkout', { method: 'POST', body })).json();
const checkout = stripe.initCheckoutElementsSdk({ clientSecret: client_secret });
checkout.createPaymentElement().mount('#payment');
const loaded = await checkout.loadActions();
if (loaded.type === 'success') await loaded.actions.confirm({ redirect: 'if_required' });
```

The response carries `checkout_ui` too, for an app that sells through both forms. To limit the
payment methods, pass `checkout_options: { allowed_payment_method_types: ['card'] }`. Managed
Payments has no such form, so the two options together throw.

## Managed Payments

`managed_payments: true` sells through [Stripe Managed Payments](https://docs.stripe.com/payments/managed-payments):
Stripe is the merchant of record and handles sales tax, disputes and receipts. Turn it on in the
Dashboard first, and give each plan an eligible `tax_code`, which the product sync writes to its
Stripe product.

```ts
defineBillingConfig({
	// ...
	managed_payments: true,
	plans: [
		{ id: 'pass', name: 'Pass', lookup_key: 'pass', amount: 1900, tax_code: 'txcd_10103100' },
	],
});
```

Stripe refuses the `checkout_options` it controls itself, such as `custom_text`, `automatic_tax`
and `payment_method_types`. `consent_collection` still works.

## Webhook secret

Set `webhook_secret` to the endpoint's signing secret from the Stripe dashboard. Outside dev mode
(`dev: false`, the default) a missing secret makes every webhook fail with a 500 whose `code` is
`billing/webhook_secret_missing` (the server log says what to set); nothing is registered with Stripe. In dev mode the endpoint is
registered on the first signed webhook, and each isolate keeps the secret it got. Signatures are
checked with `constructEventAsync` and Web Crypto, which is what Cloudflare Workers supports.

## Cancel at the period's end

`PATCH /subscription` with `{ "cancel_at_period_end": true }` schedules the customer's active,
trialing or past_due subscription to end when its period does; `false` undoes a cancel that is
pending. The subscription is re-synced and the answer is `{ subscription }`, the new state. It is
400 when `cancel_at_period_end` isn't a boolean and 404 when the customer has no such
subscription. Its action name is `update_subscription`, under the same admin rule as
`cancel_subscription`. On the client: `billing.api.setCancelAtPeriodEnd(true | false)`.

`DELETE /subscription` still cancels right away, or with `{ "cancel_at_period_end": true }` at the
period's end.

## Subscription state

`GET /subscription`, the client's `subscription`, the `PATCH` and `POST /subscription` answers and
the stored copy below share one shape, `SubscriptionState`:

| Field | |
| --- | --- |
| `subscription_id`, `status` | The customer's most relevant subscription (active > trialing > past_due > canceled) |
| `plan_ids`, `entitlements` | The plans its prices belong to, and what they grant |
| `current_period_start`, `current_period_end` | Milliseconds |
| `cancel_at_period_end` | It ends at `current_period_end` instead of renewing |
| `amount`, `currency`, `interval` | The plan's price: smallest currency unit (cents), lowercase code, `month` / `year` / `week` / `day` |
| `cancel_at`, `canceled_at`, `trial_start`, `trial_end` | Milliseconds, when set |

A price belongs to the plan named by its `plan_id` metadata (the product sync writes it on every
price it creates), else to the plan with its lookup key.

Every sync also stores the state in the org's `json` under `billing_subscription`
(`SUBSCRIPTION_JSON_KEY` from `@delightstack/stripe/server`), or `null` once the customer has none,
along with the Stripe `customer_id` when the json has none yet. An app can show the subscription
from the auth DB without a Stripe call. Other keys in the json are kept. This needs an auth RPC
with `getOrg`; without one nothing is stored.

## Plan bits

A subscription sync writes the org's `plan` integer through the auth RPC. The package owns only
the bits of entitlements some configured plan grants (each plan's `entitlements`, at their index
in `config.entitlements`). It reads the org with `getOrg`, sets or clears those bits, and leaves
every other bit as it was, so app-owned flags in `plan` survive. The plan bits and the stored
state go in one write, and nothing is written when neither would change. Pass an auth RPC with
`getOrg` (the `@delightstack/auth` server has it); without one the sync replaces the whole integer.

## `onSubscriptionChange`

The hook runs every time the package re-syncs a customer: the `customer.subscription.*` and
subscription-mode `checkout.session.completed` webhooks, and the `POST /subscription`,
`PATCH /subscription`, `DELETE /subscription` and `POST /sync` routes. When the customer has no active, trialing,
past_due or canceled subscription but has another one (`incomplete`, `unpaid`, `paused`, ...), the
hook gets that subscription's real status with `plan_id: null` and no entitlements. It does not
run for a customer with no subscription at all.

## Fake Stripe server

Set `stripe_api_url` to send every API call to another server, for tests and local development:

```ts
defineBillingConfig({
	secret_key: env.STRIPE_SECRET_KEY,
	publishable_key: env.STRIPE_PUBLISHABLE_KEY,
	stripe_api_url: dev ? env.STRIPE_API_URL : undefined, // e.g. 'http://localhost:12111'
});
```

Its protocol, host and port go to the Stripe SDK; any path is ignored. The client always uses the
SDK's fetch HTTP client, so it runs on Cloudflare Workers.

## Documentation

Full docs: <https://docs.thedelight.co>

## License

MIT © Brian Schwabauer

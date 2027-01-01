import type { RequestEvent } from '@sveltejs/kit';
import type Stripe from 'stripe';

/**
 * A plan definition that maps to a Stripe Product + Price.
 * Defined in code, synced to Stripe.
 */
export interface PlanDefinition {
	/** Unique plan identifier (used in code, stored as Stripe product metadata) */
	id: string;
	/** Human-readable name (synced to Stripe product name) */
	name: string;
	/** Plan description (synced to Stripe product description) */
	description?: string;
	/**
	 * Stripe tax code (synced to the Stripe product), e.g. 'txcd_10103100'. Stripe Tax
	 * works out the tax from it, and `managed_payments` needs one that is eligible.
	 */
	tax_code?: string;

	/** Stripe lookup_key for the price. Allows price migration without code changes. */
	lookup_key: string;

	/** Price amount in smallest currency unit (e.g. 999 = $9.99) */
	amount: number;
	/** Currency code (lowercase) @default 'usd' */
	currency?: string;
	/**
	 * Billing interval. Omit for a ONE-TIME plan (single payment, `mode: 'payment'`
	 * checkout) — grant its effects via the `onOneTimePurchase` hook.
	 */
	interval?: 'month' | 'year' | 'week' | 'day';
	/** Number of intervals between billings @default 1 */
	interval_count?: number;

	/**
	 * Entitlement names this plan grants.
	 * Maps to the auth package's entitlements array.
	 * @example ['premium', 'video-uploads']
	 */
	entitlements?: readonly string[];

	/** Trial period in days @default undefined (no trial) */
	trial_days?: number;

	/** Whether this plan is archived (hidden from new subscriptions) */
	archived?: boolean;

	/** Additional Stripe product metadata */
	metadata?: Record<string, string>;
}

/**
 * A usage meter definition for billing based on consumption.
 * Maps to Stripe Billing Meters.
 */
export interface MeterDefinition {
	/** Unique meter identifier */
	id: string;
	/** Human-readable display name */
	display_name: string;
	/** Event name used in meter event API */
	event_name: string;
	/** Aggregation formula */
	aggregation: 'sum' | 'count' | 'last';
	/** Value key in the event payload @default 'value' */
	value_key?: string;
}

/** The org fields the billing package reads back through `AuthServerRpc.getOrg` */
export interface AuthOrgRecord {
	json?: string | null;
	plan?: number | null;
}

/** Minimal RPC interface for the auth server (avoids hard dependency) */
export interface AuthServerRpc {
	updateOrg(id: string, data: { plan?: number; json?: string }): unknown;
	/**
	 * Read of the org record (the `@delightstack/auth` server's `getOrg`).
	 * Optional in the type, but pass it: with it the billing package
	 * read-modify-writes the org — it changes only the plan bits a configured
	 * plan can grant, leaves every other bit of `plan` alone, and merges into
	 * the org's `json` metadata. Without it, a subscription sync replaces the
	 * whole `plan` integer.
	 */
	getOrg?(
		id: string,
	): AuthOrgRecord | null | undefined | Promise<AuthOrgRecord | null | undefined>;
}

/**
 * Store used to deduplicate Stripe webhook events by event ID.
 *
 * Defaults to an in-memory store (TTL/cap) which is **per-isolate**: on
 * Cloudflare Workers a Stripe retry routed to a different isolate will not
 * see the event as processed and will re-run the handler. Subscription sync
 * is idempotent, but grant-shaped hooks (`onOneTimePurchase`,
 * `onPaymentSuccess`, ...) can double-fire. For production either:
 *
 * - key those hooks' side effects by `ctx.event_id` (always do this), and/or
 * - provide a durable store: export the `StripeEventStore` Durable Object
 *   from `@delightstack/stripe/worker` in your Worker, bind it, and pass
 *   `webhook_event_store: durableObjectEventStore(env.STRIPE_EVENTS)`.
 */
export interface WebhookEventStore {
	/** Returns true if the given Stripe event ID was already processed */
	has(event_id: string): boolean | Promise<boolean>;
	/** Marks the given Stripe event ID as processed */
	add(event_id: string): void | Promise<void>;
}

/**
 * The operation a billing route performs, passed to `BillingConfig.authorize`.
 *
 * Read-only: `read_subscription`, `list_invoices`, `list_payment_methods`,
 * `list_plans`, `read_config`. Every other action changes billing state.
 */
export type BillingAction =
	/** GET /subscription */
	| 'read_subscription'
	/** POST /subscription — create a subscription or switch its plan */
	| 'change_subscription'
	/** DELETE /subscription */
	| 'cancel_subscription'
	/** PATCH /subscription — schedule or undo a cancel at the period's end */
	| 'update_subscription'
	/** GET /invoice */
	| 'list_invoices'
	/** GET /payment-method */
	| 'list_payment_methods'
	/** POST /payment-method — starts a setup Checkout session */
	| 'add_payment_method'
	/** PATCH /payment-method/:id */
	| 'set_default_payment_method'
	/** DELETE /payment-method/:id */
	| 'remove_payment_method'
	/** POST /portal */
	| 'create_portal_session'
	/** POST /checkout */
	| 'create_checkout_session'
	/** GET /plan */
	| 'list_plans'
	/** GET /config */
	| 'read_config'
	/** POST /sync */
	| 'sync';

/** Checkout Session parameters an app may add (see `BillingConfig.checkout_options`) */
export type CheckoutOptions = Partial<Stripe.Checkout.SessionCreateParams> & {
	/**
	 * The payment methods to offer, e.g. ['card']. For `checkout_ui: 'elements'`, whose
	 * API version no longer takes `payment_method_types`.
	 */
	allowed_payment_method_types?: string[];
};

/** Minimal RPC interface for the websocket server (avoids hard dependency) */
export interface WebsocketRpc {
	broadcast(message: Record<string, unknown>): void;
}

/**
 * Configuration for the billing/stripe integration.
 * Pass to `defineBillingConfig()` to fill in defaults.
 */
export interface BillingConfig<E extends string = string> {
	/** Stripe secret key (sk_...), or a restricted one (rk_...) that may write products, prices,
	 *  customers and checkout sessions, and whatever else the app uses */
	secret_key: string;

	/** Stripe publishable key (pk_live_... or pk_test_...) */
	publishable_key: string;

	/**
	 * Stripe webhook signing secret. Required outside dev mode: without it
	 * every webhook fails with a `billing/webhook_secret_missing` error. In
	 * dev mode it may be omitted, and the webhook endpoint is auto-registered
	 * on the first webhook request.
	 */
	webhook_secret?: string;

	/** Whether the app is in dev mode @default false */
	dev?: boolean;

	/**
	 * Base URL for Stripe API calls, for tests and local development against a
	 * fake Stripe server. Its protocol, hostname and port go to the Stripe SDK
	 * (`protocol`/`host`/`port`); any path is ignored. Omit it to talk to
	 * Stripe itself.
	 * @example 'http://localhost:12111'
	 */
	stripe_api_url?: string;

	/** Base path for billing API routes @default '/api/billing' */
	base_path?: string;

	/** Plan definitions — products and prices defined in code */
	plans?: PlanDefinition[];

	/** Usage meter definitions */
	meters?: MeterDefinition[];

	/**
	 * Entitlement names that correspond to the auth package's entitlements array.
	 * Array index = bit position. Must match the auth config's entitlements array.
	 * Used to map plan entitlements to the auth system's bitwise encoding.
	 *
	 * The package owns only the bits of entitlements some plan in `plans`
	 * grants. A subscription sync sets or clears those bits in the org's `plan`
	 * and leaves every other bit (app-owned flags) as it was.
	 * @example ['premium', 'video-uploads', 'extra-usage']
	 */
	entitlements?: readonly E[];

	/**
	 * Whether billing is scoped to orgs or users.
	 * - 'org': Stripe customer = org. Subscription managed by org owner.
	 * - 'user': Stripe customer = user. Each user manages their own subscription.
	 * @default 'org'
	 */
	billing_scope?: 'org' | 'user';

	/**
	 * The public URL of the app (used for webhook registration and Billing Portal return URL).
	 * If omitted, derived from the first request's origin.
	 */
	app_url?: string;

	/**
	 * Additional origins that a client-provided `return_url` may point to
	 * (for Billing Portal and Checkout). The app's own origin is always allowed.
	 * Any other origin is rejected to prevent open-redirect/phishing.
	 * @example ['https://app.example.com']
	 */
	allowed_return_origins?: string[];

	/**
	 * Stripe coupon ids a client may pass as `coupon` to POST /subscription.
	 * Any other coupon is rejected with a 400. With no list, every
	 * client-supplied coupon is rejected.
	 * @example ['LAUNCH20']
	 */
	allowed_coupons?: readonly string[];

	/**
	 * Extra Stripe Checkout Session parameters for POST /checkout, such as
	 * terms-of-service consent or custom text. They are merged under the
	 * package's own: `mode`, `customer`, `line_items`, `ui_mode`,
	 * `return_url`, `metadata` and the invoice/trial settings always win.
	 * A function gets the plan being bought.
	 *
	 * Stripe refuses `consent_collection.terms_of_service` until a terms of
	 * service URL is set in the Dashboard's public business details.
	 * @example { consent_collection: { terms_of_service: 'required' } }
	 */
	checkout_options?: CheckoutOptions | ((plan: PlanDefinition) => CheckoutOptions);

	/**
	 * Who draws the payment form for POST /checkout.
	 * - 'embedded': Stripe's own page in a frame (`createEmbeddedCheckoutPage`).
	 * - 'elements': your page, with Stripe's fields in it (`initCheckoutElementsSdk`
	 *   and the Payment Element). Load Stripe.js from
	 *   `https://js.stripe.com/endive/stripe.js`: older versions refuse the session.
	 *   Managed Payments has no such form, so the two can't be combined.
	 *
	 * The route answers with the form its `client_secret` is for, as `checkout_ui`.
	 * @default 'embedded'
	 */
	checkout_ui?: 'embedded' | 'elements';

	/**
	 * Sell through Stripe Managed Payments: Stripe is the merchant of record
	 * and handles sales tax, disputes and receipts. Turn it on in the
	 * Dashboard first, and give every plan an eligible `tax_code`.
	 *
	 * Checkout sessions are then created without an invoice of their own
	 * (Stripe sends its own), and Stripe refuses `checkout_options` it controls
	 * itself: `custom_text`, `automatic_tax`, `payment_method_types`,
	 * `invoice_creation` and others.
	 * @see https://docs.stripe.com/payments/managed-payments/update-checkout
	 * @default false
	 */
	managed_payments?: boolean;

	/**
	 * Decides whether the signed-in caller may perform a billing route's
	 * action. Return false to reject the request with a 403.
	 *
	 * Without it: in org scope, actions that change billing state are
	 * rejected when `event.locals.is_org_admin === false` (an `undefined`
	 * flag, from an app with no admin permission or an auth version that
	 * does not set it, allows them).
	 * Read-only actions are open to every org member. User scope is not
	 * restricted.
	 */
	authorize?: (event: RequestEvent, action: BillingAction) => boolean | Promise<boolean>;

	/**
	 * Store used to deduplicate Stripe webhook events (idempotency).
	 * Defaults to an in-memory store (per-isolate, 24h TTL, capped size).
	 * Provide a durable implementation for multi-isolate deployments.
	 */
	webhook_event_store?: WebhookEventStore;

	/**
	 * Billing Portal configuration.
	 * @default { enabled: true }
	 */
	portal?: {
		/** Enable the Stripe Billing Portal @default true */
		enabled?: boolean;
	};

	/** Lifecycle hooks for billing events */
	hooks?: {
		/**
		 * Called every time the package re-syncs a customer's subscription
		 * state: the `customer.subscription.*` and subscription-mode
		 * `checkout.session.completed` webhooks, and the POST /subscription,
		 * PATCH /subscription, DELETE /subscription and POST /sync routes.
		 *
		 * Describes the customer's most relevant subscription (active > trialing
		 * > past_due > canceled). When none of those exist but another
		 * subscription does (`incomplete`, `incomplete_expired`, `unpaid`,
		 * `paused`), it is reported with its real status, `plan_id: null` and no
		 * entitlements, since it grants nothing. Not called when the customer has
		 * no subscription at all.
		 */
		onSubscriptionChange?: (ctx: {
			customer_id: string;
			subscription_id: string;
			/** The Stripe subscription status; only `active` and `trialing` grant */
			status: string;
			plan_id: string | null;
			entitlements: string[];
			/**
			 * The Stripe webhook event id, when triggered by a webhook (absent for
			 * changes applied directly through billing routes). Webhooks are
			 * delivered at-least-once — use this as an idempotency key for any
			 * non-idempotent side effect.
			 */
			event_id?: string;
			event: RequestEvent;
		}) => void | Promise<void>;

		/**
		 * Called when a one-time plan's checkout completes (`mode: 'payment'`).
		 * The package cannot know what a purchase grants (a credit, a timed pass,
		 * a permanent entitlement) — apply it here. `amount` is an integer in the
		 * smallest currency unit (cents).
		 *
		 * IMPORTANT: Stripe delivers webhooks at-least-once. Key the grant by
		 * `event_id` (or `checkout_session_id`) so a redelivered event cannot
		 * apply it twice — e.g. an insert with a unique constraint on the id.
		 */
		onOneTimePurchase?: (ctx: {
			customer_id: string;
			/** Resolved from the customer's metadata; null when billing is user-scoped or unknown */
			org_id: string | null;
			plan_id: string;
			/** Integer amount in the smallest currency unit (e.g. cents) */
			amount: number;
			currency: string;
			checkout_session_id: string;
			/** The Stripe webhook event id — use as an idempotency key for the grant */
			event_id: string;
			event: RequestEvent;
		}) => void | Promise<void>;

		/**
		 * Called after a payment succeeds. `amount` is an integer in the smallest
		 * currency unit (cents). Delivered at-least-once — key any non-idempotent
		 * side effect by `event_id` (or `invoice_id`).
		 */
		onPaymentSuccess?: (ctx: {
			customer_id: string;
			/** Integer amount in the smallest currency unit (e.g. cents) */
			amount: number;
			currency: string;
			invoice_id: string;
			/** The Stripe webhook event id — use as an idempotency key */
			event_id: string;
		}) => void | Promise<void>;

		/**
		 * Called after a payment fails. `amount` is an integer in the smallest
		 * currency unit (cents). Delivered at-least-once — key any non-idempotent
		 * side effect by `event_id` (or `invoice_id`).
		 */
		onPaymentFailed?: (ctx: {
			customer_id: string;
			/** Integer amount in the smallest currency unit (e.g. cents) */
			amount: number;
			currency: string;
			invoice_id: string;
			/** The Stripe webhook event id — use as an idempotency key */
			event_id: string;
		}) => void | Promise<void>;

		/** Called when a customer is created in Stripe */
		onCustomerCreated?: (ctx: {
			customer_id: string;
			org_id?: string;
			user_id?: string;
		}) => void | Promise<void>;
	};
}

/** Resolved billing config with all defaults filled in */
export interface ResolvedBillingConfig<
	E extends string = string,
> extends BillingConfig<E> {
	base_path: string;
	billing_scope: 'org' | 'user';
	portal: Required<NonNullable<BillingConfig['portal']>>;
}

/** Creates a billing config with sensible defaults */
export function defineBillingConfig<const E extends string>(
	config: BillingConfig<E>,
): ResolvedBillingConfig<E> {
	if (!/^[sr]k_/.test(config.secret_key ?? '')) {
		throw new Error(
			'Billing config: secret_key must be a valid Stripe secret key (sk_...) or restricted key (rk_...)',
		);
	}
	if (!config.publishable_key?.startsWith('pk_')) {
		throw new Error(
			'Billing config: publishable_key must be a valid Stripe publishable key (pk_...)',
		);
	}

	if (config.managed_payments && config.checkout_ui === 'elements') {
		throw new Error(
			"Billing config: managed_payments only sells through Stripe's own form, not checkout_ui: 'elements'",
		);
	}

	// Validate plan definitions
	if (config.plans) {
		const ids = new Set<string>();
		const keys = new Set<string>();
		for (const plan of config.plans) {
			if (ids.has(plan.id)) {
				throw new Error(`Billing config: duplicate plan id '${plan.id}'`);
			}
			if (keys.has(plan.lookup_key)) {
				throw new Error(`Billing config: duplicate lookup_key '${plan.lookup_key}'`);
			}
			ids.add(plan.id);
			keys.add(plan.lookup_key);
		}
	}

	// Validate entitlements limit
	if (config.entitlements && config.entitlements.length > 32) {
		throw new Error(
			`Billing config: entitlements array exceeds 32 entries (got ${config.entitlements.length}). ` +
				'Bitwise encoding uses a 32-bit integer.',
		);
	}

	return {
		...config,
		base_path: config.base_path ?? '/api/billing',
		billing_scope: config.billing_scope ?? 'org',
		portal: {
			enabled: config.portal?.enabled ?? true,
		},
	};
}

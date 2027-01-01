import type { RequestEvent } from '@sveltejs/kit';
import type Stripe from 'stripe';
import type {
	ResolvedBillingConfig,
	AuthServerRpc,
	WebsocketRpc,
	BillingAction,
} from './billing.config.js';
import { DelightError } from '@delightstack/utilities';
import {
	getStripe,
	stripeCall,
	formatPaymentMethod,
	formatInvoice,
	parseBody,
	getAppUrl,
	resolveReturnUrl,
} from './billing.stripe.js';
import { syncAndNotify, fetchSubscriptionState, activePlanIds } from './billing.sync.js';

/** The oldest Stripe API version that accepts `managed_payments`; the SDK is pinned to an older one */
const MANAGED_PAYMENTS_API_VERSION = '2025-03-31.basil';

/** The API version `ui_mode: 'elements'` sessions are made with; the page's Stripe.js must be the
 * same release (`https://js.stripe.com/endive/stripe.js`) */
const ELEMENTS_API_VERSION = '2026-12-16.endive';

export interface RouteContext {
	getAuthServer?: (event: RequestEvent) => AuthServerRpc | undefined;
	getWebsocket?: (event: RequestEvent) => WebsocketRpc | undefined;
}

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

/** Get org_id from locals when billing_scope is 'org' */
function getOrgId(
	event: RequestEvent,
	config: ResolvedBillingConfig,
): string | undefined {
	if (config.billing_scope !== 'org') return undefined;
	const locals = event.locals as Record<string, unknown>;
	const org_id = (locals.org_id as string) ?? undefined;
	return org_id;
}

/** Get user_id from locals when billing_scope is 'user' */
function getUserId(event: RequestEvent): string | undefined {
	const locals = event.locals as Record<string, unknown>;
	const user = locals.user as { id: string } | null;
	return user?.id ?? undefined;
}

/** Get the org_state cookie writer from locals (org scope only) */
function getSetOrgState(
	event: RequestEvent,
	config: ResolvedBillingConfig,
): ((updates: Record<string, unknown>) => void) | undefined {
	if (config.billing_scope !== 'org') return undefined;
	const locals = event.locals as Record<string, unknown>;
	return locals.setOrgState as ((updates: Record<string, unknown>) => void) | undefined;
}

/** The customer_id cached in the org_state cookie (org scope only) */
function cachedCustomerId(
	event: RequestEvent,
	config: ResolvedBillingConfig,
): string | null {
	if (config.billing_scope !== 'org') return null;
	const locals = event.locals as Record<string, unknown>;
	const org_state = locals.org_state as Record<string, unknown> | undefined;
	const customer_id = org_state?.customer_id;
	return typeof customer_id === 'string' && customer_id ? customer_id : null;
}

/**
 * Whether a cached Stripe customer may be used for the caller: its org_id/user_id
 * metadata (written by `ensureCustomer`) names the caller, or it carries neither
 * key. A customer created outside this package (imported, or made in the
 * dashboard) may have no ownership metadata, and nothing then says it belongs to
 * anyone else, so the cached id stands and no claim is written. A customer whose
 * metadata names another owner, or a missing or deleted customer, is not theirs.
 */
async function customerBelongsTo(
	config: ResolvedBillingConfig,
	customer_id: string,
	scope_key: 'org_id' | 'user_id',
	scope_value: string,
): Promise<boolean> {
	const stripe = getStripe(config);
	let customer: Stripe.Customer | Stripe.DeletedCustomer;
	try {
		customer = await stripeCall(() => stripe.customers.retrieve(customer_id));
	} catch (error) {
		if (DelightError.is(error) && error.status === 404) return false;
		throw error;
	}
	if (customer.deleted) return false;
	const metadata = customer.metadata ?? {};
	if (!metadata.org_id && !metadata.user_id) return true;
	return metadata[scope_key] === scope_value;
}

/** Per-request result of `resolveCustomerIdAsync`, so the cache is verified at most once */
const resolved_customer_ids = new WeakMap<RequestEvent, Promise<string | null>>();

/**
 * Resolve the caller's customer_id. A customer_id cached in org_state is used
 * only after Stripe confirms the customer's metadata names this org (org
 * scope) or user (user scope), or names no owner at all; otherwise the
 * customer is looked up by that metadata and the cache is overwritten with
 * the result.
 */
function resolveCustomerIdAsync(
	event: RequestEvent,
	config: ResolvedBillingConfig,
): Promise<string | null> {
	let pending = resolved_customer_ids.get(event);
	if (!pending) {
		pending = lookupCustomerId(event, config);
		resolved_customer_ids.set(event, pending);
	}
	return pending;
}

async function lookupCustomerId(
	event: RequestEvent,
	config: ResolvedBillingConfig,
): Promise<string | null> {
	const search_key = config.billing_scope === 'org' ? 'org_id' : 'user_id';
	const search_value =
		config.billing_scope === 'org' ? getOrgId(event, config) : getUserId(event);

	// Nothing to verify a cached customer against, and nothing to search by
	if (!search_value) return null;

	const cached = cachedCustomerId(event, config);
	if (cached && (await customerBelongsTo(config, cached, search_key, search_value))) {
		return cached;
	}

	// Guard against Stripe search query injection/breakage — ids from the auth
	// system should never contain quotes or backslashes
	if (/['"\\]/.test(search_value)) {
		throw DelightError.badRequest('Invalid billing identifier');
	}

	const stripe = getStripe(config);
	const customers = await stripeCall(() =>
		stripe.customers.search({
			query: `metadata['${search_key}']:'${search_value}'`,
			limit: 1,
		}),
	);

	const customer_id = customers.data[0]?.id ?? null;

	// Cache for future requests; replaces (or clears) a cached id that failed verification
	if (customer_id || cached) cacheCustomerId(event, config, customer_id);

	return customer_id;
}

/** Create a Stripe customer and cache the customer_id */
async function ensureCustomer(
	event: RequestEvent,
	config: ResolvedBillingConfig,
	ctx: RouteContext,
): Promise<string> {
	// An org-scoped customer without an org_id would be linked to nothing
	if (config.billing_scope === 'org' && !getOrgId(event, config)) {
		throw DelightError.badRequest('An organization is required for billing');
	}

	const existing = await resolveCustomerIdAsync(event, config);
	if (existing) return existing;

	const stripe = getStripe(config);
	const locals = event.locals as Record<string, unknown>;
	const user = locals.user as {
		id: string;
		name: string;
		email: string;
	} | null;
	const org = locals.org as {
		id: string;
		name: string;
		json?: string | null;
	} | null;
	const org_id = getOrgId(event, config);
	const user_id = getUserId(event);

	const metadata: Record<string, string> = {};
	if (org_id) metadata.org_id = org_id;
	if (user_id) metadata.user_id = user_id;

	// Idempotency key: concurrent first requests (double-submit, parallel
	// routes) and Stripe's eventually-consistent customer search (~1 min lag)
	// would otherwise each create a customer for the same org/user. With the
	// key, Stripe returns the SAME customer to every create within 24h.
	const idempotency_scope = config.billing_scope === 'org' ? org_id : user_id;
	const customer = await stripeCall(() =>
		stripe.customers.create(
			{
				email: user?.email,
				name: config.billing_scope === 'org' ? org?.name : user?.name,
				metadata,
			},
			idempotency_scope
				? {
						idempotencyKey: `delight-customer-${config.billing_scope}-${idempotency_scope}`,
					}
				: undefined,
		),
	);

	// Cache the customer_id
	cacheCustomerId(event, config, customer.id);
	resolved_customer_ids.set(event, Promise.resolve(customer.id));

	// Store customer_id in auth org metadata (read-modify-write — never
	// overwrite existing org JSON metadata from other features)
	if (org_id && ctx.getAuthServer) {
		const auth = ctx.getAuthServer(event);
		if (auth) {
			try {
				const existing_record = auth.getOrg ? await auth.getOrg(org_id) : org;
				let existing_json: Record<string, unknown> = {};
				if (existing_record?.json) {
					try {
						const parsed = JSON.parse(existing_record.json) as unknown;
						if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
							existing_json = parsed as Record<string, unknown>;
						}
					} catch {
						// Unparseable existing json — keep it from being silently
						// destroyed by skipping the write entirely
						throw new Error('Existing org json is not valid JSON');
					}
				}
				await auth.updateOrg(org_id, {
					json: JSON.stringify({ ...existing_json, customer_id: customer.id }),
				});
			} catch {
				// Non-critical — customer_id is also discoverable via Stripe search
			}
		}
	}

	if (config.hooks?.onCustomerCreated) {
		await config.hooks.onCustomerCreated({
			customer_id: customer.id,
			org_id,
			user_id,
		});
	}

	return customer.id;
}

/** Cache customer_id in org_state cookie (null removes it) */
function cacheCustomerId(
	event: RequestEvent,
	config: ResolvedBillingConfig,
	customer_id: string | null,
): void {
	if (config.billing_scope !== 'org') return;
	const locals = event.locals as Record<string, unknown>;
	const setOrgState = locals.setOrgState as
		| ((updates: Record<string, unknown>) => void)
		| undefined;
	if (setOrgState) {
		setOrgState({ customer_id });
	}
}

/** The action a billing route performs, or null when no route matches */
function routeAction(route_path: string, method: string): BillingAction | null {
	if (/^\/payment-method\/.+$/.test(route_path)) {
		if (method === 'DELETE') return 'remove_payment_method';
		if (method === 'PATCH') return 'set_default_payment_method';
		return null;
	}
	switch (`${method} ${route_path}`) {
		case 'GET /subscription':
			return 'read_subscription';
		case 'POST /subscription':
			return 'change_subscription';
		case 'PATCH /subscription':
			return 'update_subscription';
		case 'DELETE /subscription':
			return 'cancel_subscription';
		case 'GET /invoice':
			return 'list_invoices';
		case 'GET /payment-method':
			return 'list_payment_methods';
		case 'POST /payment-method':
			return 'add_payment_method';
		case 'POST /portal':
			return 'create_portal_session';
		case 'POST /checkout':
			return 'create_checkout_session';
		case 'GET /plan':
			return 'list_plans';
		case 'GET /config':
			return 'read_config';
		case 'POST /sync':
			return 'sync';
		default:
			return null;
	}
}

const READ_ONLY_ACTIONS = new Set<BillingAction>([
	'read_subscription',
	'list_invoices',
	'list_payment_methods',
	'list_plans',
	'read_config',
]);

/** Throws a 403 when the caller may not perform `action` (see `BillingConfig.authorize`) */
async function authorizeAction(
	event: RequestEvent,
	config: ResolvedBillingConfig,
	action: BillingAction,
): Promise<void> {
	let allowed: boolean;
	if (config.authorize) {
		allowed = await config.authorize(event, action);
	} else {
		// `is_org_admin` is undefined on auth versions that predate it; those
		// keep the old behaviour rather than locking every member out
		const locals = event.locals as Record<string, unknown>;
		allowed =
			config.billing_scope !== 'org' ||
			READ_ONLY_ACTIONS.has(action) ||
			locals.is_org_admin !== false;
	}
	if (!allowed) {
		throw DelightError.forbidden('You do not have permission to manage billing');
	}
}

export async function handleBillingRoute(
	event: RequestEvent,
	config: ResolvedBillingConfig,
	route_path: string,
	method: string,
	ctx: RouteContext,
): Promise<Response> {
	const action = routeAction(route_path, method);
	if (!action) throw DelightError.notFound('Route not found');
	await authorizeAction(event, config, action);

	const stripe = getStripe(config);

	// Handle parameterized routes (e.g., /payment-method/:id)
	const payment_method_match = route_path.match(/^\/payment-method\/(.+)$/);

	if (payment_method_match) {
		const pm_id = payment_method_match[1];

		if (method === 'DELETE' || method === 'PATCH') {
			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) throw DelightError.badRequest('No customer found');

			// Verify the payment method belongs to the caller's customer before
			// acting on it — otherwise any authed user could detach others' cards
			const pm = await stripeCall(() => stripe.paymentMethods.retrieve(pm_id));
			const pm_customer = typeof pm.customer === 'string' ? pm.customer : pm.customer?.id;
			if (pm_customer !== customer_id) {
				throw DelightError.notFound('Payment method not found');
			}

			if (method === 'DELETE') {
				await stripeCall(() => stripe.paymentMethods.detach(pm_id));
				return new Response(null, { status: 204 });
			}

			await stripeCall(() =>
				stripe.customers.update(customer_id, {
					invoice_settings: { default_payment_method: pm_id },
				}),
			);
			return jsonResponse({ ok: true });
		}

		throw DelightError.notFound('Route not found');
	}

	switch (`${method} ${route_path}`) {
		// ── Subscription ───────────────────────────────────────────────

		case 'GET /subscription': {
			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) return jsonResponse({ subscription: null });

			// Lightweight read — no entitlement writes or broadcasts here.
			// Use POST /sync for a full sync.
			const state = await fetchSubscriptionState(config, customer_id);

			// Still cache active plan ids so requirePlan() guards stay fresh
			getSetOrgState(event, config)?.({ billing_plan_ids: activePlanIds(state) });

			return jsonResponse({ subscription: state });
		}

		case 'POST /subscription': {
			const body = await parseBody(event.request);
			const plan_id = body.plan_id as string;
			const payment_method_id = body.payment_method_id as string | undefined;
			const raw_coupon = body.coupon;

			if (!plan_id) throw DelightError.badRequest('plan_id is required');

			const plan = config.plans?.find((p) => p.id === plan_id);
			if (!plan) throw DelightError.badRequest(`Unknown plan: ${plan_id}`);
			if (plan.archived) throw DelightError.badRequest(`Plan is archived: ${plan_id}`);

			// Clients may only apply coupons the app lists in allowed_coupons
			let coupon: string | undefined;
			if (raw_coupon !== undefined && raw_coupon !== null && raw_coupon !== '') {
				if (
					typeof raw_coupon !== 'string' ||
					!config.allowed_coupons?.includes(raw_coupon)
				) {
					throw DelightError.badRequest('Coupon is not valid');
				}
				coupon = raw_coupon;
			}

			const customer_id = await ensureCustomer(event, config, ctx);

			// Look up the price by lookup_key
			const prices = await stripeCall(() =>
				stripe.prices.list({
					lookup_keys: [plan.lookup_key],
					limit: 1,
				}),
			);
			const price = prices.data[0];
			if (!price) throw DelightError.badRequest(`Price not found for plan: ${plan_id}`);

			// A trialing or past_due subscription is switched too, not duplicated.
			// Canceled ones are listed as well: the newest goes into the idempotency key.
			const subs = await stripeCall(() =>
				stripe.subscriptions.list({
					customer: customer_id,
					status: 'all',
					limit: 100,
				}),
			);
			const existing = (['active', 'trialing', 'past_due'] as const)
				.map((status) => subs.data.find((s) => s.status === status))
				.find((s) => s !== undefined);

			let changed: Stripe.Subscription;
			if (existing) {
				// Update existing subscription
				changed = await stripeCall(() =>
					stripe.subscriptions.update(existing.id, {
						items: [
							...existing.items.data.map((item) => ({
								id: item.id,
								deleted: true as const,
							})),
							{ price: price.id },
						],
						...(payment_method_id ? { default_payment_method: payment_method_id } : {}),
						proration_behavior: 'create_prorations',
						...(coupon ? { coupon } : {}),
					}),
				);
			} else {
				// The list above covers every status, so an empty one means the
				// customer never had a subscription: a trial is granted once.
				const trial_days = subs.data.length === 0 ? plan.trial_days : undefined;

				// Create new subscription. The idempotency key makes a double submit
				// return the same subscription instead of creating a second one. It
				// covers every client-chosen parameter, since Stripe rejects a reused
				// key whose parameters differ, and a one-minute bucket, since Stripe
				// replays a key's original response for 24 hours. The customer's newest
				// subscription (newest first in the list) is part of it too, so
				// subscribing again right after a cancel is a new request and not a
				// replay of the create that was just cancelled.
				const minute = Math.floor(Date.now() / 60_000);
				const idempotency_key = [
					'delight-subscription',
					customer_id,
					price.id,
					payment_method_id ?? '',
					coupon ?? '',
					subs.data[0]?.id ?? '',
					minute,
				].join('-');
				changed = await stripeCall(() =>
					stripe.subscriptions.create(
						{
							customer: customer_id,
							items: [{ price: price.id }],
							...(payment_method_id ? { default_payment_method: payment_method_id } : {}),
							...(trial_days ? { trial_period_days: trial_days } : {}),
							...(coupon ? { coupon } : {}),
						},
						{ idempotencyKey: idempotency_key },
					),
				);
			}

			// Sync, tell the app, and return updated state
			const state = await syncAndNotify(
				{
					config,
					customer_id,
					org_id: getOrgId(event, config),
					user_id: getUserId(event),
					auth: ctx.getAuthServer?.(event),
					ws: ctx.getWebsocket?.(event),
					setOrgState: getSetOrgState(event, config),
				},
				{ event, known: { id: changed.id, status: changed.status } },
			);

			return jsonResponse({ subscription: state });
		}

		case 'PATCH /subscription': {
			const body = await parseBody(event.request);
			if (typeof body.cancel_at_period_end !== 'boolean') {
				throw DelightError.badRequest('cancel_at_period_end must be true or false');
			}
			const cancel_at_period_end = body.cancel_at_period_end;

			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) throw DelightError.notFound('No subscription to change');

			const subs = await stripeCall(() =>
				stripe.subscriptions.list({
					customer: customer_id,
					status: 'all',
					limit: 100,
				}),
			);
			const live = (['active', 'trialing', 'past_due'] as const)
				.map((status) => subs.data.find((s) => s.status === status))
				.find((s) => s !== undefined);
			if (!live) throw DelightError.notFound('No subscription to change');

			const changed =
				live.cancel_at_period_end === cancel_at_period_end
					? live
					: await stripeCall(() =>
							stripe.subscriptions.update(live.id, { cancel_at_period_end }),
						);

			const state = await syncAndNotify(
				{
					config,
					customer_id,
					org_id: getOrgId(event, config),
					user_id: getUserId(event),
					auth: ctx.getAuthServer?.(event),
					ws: ctx.getWebsocket?.(event),
					setOrgState: getSetOrgState(event, config),
				},
				{ event, known: { id: changed.id, status: changed.status } },
			);
			return jsonResponse({ subscription: state });
		}

		case 'DELETE /subscription': {
			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) throw DelightError.badRequest('No customer found');

			// Optional body: { cancel_at_period_end?: boolean }
			const body = await parseBody(event.request).catch(
				() => ({}) as Record<string, unknown>,
			);
			const cancel_at_period_end = body.cancel_at_period_end === true;

			// Default list excludes canceled — include trialing/past_due, not just active
			const subs = await stripeCall(() =>
				stripe.subscriptions.list({
					customer: customer_id,
					limit: 100,
				}),
			);
			const cancellable = subs.data.find((s) =>
				['active', 'trialing', 'past_due', 'unpaid', 'incomplete'].includes(s.status),
			);

			if (cancellable) {
				if (cancel_at_period_end) {
					await stripeCall(() =>
						stripe.subscriptions.update(cancellable.id, {
							cancel_at_period_end: true,
						}),
					);
				} else {
					await stripeCall(() =>
						stripe.subscriptions.cancel(cancellable.id, {
							invoice_now: true,
							prorate: true,
						}),
					);
				}
			}

			// Sync to clear entitlements, and tell the app. When nothing remains,
			// the canceled subscription is reported explicitly.
			await syncAndNotify(
				{
					config,
					customer_id,
					org_id: getOrgId(event, config),
					user_id: getUserId(event),
					auth: ctx.getAuthServer?.(event),
					ws: ctx.getWebsocket?.(event),
					setOrgState: getSetOrgState(event, config),
				},
				{
					event,
					known: cancellable
						? {
								id: cancellable.id,
								status: cancel_at_period_end ? cancellable.status : 'canceled',
							}
						: undefined,
				},
			);

			return new Response(null, { status: 204 });
		}

		// ── Invoices ───────────────────────────────────────────────────

		case 'GET /invoice': {
			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) return jsonResponse({ invoices: [] });

			const limit = parseInt(event.url.searchParams.get('limit') ?? '10', 10);
			const invoices = await stripeCall(() =>
				stripe.invoices.list({
					customer: customer_id,
					limit: Math.min(limit, 100),
				}),
			);
			return jsonResponse({
				invoices: invoices.data.map(formatInvoice),
			});
		}

		// ── Payment Methods ────────────────────────────────────────────

		case 'GET /payment-method': {
			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) return jsonResponse({ payment_methods: [] });

			const methods = await stripeCall(() =>
				stripe.paymentMethods.list({ customer: customer_id }),
			);
			const customer = (await stripeCall(() =>
				stripe.customers.retrieve(customer_id),
			)) as Stripe.Customer;
			const default_pm = customer.invoice_settings?.default_payment_method;

			return jsonResponse({
				payment_methods: methods.data.map((m) => formatPaymentMethod(m, default_pm)),
			});
		}

		case 'POST /payment-method': {
			const customer_id = await ensureCustomer(event, config, ctx);

			const session = await stripeCall(() =>
				stripe.checkout.sessions.create({
					mode: 'setup',
					customer: customer_id,
					currency: 'usd',
					ui_mode: 'embedded',
					return_url: `${getAppUrl(
						event,
						config,
					)}/billing/complete?session_id={CHECKOUT_SESSION_ID}`,
				}),
			);

			return jsonResponse({ client_secret: session.client_secret }, 201);
		}

		// ── Billing Portal ─────────────────────────────────────────────

		case 'POST /portal': {
			if (!config.portal.enabled) {
				throw DelightError.badRequest('Billing Portal is not enabled');
			}

			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) throw DelightError.badRequest('No customer found');

			const body = await parseBody(event.request).catch(
				() => ({}) as Record<string, unknown>,
			);
			// Validate the user-provided return_url (open-redirect protection)
			const return_url =
				resolveReturnUrl(event, config, body.return_url) ?? getAppUrl(event, config);

			const session = await stripeCall(() =>
				stripe.billingPortal.sessions.create({
					customer: customer_id,
					return_url,
				}),
			);

			return jsonResponse({ url: session.url });
		}

		// ── Checkout ───────────────────────────────────────────────────

		case 'POST /checkout': {
			const body = await parseBody(event.request);
			const plan_id = body.plan_id as string;

			if (!plan_id) throw DelightError.badRequest('plan_id is required');

			const plan = config.plans?.find((p) => p.id === plan_id);
			if (!plan) throw DelightError.badRequest(`Unknown plan: ${plan_id}`);
			if (plan.archived) throw DelightError.badRequest(`Plan is archived: ${plan_id}`);

			// Validate the user-provided return_url (open-redirect protection)
			// before making any Stripe calls
			const return_url =
				resolveReturnUrl(event, config, body.return_url) ??
				`${getAppUrl(event, config)}/billing/complete?session_id={CHECKOUT_SESSION_ID}`;

			const customer_id = await ensureCustomer(event, config, ctx);

			const prices = await stripeCall(() =>
				stripe.prices.list({
					lookup_keys: [plan.lookup_key],
					limit: 1,
				}),
			);
			const price = prices.data[0];
			if (!price) throw DelightError.badRequest(`Price not found for plan: ${plan_id}`);

			// Plans without an interval are one-time purchases (`mode: 'payment'`).
			// plan_id metadata lets the webhook resolve the plan for onOneTimePurchase.
			const one_time = !plan.interval;

			// Checkout always starts a new subscription, so a customer who already
			// has a live one must switch plans through POST /subscription instead of
			// being billed for both. An empty list (every status) also means the
			// customer never had a subscription: a trial is granted once.
			let trial_days: number | undefined;
			if (!one_time) {
				const subs = await stripeCall(() =>
					stripe.subscriptions.list({
						customer: customer_id,
						status: 'all',
						limit: 100,
					}),
				);
				const existing = subs.data.find((s) =>
					['active', 'trialing', 'past_due'].includes(s.status),
				);
				if (existing) {
					throw new DelightError({
						message: 'This customer already has a subscription; change its plan instead',
						status: 409,
					});
				}
				if (subs.data.length === 0) trial_days = plan.trial_days;
			}

			const extra =
				typeof config.checkout_options === 'function'
					? config.checkout_options(plan)
					: (config.checkout_options ?? {});
			const params: Stripe.Checkout.SessionCreateParams = {
				...extra,
				mode: one_time ? 'payment' : 'subscription',
				customer: customer_id,
				line_items: [{ price: price.id, quantity: 1 }],
				ui_mode: 'embedded',
				return_url,
				metadata: { plan_id: plan.id },
				// Under Managed Payments Stripe sends its own invoice and refuses this one
				...(one_time && !config.managed_payments
					? { invoice_creation: { enabled: true } }
					: {}),
				...(trial_days
					? {
							subscription_data: {
								trial_period_days: trial_days,
							},
						}
					: {}),
			};
			const checkout_ui = config.checkout_ui ?? 'embedded';
			const session = await stripeCall(() => {
				// the SDK's types predate both of these
				if (config.managed_payments) {
					return stripe.checkout.sessions.create(
						{ ...params, managed_payments: { enabled: true } } as typeof params,
						{ apiVersion: MANAGED_PAYMENTS_API_VERSION },
					);
				}
				if (checkout_ui === 'elements') {
					return stripe.checkout.sessions.create(
						{
							...params,
							ui_mode: 'elements',
							// an account can have it on by default, and it refuses this form
							managed_payments: { enabled: false },
						} as unknown as typeof params,
						{ apiVersion: ELEMENTS_API_VERSION },
					);
				}
				return stripe.checkout.sessions.create(params);
			});

			return jsonResponse({ client_secret: session.client_secret, checkout_ui });
		}

		// ── Plans (public info) ────────────────────────────────────────

		case 'GET /plan': {
			const plans = (config.plans ?? [])
				.filter((p) => !p.archived)
				.map((p) => ({
					id: p.id,
					name: p.name,
					description: p.description,
					amount: p.amount,
					currency: p.currency ?? 'usd',
					interval: p.interval,
					interval_count: p.interval_count ?? 1,
					entitlements: p.entitlements ?? [],
					trial_days: p.trial_days,
				}));
			return jsonResponse({ plans });
		}

		// ── Config (client-safe) ───────────────────────────────────────

		case 'GET /config': {
			return jsonResponse({
				publishable_key: config.publishable_key,
				portal_enabled: config.portal.enabled,
			});
		}

		// ── Force sync ─────────────────────────────────────────────────

		case 'POST /sync': {
			const customer_id = await resolveCustomerIdAsync(event, config);
			if (!customer_id) return jsonResponse({ subscription: null });

			const state = await syncAndNotify(
				{
					config,
					customer_id,
					org_id: getOrgId(event, config),
					user_id: getUserId(event),
					auth: ctx.getAuthServer?.(event),
					ws: ctx.getWebsocket?.(event),
					setOrgState: getSetOrgState(event, config),
				},
				{ event },
			);
			return jsonResponse({ subscription: state });
		}

		default:
			throw DelightError.notFound('Route not found');
	}
}

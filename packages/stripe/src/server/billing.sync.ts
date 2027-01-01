import type { RequestEvent } from '@sveltejs/kit';
import type Stripe from 'stripe';
import type {
	ResolvedBillingConfig,
	AuthServerRpc,
	WebsocketRpc,
} from './billing.config.js';
import type { SubscriptionState } from '../types/index.js';
import { getStripe, stripeCall } from './billing.stripe.js';

export interface SyncContext {
	config: ResolvedBillingConfig;
	customer_id: string;
	org_id?: string;
	user_id?: string;
	auth?: AuthServerRpc;
	ws?: WebsocketRpc;
	/**
	 * Writes updates into the org_state cookie (from `event.locals.setOrgState`).
	 * Used to cache `billing_plan_ids` so `requirePlan()` guards work without
	 * hitting Stripe. Unavailable in webhook contexts (no user cookie).
	 */
	setOrgState?: (updates: Record<string, unknown>) => void;
}

/**
 * The org `json` key a sync keeps the customer's subscription state under (a
 * `SubscriptionState`, or null once it has none), so an app can show it from the
 * auth DB without asking Stripe. Written through `AuthServerRpc.updateOrg`, only
 * when `getOrg` is there to merge with.
 */
export const SUBSCRIPTION_JSON_KEY = 'billing_subscription';

/** Max pages fetched when listing a customer's subscriptions (100 per page) */
const MAX_SUBSCRIPTION_PAGES = 10;

/** Status priority used to pick the most relevant subscription */
const STATUS_PRIORITY: Stripe.Subscription.Status[] = [
	'active',
	'trialing',
	'past_due',
	'canceled',
];

/** Lists ALL subscriptions for a customer (paginated, not capped at one page) */
async function listAllSubscriptions(
	config: ResolvedBillingConfig,
	customer_id: string,
): Promise<Stripe.Subscription[]> {
	const stripe = getStripe(config);
	const all: Stripe.Subscription[] = [];
	let starting_after: string | undefined;

	for (let page = 0; page < MAX_SUBSCRIPTION_PAGES; page++) {
		const result = await stripeCall(() =>
			stripe.subscriptions.list({
				customer: customer_id,
				status: 'all',
				limit: 100,
				...(starting_after ? { starting_after } : {}),
				// Stripe expands at most 4 levels, and `data.` is one of them: the
				// plan id is read off the price, never the product
				expand: ['data.items.data.price'],
			}),
		);
		all.push(...result.data);
		if (!result.has_more || result.data.length === 0) break;
		starting_after = result.data[result.data.length - 1].id;
	}

	return all;
}

/** Computes the SubscriptionState for the most relevant subscription (or null) */
function computeState(
	config: ResolvedBillingConfig,
	subscriptions: Stripe.Subscription[],
): SubscriptionState | null {
	// Find the most relevant subscription (active > trialing > past_due > canceled)
	const sorted = subscriptions
		.filter((s) => STATUS_PRIORITY.includes(s.status))
		.sort(
			(a, b) => STATUS_PRIORITY.indexOf(a.status) - STATUS_PRIORITY.indexOf(b.status),
		);
	const subscription = sorted[0] ?? null;
	if (!subscription) return null;

	// Extract plan IDs and entitlements from the subscription's prices
	const plan_ids: string[] = [];
	const granted_entitlements: string[] = [];
	let plan_price: Stripe.Price | undefined;

	for (const item of subscription.items.data) {
		const plan_id = planIdOf(config, item.price);
		if (plan_id) {
			plan_ids.push(plan_id);
			plan_price ??= item.price;
			// Find the matching plan definition
			const plan_def = config.plans?.find((p) => p.id === plan_id);
			if (plan_def?.entitlements) {
				granted_entitlements.push(...plan_def.entitlements);
			}
		}
	}
	const price = plan_price ?? subscription.items.data[0]?.price;

	return {
		subscription_id: subscription.id,
		status: subscription.status,
		plan_ids,
		entitlements: [...new Set(granted_entitlements)],
		current_period_start: subscription.current_period_start * 1000,
		current_period_end: subscription.current_period_end * 1000,
		cancel_at_period_end: subscription.cancel_at_period_end === true,
		amount: price?.unit_amount ?? 0,
		currency: price?.currency ?? 'usd',
		...(price?.recurring?.interval ? { interval: price.recurring.interval } : {}),
		cancel_at: subscription.cancel_at ? subscription.cancel_at * 1000 : undefined,
		canceled_at: subscription.canceled_at ? subscription.canceled_at * 1000 : undefined,
		trial_start: subscription.trial_start ? subscription.trial_start * 1000 : undefined,
		trial_end: subscription.trial_end ? subscription.trial_end * 1000 : undefined,
	};
}

/**
 * The plan a subscription item's price belongs to: the `plan_id` the product sync
 * writes on every price it creates, else the plan with the price's lookup key
 * (a price made outside the sync), else an expanded product's `plan_id`.
 */
function planIdOf(
	config: ResolvedBillingConfig,
	price: Stripe.Price,
): string | undefined {
	if (price.metadata?.plan_id) return price.metadata.plan_id;
	const by_lookup_key = price.lookup_key
		? config.plans?.find((p) => p.lookup_key === price.lookup_key)?.id
		: undefined;
	if (by_lookup_key) return by_lookup_key;
	const product = price.product;
	if (product && typeof product === 'object' && !product.deleted) {
		return product.metadata?.plan_id || undefined;
	}
	return undefined;
}

/** Whether a subscription state grants its plans/entitlements */
function isStateActive(state: SubscriptionState | null): state is SubscriptionState {
	return state?.status === 'active' || state?.status === 'trialing';
}

/**
 * Lightweight read of the current subscription state from Stripe.
 * Does NOT update auth entitlements or broadcast — use for GET endpoints.
 */
export async function fetchSubscriptionState(
	config: ResolvedBillingConfig,
	customer_id: string,
): Promise<SubscriptionState | null> {
	const subscriptions = await listAllSubscriptions(config, customer_id);
	return computeState(config, subscriptions);
}

/** The plan ids that should be cached in org_state for `requirePlan()` */
export function activePlanIds(state: SubscriptionState | null): string[] {
	return isStateActive(state) ? state.plan_ids : [];
}

/**
 * Fetches the latest subscription state from Stripe and syncs entitlements
 * to the auth package. Returns the current subscription state.
 */
export async function syncSubscription(
	ctx: SyncContext,
): Promise<SubscriptionState | null> {
	return (await runSync(ctx)).state;
}

/** A subscription the caller already knows about, for when Stripe's list lags */
export interface KnownSubscription {
	id: string;
	status: string;
}

/** The state a sync computed, and the subscriptions it computed it from */
interface SyncResult {
	state: SubscriptionState | null;
	subscriptions: Stripe.Subscription[];
}

async function runSync(ctx: SyncContext): Promise<SyncResult> {
	const subscriptions = await listAllSubscriptions(ctx.config, ctx.customer_id);
	const state = computeState(ctx.config, subscriptions);

	// Update auth entitlements (cleared unless active/trialing) and the stored state
	await updateOrg(ctx, isStateActive(state) ? state.entitlements : [], state);

	// Cache active plan ids in org_state so requirePlan() guards work
	ctx.setOrgState?.({ billing_plan_ids: activePlanIds(state) });

	broadcastChange(ctx, state);
	return { state, subscriptions };
}

/**
 * Re-syncs the customer (see `syncSubscription`) and then calls the
 * `onSubscriptionChange` hook. Every package path that re-syncs a customer
 * goes through here so the hook never misses one.
 *
 * `known` is the subscription the caller just saw (the webhook's object, the
 * one a route created or canceled). It is reported only when Stripe's list
 * comes back empty, as it can for a moment after a change.
 * @internal
 */
export async function syncAndNotify(
	ctx: SyncContext,
	notify: { event: RequestEvent; event_id?: string; known?: KnownSubscription },
): Promise<SubscriptionState | null> {
	const { state, subscriptions } = await runSync(ctx);
	const hook = ctx.config.hooks?.onSubscriptionChange;
	if (!hook) return state;

	const change = describeChange(state, subscriptions, notify.known);
	if (!change) return state;

	await hook({
		customer_id: ctx.customer_id,
		...change,
		...(notify.event_id ? { event_id: notify.event_id } : {}),
		event: notify.event,
	});
	return state;
}

/** The subscription the hook reports, or null when the customer has none */
function describeChange(
	state: SubscriptionState | null,
	subscriptions: Stripe.Subscription[],
	known: KnownSubscription | undefined,
): {
	subscription_id: string;
	status: string;
	plan_id: string | null;
	entitlements: string[];
} | null {
	if (state) {
		return {
			subscription_id: state.subscription_id,
			status: state.status,
			plan_id: state.plan_ids[0] ?? null,
			entitlements: state.entitlements,
		};
	}

	// Nothing in the priority list: report the newest other subscription
	// (incomplete, unpaid, paused, ...) with its real status. It grants nothing.
	const newest = [...subscriptions].sort(
		(a, b) => (b.created ?? 0) - (a.created ?? 0),
	)[0];
	const reported = newest ? { id: newest.id, status: newest.status } : known;
	if (!reported) return null;
	return {
		subscription_id: reported.id,
		status: reported.status,
		plan_id: null,
		entitlements: [],
	};
}

/**
 * The plan bits this package owns: one per entitlement that some configured
 * plan grants, at its index in `config.entitlements`. Every other bit of the
 * org's `plan` belongs to the app.
 */
export function ownedEntitlementBits(config: ResolvedBillingConfig): number {
	const entitlements_array = config.entitlements ?? [];
	let owned = 0;
	for (const plan of config.plans ?? []) {
		for (const name of plan.entitlements ?? []) {
			const bit = entitlements_array.indexOf(name);
			if (bit !== -1) owned |= 1 << bit;
		}
	}
	return owned;
}

/**
 * Sets the org's owned plan bits to the granted entitlements, leaving every
 * other bit as it was, and stores the subscription state in the org's `json`
 * under SUBSCRIPTION_JSON_KEY (with the customer id, when it has none). One
 * read, and one write only when something would change.
 */
async function updateOrg(
	ctx: SyncContext,
	entitlement_names: string[],
	state: SubscriptionState | null,
): Promise<void> {
	if (!ctx.auth || !ctx.org_id) return;

	const owned = ctx.config.entitlements?.length ? ownedEntitlementBits(ctx.config) : 0;
	const entitlements_array = ctx.config.entitlements ?? [];
	let granted = 0;
	for (const name of entitlement_names) {
		const bit = entitlements_array.indexOf(name);
		if (bit !== -1) granted |= 1 << bit;
	}
	granted &= owned;

	// Without a read there is no current value to preserve (see AuthServerRpc.getOrg),
	// and no json to merge the state into
	if (!ctx.auth.getOrg) {
		if (owned) await ctx.auth.updateOrg(ctx.org_id, { plan: granted });
		return;
	}

	const org = await ctx.auth.getOrg(ctx.org_id);
	const update: { plan?: number; json?: string } = {};
	if (owned) {
		const current = (org?.plan ?? 0) | 0;
		const next = (current & ~owned) | granted;
		if (next !== current) update.plan = next;
	}
	const json = jsonWithState(org?.json, state, ctx.customer_id);
	if (json !== undefined) update.json = json;
	if (update.plan === undefined && update.json === undefined) return;

	await ctx.auth.updateOrg(ctx.org_id, update);
}

/**
 * The org json with the subscription state stored in it, or undefined when
 * nothing would change. Unparseable json is left alone rather than replaced.
 */
function jsonWithState(
	existing_json: string | null | undefined,
	state: SubscriptionState | null,
	customer_id: string,
): string | undefined {
	let existing: Record<string, unknown> = {};
	if (existing_json) {
		try {
			const parsed = JSON.parse(existing_json) as unknown;
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
				return undefined;
			existing = parsed as Record<string, unknown>;
		} catch {
			return undefined;
		}
	}
	const same_state =
		JSON.stringify(existing[SUBSCRIPTION_JSON_KEY] ?? null) === JSON.stringify(state);
	if (same_state && existing.customer_id) return undefined;
	return JSON.stringify({
		...existing,
		customer_id: existing.customer_id ?? customer_id,
		[SUBSCRIPTION_JSON_KEY]: state,
	});
}

/** Broadcast subscription change via WebSocket */
function broadcastChange(ctx: SyncContext, state: SubscriptionState | null): void {
	if (!ctx.ws) return;

	ctx.ws.broadcast({
		event: 'billing:subscription:changed',
		subscription_id: state?.subscription_id ?? null,
		status: state?.status ?? 'canceled',
		plan_ids: state?.plan_ids ?? [],
		entitlements: state?.entitlements ?? [],
	});
}

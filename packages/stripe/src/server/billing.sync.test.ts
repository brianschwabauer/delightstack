import { describe, it, expect, vi, beforeEach } from 'vitest';
import type Stripe from 'stripe';
import { defineBillingConfig } from './billing.config.js';
import {
	syncSubscription,
	fetchSubscriptionState,
	activePlanIds,
	ownedEntitlementBits,
	SUBSCRIPTION_JSON_KEY,
} from './billing.sync.js';

const { stripe_mock } = vi.hoisted(() => ({
	stripe_mock: {
		subscriptions: { list: vi.fn() },
	},
}));

vi.mock('./billing.stripe', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./billing.stripe.js')>();
	return {
		...actual,
		getStripe: () => stripe_mock as unknown as Stripe,
	};
});

const config = defineBillingConfig({
	secret_key: 'sk_test_sync',
	publishable_key: 'pk_test_sync',
	entitlements: ['premium', 'video-uploads'] as const,
	plans: [
		{
			id: 'pro',
			name: 'Pro',
			lookup_key: 'pro_monthly',
			amount: 999,
			interval: 'month',
			entitlements: ['premium', 'video-uploads'],
		},
	],
});

interface FakePrice {
	id: string;
	metadata: { plan_id?: string };
	lookup_key: string | null;
	unit_amount: number | null;
	currency: string;
	recurring: { interval: 'month' | 'year' } | null;
	product: string | { deleted?: boolean; metadata: { plan_id?: string } };
}

interface FakeSubscription {
	id: string;
	status: string;
	items: { data: Array<{ price: FakePrice }> };
	current_period_start: number;
	current_period_end: number;
	cancel_at_period_end: boolean;
	cancel_at: number | null;
	canceled_at: number | null;
	trial_start: number | null;
	trial_end: number | null;
}

/** A price as the product sync creates it: `plan_id` in its metadata, product unexpanded */
function priceFor(plan_id: string, overrides: Partial<FakePrice> = {}): FakePrice {
	return {
		id: `price_${plan_id}`,
		metadata: { plan_id },
		lookup_key: `${plan_id}_monthly`,
		unit_amount: 999,
		currency: 'usd',
		recurring: { interval: 'month' },
		product: `prod_${plan_id}`,
		...overrides,
	};
}

function makeSub(overrides: Partial<FakeSubscription> = {}): FakeSubscription {
	return {
		id: 'sub_1',
		status: 'active',
		items: { data: [{ price: priceFor('pro') }] },
		current_period_start: 1000,
		current_period_end: 2000,
		cancel_at_period_end: false,
		cancel_at: null,
		canceled_at: null,
		trial_start: null,
		trial_end: null,
		...overrides,
	};
}

function listPage(data: FakeSubscription[], has_more = false) {
	return { data, has_more };
}

beforeEach(() => {
	stripe_mock.subscriptions.list.mockReset();
});

describe('syncSubscription state transitions', () => {
	it('active subscription → entitlements encoded + plan ids cached + broadcast', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const updateOrg = vi.fn();
		const broadcast = vi.fn();
		const setOrgState = vi.fn();

		const state = await syncSubscription({
			config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth: { updateOrg },
			ws: { broadcast },
			setOrgState,
		});

		expect(state?.status).toBe('active');
		expect(state?.plan_ids).toEqual(['pro']);
		expect(state?.entitlements).toEqual(['premium', 'video-uploads']);
		// bits 0 and 1 set
		expect(updateOrg).toHaveBeenCalledWith('org_1', { plan: 0b11 });
		expect(setOrgState).toHaveBeenCalledWith({ billing_plan_ids: ['pro'] });
		expect(broadcast).toHaveBeenCalledWith(
			expect.objectContaining({
				event: 'billing:subscription:changed',
				status: 'active',
				plan_ids: ['pro'],
			}),
		);
	});

	it('trialing subscription grants entitlements', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ status: 'trialing', trial_start: 1000, trial_end: 2000 })]),
		);
		const updateOrg = vi.fn();
		const setOrgState = vi.fn();

		const state = await syncSubscription({
			config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth: { updateOrg },
			setOrgState,
		});

		expect(state?.status).toBe('trialing');
		expect(updateOrg).toHaveBeenCalledWith('org_1', { plan: 0b11 });
		expect(setOrgState).toHaveBeenCalledWith({ billing_plan_ids: ['pro'] });
	});

	it('canceled subscription → entitlements + cached plan ids cleared', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ status: 'canceled', canceled_at: 1500 })]),
		);
		const updateOrg = vi.fn();
		const setOrgState = vi.fn();

		const state = await syncSubscription({
			config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth: { updateOrg },
			setOrgState,
		});

		expect(state?.status).toBe('canceled');
		expect(updateOrg).toHaveBeenCalledWith('org_1', { plan: 0 });
		expect(setOrgState).toHaveBeenCalledWith({ billing_plan_ids: [] });
	});

	it('no subscriptions → null state, cleared entitlements, broadcast canceled', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([]));
		const updateOrg = vi.fn();
		const broadcast = vi.fn();
		const setOrgState = vi.fn();

		const state = await syncSubscription({
			config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth: { updateOrg },
			ws: { broadcast },
			setOrgState,
		});

		expect(state).toBeNull();
		expect(updateOrg).toHaveBeenCalledWith('org_1', { plan: 0 });
		expect(setOrgState).toHaveBeenCalledWith({ billing_plan_ids: [] });
		expect(broadcast).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'canceled', subscription_id: null }),
		);
	});

	it('prefers active over canceled subscriptions', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([
				makeSub({ id: 'sub_old', status: 'canceled' }),
				makeSub({ id: 'sub_new', status: 'active' }),
			]),
		);

		const state = await syncSubscription({ config, customer_id: 'cus_1' });
		expect(state?.subscription_id).toBe('sub_new');
		expect(state?.status).toBe('active');
	});
});

describe('subscription list pagination', () => {
	it('paginates past the first page (customers with many subscriptions)', async () => {
		const old_subs = Array.from({ length: 6 }, (_, i) =>
			makeSub({ id: `sub_old_${i}`, status: 'canceled' }),
		);
		const active = makeSub({ id: 'sub_active', status: 'active' });

		stripe_mock.subscriptions.list
			.mockResolvedValueOnce(listPage(old_subs, true))
			.mockResolvedValueOnce(listPage([active], false));

		const state = await fetchSubscriptionState(config, 'cus_many');

		expect(stripe_mock.subscriptions.list).toHaveBeenCalledTimes(2);
		// First page requests up to 100 per page (not 5)
		expect(stripe_mock.subscriptions.list.mock.calls[0][0]).toMatchObject({
			limit: 100,
		});
		// Second page continues after the last item of the first
		expect(stripe_mock.subscriptions.list.mock.calls[1][0]).toMatchObject({
			starting_after: 'sub_old_5',
		});
		expect(state?.subscription_id).toBe('sub_active');
	});
});

describe('fetchSubscriptionState (lightweight read)', () => {
	it('returns state without requiring auth/ws context', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const state = await fetchSubscriptionState(config, 'cus_1');
		expect(state?.status).toBe('active');
		expect(state?.plan_ids).toEqual(['pro']);
	});
});

describe('activePlanIds', () => {
	it('returns plan ids only for active/trialing states', () => {
		expect(activePlanIds(null)).toEqual([]);
		const base = {
			subscription_id: 'sub_1',
			plan_ids: ['pro'],
			entitlements: [],
			current_period_start: 0,
			current_period_end: 0,
			cancel_at_period_end: false,
			amount: 999,
			currency: 'usd',
		};
		expect(activePlanIds({ ...base, status: 'active' })).toEqual(['pro']);
		expect(activePlanIds({ ...base, status: 'trialing' })).toEqual(['pro']);
		expect(activePlanIds({ ...base, status: 'canceled' })).toEqual([]);
		expect(activePlanIds({ ...base, status: 'past_due' })).toEqual([]);
	});
});

describe('plan bits the package does not own', () => {
	// bit 0 premium, bit 1 video-uploads (granted by plans); bit 2 onboarded
	// (app-owned: in the auth entitlements array, no plan grants it)
	const masked_config = defineBillingConfig({
		secret_key: 'sk_test_mask',
		publishable_key: 'pk_test_mask',
		entitlements: ['premium', 'video-uploads', 'onboarded'] as const,
		plans: [
			{
				id: 'pro',
				name: 'Pro',
				lookup_key: 'pro_monthly',
				amount: 999,
				interval: 'month',
				entitlements: ['premium', 'video-uploads'],
			},
			{
				id: 'basic',
				name: 'Basic',
				lookup_key: 'basic_monthly',
				amount: 499,
				interval: 'month',
				entitlements: ['premium'],
			},
		],
	});
	// bit 2 (onboarded) and bit 5 (outside the entitlements array entirely)
	const FOREIGN_BITS = 0b100100;

	/** An auth server over one org record, which `updateOrg` writes to */
	function authWithPlan(plan: number | null, json: string | null = null) {
		const org = { plan, json };
		return {
			org,
			updateOrg: vi.fn((_id: string, data: { plan?: number; json?: string }) => {
				if (data.plan !== undefined) org.plan = data.plan;
				if (data.json !== undefined) org.json = data.json;
			}),
			getOrg: vi.fn(async () => ({ ...org })),
		};
	}

	/** The `plan` of the only write, or undefined when it left the plan alone */
	function writtenPlan(auth: ReturnType<typeof authWithPlan>) {
		expect(auth.updateOrg).toHaveBeenCalledTimes(1);
		return auth.updateOrg.mock.calls[0][1].plan;
	}

	it('owns only the bits some plan grants', () => {
		expect(ownedEntitlementBits(masked_config)).toBe(0b011);
		expect(ownedEntitlementBits(config)).toBe(0b11);
		expect(
			ownedEntitlementBits(
				defineBillingConfig({
					secret_key: 'sk_test_none',
					publishable_key: 'pk_test_none',
					entitlements: ['premium'],
				}),
			),
		).toBe(0);
	});

	it('an active subscription sets its bits and keeps the foreign ones', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWithPlan(FOREIGN_BITS);

		await syncSubscription({
			config: masked_config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(auth.getOrg).toHaveBeenCalledWith('org_1');
		expect(writtenPlan(auth)).toBe(FOREIGN_BITS | 0b011);
	});

	it('a downgrade clears only the bits the old plan granted', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([
				makeSub({
					items: { data: [{ price: priceFor('basic', { unit_amount: 499 }) }] },
				}),
			]),
		);
		const auth = authWithPlan(FOREIGN_BITS | 0b011);

		await syncSubscription({
			config: masked_config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(writtenPlan(auth)).toBe(FOREIGN_BITS | 0b001);
	});

	it('a canceled subscription clears owned bits and keeps the foreign ones', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ status: 'canceled' })]),
		);
		const auth = authWithPlan(FOREIGN_BITS | 0b011);

		await syncSubscription({
			config: masked_config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(writtenPlan(auth)).toBe(FOREIGN_BITS);
	});

	it('an incomplete-only customer keeps the foreign bits', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ status: 'incomplete' })]),
		);
		const auth = authWithPlan(FOREIGN_BITS | 0b001);

		await syncSubscription({
			config: masked_config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(writtenPlan(auth)).toBe(FOREIGN_BITS);
	});

	it('leaves the plan alone when it would not change', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWithPlan(FOREIGN_BITS | 0b011);

		await syncSubscription({
			config: masked_config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(auth.getOrg).toHaveBeenCalledTimes(1);
		expect(writtenPlan(auth)).toBeUndefined();
	});

	it('skips the write when neither the plan nor the stored state would change', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWithPlan(FOREIGN_BITS);
		const sync = () =>
			syncSubscription({
				config: masked_config,
				customer_id: 'cus_1',
				org_id: 'org_1',
				auth,
			});

		await sync();
		auth.updateOrg.mockClear();
		await sync();

		expect(auth.getOrg).toHaveBeenCalledTimes(2);
		expect(auth.updateOrg).not.toHaveBeenCalled();
	});

	it('treats a missing plan value as 0', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWithPlan(null);

		await syncSubscription({
			config: masked_config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(writtenPlan(auth)).toBe(0b011);
	});

	it('writes only the stored state when no plan grants an entitlement', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWithPlan(FOREIGN_BITS);

		await syncSubscription({
			config: defineBillingConfig({
				secret_key: 'sk_test_none',
				publishable_key: 'pk_test_none',
				entitlements: ['premium'],
				plans: [
					{ id: 'pro', name: 'Pro', lookup_key: 'pro', amount: 1, interval: 'month' },
				],
			}),
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth,
		});

		expect(writtenPlan(auth)).toBeUndefined();
		expect(auth.org.plan).toBe(FOREIGN_BITS);
		expect(JSON.parse(auth.org.json ?? '{}')).toMatchObject({
			[SUBSCRIPTION_JSON_KEY]: { subscription_id: 'sub_1', status: 'active' },
		});
	});
});

describe('subscription state fields', () => {
	it('carries the pending cancel and the plan price', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ cancel_at_period_end: true, cancel_at: 2000 })]),
		);
		const state = await fetchSubscriptionState(config, 'cus_1');
		expect(state).toMatchObject({
			cancel_at_period_end: true,
			cancel_at: 2_000_000,
			amount: 999,
			currency: 'usd',
			interval: 'month',
		});
	});

	it('reads the price of the item that matched a plan', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([
				makeSub({
					items: {
						data: [
							{
								price: priceFor('addon', {
									metadata: {},
									lookup_key: null,
									unit_amount: 50,
								}),
							},
							{
								price: priceFor('pro', {
									unit_amount: 1999,
									recurring: { interval: 'year' },
								}),
							},
						],
					},
				}),
			]),
		);
		const state = await fetchSubscriptionState(config, 'cus_1');
		expect(state).toMatchObject({ plan_ids: ['pro'], amount: 1999, interval: 'year' });
	});
});

describe('plan id of a subscription item', () => {
	async function planIdsFor(price: FakePrice) {
		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ items: { data: [{ price }] } })]),
		);
		return (await fetchSubscriptionState(config, 'cus_1'))?.plan_ids;
	}

	it("reads the price's plan_id", async () => {
		expect(await planIdsFor(priceFor('pro', { lookup_key: null }))).toEqual(['pro']);
	});

	it('falls back to the plan with the price lookup key', async () => {
		expect(
			await planIdsFor(priceFor('x', { metadata: {}, lookup_key: 'pro_monthly' })),
		).toEqual(['pro']);
	});

	it("falls back to an expanded product's plan_id", async () => {
		expect(
			await planIdsFor(
				priceFor('x', {
					metadata: {},
					lookup_key: null,
					product: { metadata: { plan_id: 'pro' } },
				}),
			),
		).toEqual(['pro']);
	});

	it('finds no plan for a price that names none', async () => {
		expect(await planIdsFor(priceFor('x', { metadata: {}, lookup_key: null }))).toEqual(
			[],
		);
	});
});

describe('subscription state in the org json', () => {
	function authWith(json: string | null) {
		const org = { plan: 0, json };
		return {
			org,
			updateOrg: vi.fn((_id: string, data: { plan?: number; json?: string }) => {
				if (data.plan !== undefined) org.plan = data.plan;
				if (data.json !== undefined) org.json = data.json;
			}),
			getOrg: vi.fn(async () => ({ ...org })),
		};
	}

	function sync(auth: ReturnType<typeof authWith>) {
		return syncSubscription({ config, customer_id: 'cus_1', org_id: 'org_1', auth });
	}

	it('stores the state and the customer id, keeping the other keys', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWith(JSON.stringify({ theme: 'dark' }));

		const state = await sync(auth);

		expect(auth.updateOrg).toHaveBeenCalledTimes(1);
		expect(auth.updateOrg.mock.calls[0][1]).toMatchObject({ plan: 0b11 });
		expect(JSON.parse(auth.org.json ?? '{}')).toEqual({
			theme: 'dark',
			customer_id: 'cus_1',
			[SUBSCRIPTION_JSON_KEY]: state,
		});
	});

	it('keeps a customer id that is already there', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWith(JSON.stringify({ customer_id: 'cus_first' }));

		await sync(auth);

		expect(JSON.parse(auth.org.json ?? '{}')).toMatchObject({ customer_id: 'cus_first' });
	});

	it('updates the stored state when it changes, and stores null once none is left', async () => {
		const auth = authWith(null);
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		await sync(auth);

		stripe_mock.subscriptions.list.mockResolvedValue(
			listPage([makeSub({ cancel_at_period_end: true, cancel_at: 2000 })]),
		);
		await sync(auth);
		expect(JSON.parse(auth.org.json ?? '{}')[SUBSCRIPTION_JSON_KEY]).toMatchObject({
			cancel_at_period_end: true,
		});

		stripe_mock.subscriptions.list.mockResolvedValue(listPage([]));
		await sync(auth);
		expect(JSON.parse(auth.org.json ?? '{}')[SUBSCRIPTION_JSON_KEY]).toBeNull();
		expect(auth.org.plan).toBe(0);
	});

	it('leaves json it cannot parse alone', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const auth = authWith('not json');

		await sync(auth);

		expect(auth.updateOrg).toHaveBeenCalledWith('org_1', { plan: 0b11 });
		expect(auth.org.json).toBe('not json');
	});

	it('stores nothing without a getOrg to merge with', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		const updateOrg = vi.fn();

		await syncSubscription({
			config,
			customer_id: 'cus_1',
			org_id: 'org_1',
			auth: { updateOrg },
		});

		expect(updateOrg).toHaveBeenCalledWith('org_1', { plan: 0b11 });
	});
});

describe('Stripe expansion depth', () => {
	// Stripe refuses an expand path deeper than 4 levels (`data.` counts as one)
	// with `property_expansion_max_depth`, which failed every subscription sync
	const MAX_EXPAND_DEPTH = 4;

	it('the subscription list expands at most 4 levels', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue(listPage([makeSub()]));
		await fetchSubscriptionState(config, 'cus_1');

		const paths = stripe_mock.subscriptions.list.mock.calls.flatMap(
			(args: unknown[]) => (args[0] as { expand?: string[] }).expand ?? [],
		);
		expect(paths.length).toBeGreaterThan(0);
		for (const path of paths) {
			expect(path.split('.').length, path).toBeLessThanOrEqual(MAX_EXPAND_DEPTH);
		}
	});

	it('no Stripe call in the package expands more than 4 levels', async () => {
		const { readdir, readFile } = await import('node:fs/promises');
		const { join } = await import('node:path');
		const src = join(import.meta.dirname, '..');
		const files = (await readdir(src, { recursive: true })).filter(
			(file) => /\.(ts|svelte)$/.test(file) && !file.endsWith('.test.ts'),
		);

		const paths: string[] = [];
		for (const file of files) {
			const code = await readFile(join(src, file), 'utf8');
			for (const [, list] of code.matchAll(/expand:\s*\[([^\]]*)\]/g)) {
				for (const [, path] of list.matchAll(/['"`]([^'"`]+)['"`]/g)) paths.push(path);
			}
		}
		expect(paths.length).toBeGreaterThan(0);
		for (const path of paths) {
			expect(path.split('.').length, path).toBeLessThanOrEqual(MAX_EXPAND_DEPTH);
		}
	});
});

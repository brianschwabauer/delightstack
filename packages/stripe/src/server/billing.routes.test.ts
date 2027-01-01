import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type Stripe from 'stripe';
import { DelightError } from '@delightstack/utilities';
import { defineBillingConfig } from './billing.config.js';
import { handleBillingRoute } from './billing.routes.js';

const { stripe_mock } = vi.hoisted(() => ({
	stripe_mock: {
		customers: {
			search: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			retrieve: vi.fn(),
		},
		subscriptions: {
			list: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			cancel: vi.fn(),
		},
		paymentMethods: { retrieve: vi.fn(), detach: vi.fn(), list: vi.fn() },
		prices: { list: vi.fn() },
		invoices: { list: vi.fn() },
		billingPortal: { sessions: { create: vi.fn() } },
		checkout: { sessions: { create: vi.fn() } },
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
	secret_key: 'sk_test_routes',
	publishable_key: 'pk_test_routes',
	app_url: 'https://app.test',
	entitlements: ['premium'] as const,
	plans: [
		{
			id: 'pro',
			name: 'Pro',
			lookup_key: 'pro_monthly',
			amount: 999,
			interval: 'month',
			entitlements: ['premium'],
		},
	],
});

interface EventOptions {
	method?: string;
	path?: string;
	body?: unknown;
	locals?: Record<string, unknown>;
}

function makeEvent(options: EventOptions = {}): RequestEvent {
	const url = new URL(`https://app.test/api/billing${options.path ?? '/'}`);
	const request = new Request(url, {
		method: options.method ?? 'GET',
		...(options.body !== undefined
			? {
					body: JSON.stringify(options.body),
					headers: { 'Content-Type': 'application/json' },
				}
			: {}),
	});
	return {
		request,
		url,
		locals: options.locals ?? {},
	} as unknown as RequestEvent;
}

function baseLocals(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		session: { id: 'sess_1' },
		user: { id: 'user_1', name: 'Test User', email: 'test@example.com' },
		org: { id: 'org_1', name: 'Test Org', json: null },
		org_id: 'org_1',
		org_state: { customer_id: 'cus_me' },
		setOrgState: vi.fn(),
		...overrides,
	};
}

beforeEach(() => {
	for (const group of Object.values(stripe_mock)) {
		for (const fn of Object.values(group)) {
			if (typeof fn === 'function' && 'mockReset' in fn) fn.mockReset();
		}
	}
	stripe_mock.billingPortal.sessions.create.mockReset();
	stripe_mock.checkout.sessions.create.mockReset();

	// The cached cus_me belongs to org_1 / user_1 unless a test says otherwise
	stripe_mock.customers.retrieve.mockImplementation((id: string) =>
		Promise.resolve(
			id === 'cus_me'
				? { id, metadata: { org_id: 'org_1', user_id: 'user_1' } }
				: { id, metadata: {} },
		),
	);
});

describe('payment method ownership', () => {
	it("rejects detaching another customer's payment method", async () => {
		const locals = baseLocals();
		stripe_mock.paymentMethods.retrieve.mockResolvedValue({
			id: 'pm_other',
			customer: 'cus_someone_else',
		});

		const event = makeEvent({
			method: 'DELETE',
			path: '/payment-method/pm_other',
			locals,
		});

		await expect(
			handleBillingRoute(event, config, '/payment-method/pm_other', 'DELETE', {}),
		).rejects.toThrow(DelightError);
		expect(stripe_mock.paymentMethods.detach).not.toHaveBeenCalled();
	});

	it('detaches a payment method owned by the caller', async () => {
		const locals = baseLocals();
		stripe_mock.paymentMethods.retrieve.mockResolvedValue({
			id: 'pm_mine',
			customer: 'cus_me',
		});
		stripe_mock.paymentMethods.detach.mockResolvedValue({ id: 'pm_mine' });

		const event = makeEvent({
			method: 'DELETE',
			path: '/payment-method/pm_mine',
			locals,
		});
		const response = await handleBillingRoute(
			event,
			config,
			'/payment-method/pm_mine',
			'DELETE',
			{},
		);

		expect(response.status).toBe(204);
		expect(stripe_mock.paymentMethods.detach).toHaveBeenCalledWith('pm_mine');
	});

	it('verifies ownership before setting a default payment method', async () => {
		const locals = baseLocals();
		stripe_mock.paymentMethods.retrieve.mockResolvedValue({
			id: 'pm_other',
			customer: 'cus_someone_else',
		});

		const event = makeEvent({
			method: 'PATCH',
			path: '/payment-method/pm_other',
			body: {},
			locals,
		});

		await expect(
			handleBillingRoute(event, config, '/payment-method/pm_other', 'PATCH', {}),
		).rejects.toThrow(DelightError);
		expect(stripe_mock.customers.update).not.toHaveBeenCalled();
	});
});

describe('return_url validation', () => {
	it('rejects external return_url on POST /portal', async () => {
		const locals = baseLocals();
		const event = makeEvent({
			method: 'POST',
			path: '/portal',
			body: { return_url: 'https://evil.example/phish' },
			locals,
		});

		await expect(
			handleBillingRoute(event, config, '/portal', 'POST', {}),
		).rejects.toThrow(DelightError);
		expect(stripe_mock.billingPortal.sessions.create).not.toHaveBeenCalled();
	});

	it('accepts a same-origin return_url on POST /portal', async () => {
		const locals = baseLocals();
		stripe_mock.billingPortal.sessions.create.mockResolvedValue({
			url: 'https://billing.stripe.com/session',
		});

		const event = makeEvent({
			method: 'POST',
			path: '/portal',
			body: { return_url: 'https://app.test/account' },
			locals,
		});
		const response = await handleBillingRoute(event, config, '/portal', 'POST', {});

		expect(response.status).toBe(200);
		expect(stripe_mock.billingPortal.sessions.create).toHaveBeenCalledWith({
			customer: 'cus_me',
			return_url: 'https://app.test/account',
		});
	});

	it('rejects external return_url on POST /checkout', async () => {
		const locals = baseLocals();
		const event = makeEvent({
			method: 'POST',
			path: '/checkout',
			body: { plan_id: 'pro', return_url: 'https://evil.example/' },
			locals,
		});

		await expect(
			handleBillingRoute(event, config, '/checkout', 'POST', {}),
		).rejects.toThrow(DelightError);
		expect(stripe_mock.checkout.sessions.create).not.toHaveBeenCalled();
	});
});

describe('ensureCustomer org JSON merge', () => {
	it('merges customer_id into existing org json instead of overwriting', async () => {
		const updateOrg = vi.fn();
		const getOrg = vi.fn().mockResolvedValue({
			json: JSON.stringify({ theme: 'dark', feature_flags: { beta: true } }),
		});
		const locals = baseLocals({ org_state: {} }); // no cached customer

		stripe_mock.customers.search.mockResolvedValue({ data: [] });
		stripe_mock.customers.create.mockResolvedValue({ id: 'cus_new' });
		stripe_mock.checkout.sessions.create.mockResolvedValue({
			client_secret: 'cs_test',
		});

		const event = makeEvent({
			method: 'POST',
			path: '/payment-method',
			body: {},
			locals,
		});
		await handleBillingRoute(event, config, '/payment-method', 'POST', {
			getAuthServer: () => ({ updateOrg, getOrg }),
		});

		expect(getOrg).toHaveBeenCalledWith('org_1');
		expect(updateOrg).toHaveBeenCalledTimes(1);
		const [org_id, update] = updateOrg.mock.calls[0] as [string, { json: string }];
		expect(org_id).toBe('org_1');
		expect(JSON.parse(update.json)).toEqual({
			theme: 'dark',
			feature_flags: { beta: true },
			customer_id: 'cus_new',
		});
	});

	it('falls back to locals.org.json when auth.getOrg is unavailable', async () => {
		const updateOrg = vi.fn();
		const locals = baseLocals({
			org_state: {},
			org: { id: 'org_1', name: 'Test Org', json: '{"color":"red"}' },
		});

		stripe_mock.customers.search.mockResolvedValue({ data: [] });
		stripe_mock.customers.create.mockResolvedValue({ id: 'cus_new' });
		stripe_mock.checkout.sessions.create.mockResolvedValue({
			client_secret: 'cs_test',
		});

		const event = makeEvent({
			method: 'POST',
			path: '/payment-method',
			body: {},
			locals,
		});
		await handleBillingRoute(event, config, '/payment-method', 'POST', {
			getAuthServer: () => ({ updateOrg }),
		});

		const [, update] = updateOrg.mock.calls[0] as [string, { json: string }];
		expect(JSON.parse(update.json)).toEqual({
			color: 'red',
			customer_id: 'cus_new',
		});
	});
});

describe('ensureCustomer idempotency', () => {
	it('creates the customer with a stable idempotency key so concurrent first requests cannot duplicate', async () => {
		const locals = baseLocals({ org_state: {} }); // no cached customer
		stripe_mock.customers.search.mockResolvedValue({ data: [] });
		stripe_mock.customers.create.mockResolvedValue({ id: 'cus_new' });
		stripe_mock.checkout.sessions.create.mockResolvedValue({
			client_secret: 'cs_test',
		});

		const event = makeEvent({
			method: 'POST',
			path: '/payment-method',
			body: {},
			locals,
		});
		await handleBillingRoute(event, config, '/payment-method', 'POST', {});

		expect(stripe_mock.customers.create).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining({ org_id: 'org_1' }),
			}),
			{ idempotencyKey: 'delight-customer-org-org_1' },
		);
	});
});

describe('GET /subscription (lightweight read)', () => {
	it('does not write entitlements or broadcast, but caches billing_plan_ids', async () => {
		const setOrgState = vi.fn();
		const updateOrg = vi.fn();
		const broadcast = vi.fn();
		const locals = baseLocals({ setOrgState });

		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [
				{
					id: 'sub_1',
					status: 'active',
					items: {
						data: [{ price: { product: { metadata: { plan_id: 'pro' } } } }],
					},
					current_period_start: 1000,
					current_period_end: 2000,
					cancel_at: null,
					canceled_at: null,
					trial_start: null,
					trial_end: null,
				},
			],
			has_more: false,
		});

		const event = makeEvent({ method: 'GET', path: '/subscription', locals });
		const response = await handleBillingRoute(event, config, '/subscription', 'GET', {
			getAuthServer: () => ({ updateOrg }),
			getWebsocket: () => ({ broadcast }),
		});

		const data = (await response.json()) as {
			subscription: { status: string; plan_ids: string[] };
		};
		expect(data.subscription.status).toBe('active');
		expect(data.subscription.plan_ids).toEqual(['pro']);

		// Lightweight read: no auth write, no websocket broadcast
		expect(updateOrg).not.toHaveBeenCalled();
		expect(broadcast).not.toHaveBeenCalled();
		// But plan ids are cached for requirePlan()
		expect(setOrgState).toHaveBeenCalledWith({ billing_plan_ids: ['pro'] });
	});
});

describe('DELETE /subscription', () => {
	function trialingSub() {
		return {
			id: 'sub_trial',
			status: 'trialing',
			items: {
				data: [{ price: { product: { metadata: { plan_id: 'pro' } } } }],
			},
			current_period_start: 1000,
			current_period_end: 2000,
			cancel_at: null,
			canceled_at: null,
			trial_start: 1000,
			trial_end: 2000,
		};
	}

	it('cancels a trialing subscription (not just active)', async () => {
		const onSubscriptionChange = vi.fn();
		const config_with_hook = { ...config, hooks: { onSubscriptionChange } };
		const locals = baseLocals();

		stripe_mock.subscriptions.list.mockImplementation((params: { status?: string }) => {
			// The sync after cancellation sees no remaining subscriptions
			if (params?.status === 'all') {
				return Promise.resolve({ data: [], has_more: false });
			}
			return Promise.resolve({ data: [trialingSub()], has_more: false });
		});
		stripe_mock.subscriptions.cancel.mockResolvedValue({ id: 'sub_trial' });

		const event = makeEvent({
			method: 'DELETE',
			path: '/subscription',
			locals,
		});
		const response = await handleBillingRoute(
			event,
			config_with_hook,
			'/subscription',
			'DELETE',
			{},
		);

		expect(response.status).toBe(204);
		expect(stripe_mock.subscriptions.cancel).toHaveBeenCalledWith('sub_trial', {
			invoice_now: true,
			prorate: true,
		});
		// Hook fires on cancellation even though no subscription state remains
		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				customer_id: 'cus_me',
				subscription_id: 'sub_trial',
				status: 'canceled',
				plan_id: null,
				entitlements: [],
			}),
		);
	});

	it('supports cancel_at_period_end instead of immediate cancellation', async () => {
		const locals = baseLocals();
		const active = { ...trialingSub(), id: 'sub_active', status: 'active' };

		stripe_mock.subscriptions.list.mockImplementation((params: { status?: string }) => {
			if (params?.status === 'all') {
				return Promise.resolve({
					data: [{ ...active, cancel_at: 2000 }],
					has_more: false,
				});
			}
			return Promise.resolve({ data: [active], has_more: false });
		});
		stripe_mock.subscriptions.update.mockResolvedValue({ id: 'sub_active' });

		const event = makeEvent({
			method: 'DELETE',
			path: '/subscription',
			body: { cancel_at_period_end: true },
			locals,
		});
		const response = await handleBillingRoute(
			event,
			config,
			'/subscription',
			'DELETE',
			{},
		);

		expect(response.status).toBe(204);
		expect(stripe_mock.subscriptions.update).toHaveBeenCalledWith('sub_active', {
			cancel_at_period_end: true,
		});
		expect(stripe_mock.subscriptions.cancel).not.toHaveBeenCalled();
	});
});

describe('PATCH /subscription', () => {
	function sub(status: string, cancel_at_period_end: boolean) {
		return {
			id: `sub_${status}`,
			status,
			items: {
				data: [
					{
						price: {
							metadata: { plan_id: 'pro' },
							unit_amount: 999,
							currency: 'usd',
							recurring: { interval: 'month' },
							product: 'prod_pro',
						},
					},
				],
			},
			current_period_start: 1000,
			current_period_end: 2000,
			cancel_at_period_end,
			cancel_at: cancel_at_period_end ? 2000 : null,
			canceled_at: null,
			trial_start: null,
			trial_end: null,
		};
	}

	function patch(body: unknown, locals = baseLocals()) {
		const event = makeEvent({ method: 'PATCH', path: '/subscription', body, locals });
		return handleBillingRoute(event, config, '/subscription', 'PATCH', {});
	}

	it('undoes a pending cancel and answers the synced state', async () => {
		let pending = true;
		stripe_mock.subscriptions.list.mockImplementation(() =>
			Promise.resolve({
				data: [sub('canceled', false), sub('active', pending)],
				has_more: false,
			}),
		);
		stripe_mock.subscriptions.update.mockImplementation(
			(id: string, params: { cancel_at_period_end: boolean }) => {
				pending = params.cancel_at_period_end;
				return Promise.resolve({ id, status: 'active' });
			},
		);

		const response = await patch({ cancel_at_period_end: false });

		expect(response.status).toBe(200);
		expect(stripe_mock.subscriptions.update).toHaveBeenCalledWith('sub_active', {
			cancel_at_period_end: false,
		});
		const data = (await response.json()) as {
			subscription: { subscription_id: string; cancel_at_period_end: boolean };
		};
		expect(data.subscription).toMatchObject({
			subscription_id: 'sub_active',
			cancel_at_period_end: false,
		});
	});

	it('schedules a cancel on a past_due subscription', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('past_due', false)],
			has_more: false,
		});
		stripe_mock.subscriptions.update.mockResolvedValue({
			id: 'sub_past_due',
			status: 'past_due',
		});

		await patch({ cancel_at_period_end: true });

		expect(stripe_mock.subscriptions.update).toHaveBeenCalledWith('sub_past_due', {
			cancel_at_period_end: true,
		});
	});

	it('does not call Stripe to set what is already set', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('active', true)],
			has_more: false,
		});

		const response = await patch({ cancel_at_period_end: true });

		expect(response.status).toBe(200);
		expect(stripe_mock.subscriptions.update).not.toHaveBeenCalled();
	});

	for (const body of [
		{},
		{ cancel_at_period_end: 'false' },
		{ cancel_at_period_end: 1 },
	]) {
		it(`rejects ${JSON.stringify(body)}`, async () => {
			const error = await patch(body).catch((e: unknown) => e);
			expect(error).toMatchObject({ status: 400 });
			expect(stripe_mock.subscriptions.list).not.toHaveBeenCalled();
		});
	}

	it('answers 404 when no subscription can change', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('canceled', false), sub('incomplete', false)],
			has_more: false,
		});

		const error = await patch({ cancel_at_period_end: false }).catch((e: unknown) => e);

		expect(error).toMatchObject({ status: 404 });
		expect(stripe_mock.subscriptions.update).not.toHaveBeenCalled();
	});
});

describe('POST /sync', () => {
	function sub(status: string) {
		return {
			id: `sub_${status}`,
			status,
			created: 1000,
			items: { data: [{ price: { product: { metadata: { plan_id: 'pro' } } } }] },
			current_period_start: 1000,
			current_period_end: 2000,
			cancel_at: null,
			canceled_at: null,
			trial_start: null,
			trial_end: null,
		};
	}

	async function postSync(onSubscriptionChange: ReturnType<typeof vi.fn>) {
		const event = makeEvent({ method: 'POST', path: '/sync', locals: baseLocals() });
		const response = await handleBillingRoute(
			event,
			{ ...config, hooks: { onSubscriptionChange } },
			'/sync',
			'POST',
			{},
		);
		return { event, response };
	}

	it('fires onSubscriptionChange with the synced state', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('active')],
			has_more: false,
		});
		const onSubscriptionChange = vi.fn();

		const { event, response } = await postSync(onSubscriptionChange);

		expect(response.status).toBe(200);
		expect(onSubscriptionChange).toHaveBeenCalledTimes(1);
		const hook_ctx = onSubscriptionChange.mock.calls[0][0];
		expect(hook_ctx).toMatchObject({
			customer_id: 'cus_me',
			subscription_id: 'sub_active',
			status: 'active',
			plan_id: 'pro',
			entitlements: ['premium'],
		});
		expect(hook_ctx.event).toBe(event);
		expect(hook_ctx.event_id).toBeUndefined();
	});

	it('fires for an incomplete-only customer with its real status', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('incomplete')],
			has_more: false,
		});
		const onSubscriptionChange = vi.fn();

		const { response } = await postSync(onSubscriptionChange);

		expect(response.status).toBe(200);
		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				subscription_id: 'sub_incomplete',
				status: 'incomplete',
				plan_id: null,
				entitlements: [],
			}),
		);
	});

	it('does not fire for a customer with no subscription at all', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		const onSubscriptionChange = vi.fn();

		await postSync(onSubscriptionChange);

		expect(onSubscriptionChange).not.toHaveBeenCalled();
	});
});

describe('POST /subscription', () => {
	it('fires onSubscriptionChange for a subscription created incomplete', async () => {
		const onSubscriptionChange = vi.fn();
		const incomplete = {
			id: 'sub_new',
			status: 'incomplete',
			created: 1000,
			items: { data: [{ price: { product: { metadata: { plan_id: 'pro' } } } }] },
			current_period_start: 1000,
			current_period_end: 2000,
			cancel_at: null,
			canceled_at: null,
			trial_start: null,
			trial_end: null,
		};
		stripe_mock.prices.list.mockResolvedValue({ data: [{ id: 'price_pro' }] });
		stripe_mock.subscriptions.list.mockImplementation((params: { status?: string }) =>
			Promise.resolve({
				data: params?.status === 'all' ? [incomplete] : [],
				has_more: false,
			}),
		);
		stripe_mock.subscriptions.create.mockResolvedValue(incomplete);

		const event = makeEvent({
			method: 'POST',
			path: '/subscription',
			body: { plan_id: 'pro' },
			locals: baseLocals(),
		});
		const response = await handleBillingRoute(
			event,
			{ ...config, hooks: { onSubscriptionChange } },
			'/subscription',
			'POST',
			{},
		);

		expect(response.status).toBe(200);
		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				customer_id: 'cus_me',
				subscription_id: 'sub_new',
				status: 'incomplete',
				plan_id: null,
				entitlements: [],
			}),
		);
	});
});

describe('customer search hardening', () => {
	it('rejects billing identifiers containing quotes', async () => {
		const locals = baseLocals({ org_state: {}, org_id: `org']:'x` });
		const event = makeEvent({ method: 'GET', path: '/subscription', locals });

		await expect(
			handleBillingRoute(event, config, '/subscription', 'GET', {}),
		).rejects.toThrow(DelightError);
		expect(stripe_mock.customers.search).not.toHaveBeenCalled();
	});
});

describe('one-time plans (no interval)', () => {
	const one_time_config = defineBillingConfig({
		secret_key: 'sk_test_routes',
		publishable_key: 'pk_test_routes',
		app_url: 'https://app.test',
		plans: [
			{
				id: 'pro',
				name: 'Pro',
				lookup_key: 'pro_monthly',
				amount: 999,
				interval: 'month',
			},
			{
				id: 'lifetime',
				name: 'Lifetime',
				lookup_key: 'lifetime_once',
				amount: 10000,
			},
		],
	});

	beforeEach(() => {
		stripe_mock.prices.list.mockResolvedValue({ data: [{ id: 'price_1' }] });
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		stripe_mock.checkout.sessions.create.mockResolvedValue({
			client_secret: 'cs_test',
		});
	});

	it('creates a payment-mode checkout session for an interval-less plan', async () => {
		const event = makeEvent({
			method: 'POST',
			path: '/checkout',
			body: { plan_id: 'lifetime' },
			locals: baseLocals(),
		});

		await handleBillingRoute(event, one_time_config, '/checkout', 'POST', {});

		expect(stripe_mock.checkout.sessions.create).toHaveBeenCalledWith(
			expect.objectContaining({
				mode: 'payment',
				metadata: { plan_id: 'lifetime' },
				invoice_creation: { enabled: true },
			}),
		);
	});

	it('keeps subscription mode (and plan_id metadata) for recurring plans', async () => {
		const event = makeEvent({
			method: 'POST',
			path: '/checkout',
			body: { plan_id: 'pro' },
			locals: baseLocals(),
		});

		await handleBillingRoute(event, one_time_config, '/checkout', 'POST', {});

		expect(stripe_mock.checkout.sessions.create).toHaveBeenCalledWith(
			expect.objectContaining({
				mode: 'subscription',
				metadata: { plan_id: 'pro' },
			}),
		);
		const args = stripe_mock.checkout.sessions.create.mock.calls[0]![0] as Record<
			string,
			unknown
		>;
		expect(args.invoice_creation).toBeUndefined();
	});

	it('sells through Managed Payments without an invoice of its own', async () => {
		const config = defineBillingConfig({
			...one_time_config,
			managed_payments: true,
		});
		const event = makeEvent({
			method: 'POST',
			path: '/checkout',
			body: { plan_id: 'lifetime' },
			locals: baseLocals(),
		});

		await handleBillingRoute(event, config, '/checkout', 'POST', {});

		const [args, options] = stripe_mock.checkout.sessions.create.mock.calls[0]!;
		expect(args).toMatchObject({
			mode: 'payment',
			managed_payments: { enabled: true },
		});
		expect(args).not.toHaveProperty('invoice_creation');
		// Stripe refuses Managed Payments on the older version the SDK is pinned to
		expect(options).toEqual({ apiVersion: '2025-03-31.basil' });
	});

	it("opens a session for the app's own form, and says which form it is for", async () => {
		const config = defineBillingConfig({
			...one_time_config,
			checkout_ui: 'elements',
			checkout_options: { allowed_payment_method_types: ['card'] },
		});
		const event = makeEvent({
			method: 'POST',
			path: '/checkout',
			body: { plan_id: 'lifetime' },
			locals: baseLocals(),
		});

		const res = await handleBillingRoute(event, config, '/checkout', 'POST', {});

		const [args, options] = stripe_mock.checkout.sessions.create.mock.calls[0]!;
		expect(args).toMatchObject({
			ui_mode: 'elements',
			allowed_payment_method_types: ['card'],
			managed_payments: { enabled: false },
			invoice_creation: { enabled: true },
		});
		expect(options).toEqual({ apiVersion: '2026-12-16.endive' });
		expect(await res.json()).toMatchObject({ checkout_ui: 'elements' });
	});

	it("refuses the app's own form for Managed Payments, which has none", () => {
		expect(() =>
			defineBillingConfig({
				...one_time_config,
				managed_payments: true,
				checkout_ui: 'elements',
			}),
		).toThrow('managed_payments');
	});

	it('merges checkout_options under its own parameters', async () => {
		const config = defineBillingConfig({
			...one_time_config,
			checkout_options: (plan) => ({
				consent_collection: { terms_of_service: 'required' },
				custom_text: { submit: { message: `Buying ${plan.name}` } },
				mode: 'setup',
			}),
		});
		const event = makeEvent({
			method: 'POST',
			path: '/checkout',
			body: { plan_id: 'lifetime' },
			locals: baseLocals(),
		});

		await handleBillingRoute(event, config, '/checkout', 'POST', {});

		expect(stripe_mock.checkout.sessions.create).toHaveBeenCalledWith(
			expect.objectContaining({
				consent_collection: { terms_of_service: 'required' },
				custom_text: { submit: { message: 'Buying Lifetime' } },
				mode: 'payment',
			}),
		);
	});
});

describe('cached customer_id verification', () => {
	it('ignores a cached customer that belongs to another org and uses the metadata search', async () => {
		const setOrgState = vi.fn();
		const locals = baseLocals({ org_state: { customer_id: 'cus_victim' }, setOrgState });
		stripe_mock.customers.retrieve.mockResolvedValue({
			id: 'cus_victim',
			metadata: { org_id: 'org_victim' },
		});
		stripe_mock.customers.search.mockResolvedValue({ data: [{ id: 'cus_mine' }] });
		stripe_mock.invoices.list.mockResolvedValue({ data: [] });

		const event = makeEvent({ method: 'GET', path: '/invoice', locals });
		await handleBillingRoute(event, config, '/invoice', 'GET', {});

		expect(stripe_mock.customers.search).toHaveBeenCalledWith({
			query: "metadata['org_id']:'org_1'",
			limit: 1,
		});
		expect(stripe_mock.invoices.list).toHaveBeenCalledWith(
			expect.objectContaining({ customer: 'cus_mine' }),
		);
		expect(setOrgState).toHaveBeenCalledWith({ customer_id: 'cus_mine' });
	});

	it('clears a cached customer that fails verification when the search finds none', async () => {
		const setOrgState = vi.fn();
		const locals = baseLocals({ org_state: { customer_id: 'cus_victim' }, setOrgState });
		stripe_mock.customers.retrieve.mockResolvedValue({
			id: 'cus_victim',
			metadata: { org_id: 'org_victim' },
		});
		stripe_mock.customers.search.mockResolvedValue({ data: [] });

		const event = makeEvent({ method: 'POST', path: '/portal', body: {}, locals });
		await expect(
			handleBillingRoute(event, config, '/portal', 'POST', {}),
		).rejects.toThrow('No customer found');

		expect(stripe_mock.billingPortal.sessions.create).not.toHaveBeenCalled();
		expect(setOrgState).toHaveBeenCalledWith({ customer_id: null });
	});

	it('treats a cached customer that no longer exists as unverified', async () => {
		const locals = baseLocals({ org_state: { customer_id: 'cus_gone' } });
		const { default: RealStripe } = await import('stripe');
		stripe_mock.customers.retrieve.mockRejectedValue(
			new RealStripe.errors.StripeInvalidRequestError({
				type: 'invalid_request_error',
				message: 'No such customer',
				statusCode: 404,
			}),
		);
		stripe_mock.customers.search.mockResolvedValue({ data: [] });

		const event = makeEvent({ method: 'GET', path: '/subscription', locals });
		const response = await handleBillingRoute(event, config, '/subscription', 'GET', {});

		expect(await response.json()).toEqual({ subscription: null });
		expect(stripe_mock.subscriptions.list).not.toHaveBeenCalled();
	});

	it('keeps a cached customer that carries no ownership metadata (created outside the package)', async () => {
		const setOrgState = vi.fn();
		const locals = baseLocals({
			org_state: { customer_id: 'cus_imported' },
			setOrgState,
		});
		stripe_mock.customers.retrieve.mockResolvedValue({
			id: 'cus_imported',
			metadata: { crm_id: 'crm_42' },
		});
		stripe_mock.invoices.list.mockResolvedValue({ data: [] });

		const event = makeEvent({ method: 'GET', path: '/invoice', locals });
		await handleBillingRoute(event, config, '/invoice', 'GET', {});

		expect(stripe_mock.invoices.list).toHaveBeenCalledWith(
			expect.objectContaining({ customer: 'cus_imported' }),
		);
		expect(stripe_mock.customers.search).not.toHaveBeenCalled();
		expect(stripe_mock.customers.create).not.toHaveBeenCalled();
		expect(stripe_mock.customers.update).not.toHaveBeenCalled();
		expect(setOrgState).not.toHaveBeenCalled();
	});

	for (const [label, customer] of [
		['names only a user', { id: 'cus_other', metadata: { user_id: 'user_9' } }],
		['is deleted', { id: 'cus_other', deleted: true }],
	] as const) {
		it(`treats a cached customer that ${label} as a mismatch`, async () => {
			const setOrgState = vi.fn();
			const locals = baseLocals({ org_state: { customer_id: 'cus_other' }, setOrgState });
			stripe_mock.customers.retrieve.mockResolvedValue(customer);
			stripe_mock.customers.search.mockResolvedValue({ data: [{ id: 'cus_mine' }] });
			stripe_mock.invoices.list.mockResolvedValue({ data: [] });

			const event = makeEvent({ method: 'GET', path: '/invoice', locals });
			await handleBillingRoute(event, config, '/invoice', 'GET', {});

			expect(stripe_mock.invoices.list).toHaveBeenCalledWith(
				expect.objectContaining({ customer: 'cus_mine' }),
			);
			expect(setOrgState).toHaveBeenCalledWith({ customer_id: 'cus_mine' });
		});
	}

	it('uses a verified cached customer without searching, verifying it once per request', async () => {
		const locals = baseLocals();
		stripe_mock.prices.list.mockResolvedValue({ data: [{ id: 'price_pro' }] });
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		stripe_mock.subscriptions.create.mockResolvedValue({
			id: 'sub_new',
			status: 'active',
		});

		const event = makeEvent({
			method: 'POST',
			path: '/subscription',
			body: { plan_id: 'pro' },
			locals,
		});
		await handleBillingRoute(event, config, '/subscription', 'POST', {});

		expect(stripe_mock.customers.retrieve).toHaveBeenCalledTimes(1);
		expect(stripe_mock.customers.retrieve).toHaveBeenCalledWith('cus_me');
		expect(stripe_mock.customers.search).not.toHaveBeenCalled();
		expect(stripe_mock.subscriptions.create).toHaveBeenCalledWith(
			expect.objectContaining({ customer: 'cus_me' }),
			expect.anything(),
		);
	});
});

describe('route authorization', () => {
	const STATE_CHANGING: [string, string, unknown?][] = [
		['POST', '/subscription', { plan_id: 'pro' }],
		['PATCH', '/subscription', { cancel_at_period_end: false }],
		['DELETE', '/subscription'],
		['POST', '/payment-method', {}],
		['PATCH', '/payment-method/pm_1', {}],
		['DELETE', '/payment-method/pm_1'],
		['POST', '/portal', {}],
		['POST', '/checkout', { plan_id: 'pro' }],
		['POST', '/sync'],
	];

	for (const [method, path, body] of STATE_CHANGING) {
		it(`rejects ${method} ${path} for a non-admin org member`, async () => {
			const event = makeEvent({
				method,
				path,
				body,
				locals: baseLocals({ is_org_admin: false }),
			});
			const error = await handleBillingRoute(event, config, path, method, {}).catch(
				(e: unknown) => e,
			);
			expect(error).toMatchObject({ status: 403 });
			expect(stripe_mock.customers.retrieve).not.toHaveBeenCalled();
		});
	}

	it('keeps read-only routes open to non-admin members', async () => {
		const locals = baseLocals({ is_org_admin: false });
		stripe_mock.invoices.list.mockResolvedValue({ data: [] });
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		stripe_mock.paymentMethods.list.mockResolvedValue({ data: [] });

		for (const path of [
			'/plan',
			'/config',
			'/subscription',
			'/invoice',
			'/payment-method',
		]) {
			const event = makeEvent({ method: 'GET', path, locals });
			const response = await handleBillingRoute(event, config, path, 'GET', {});
			expect(response.status).toBe(200);
		}
	});

	it('allows state-changing routes when is_org_admin is true or not set (older auth)', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });

		for (const is_org_admin of [true, undefined]) {
			const event = makeEvent({
				method: 'POST',
				path: '/sync',
				locals: baseLocals({ is_org_admin }),
			});
			const response = await handleBillingRoute(event, config, '/sync', 'POST', {});
			expect(response.status).toBe(200);
		}
	});

	it('does not restrict user-scoped billing by default', async () => {
		const user_config = defineBillingConfig({
			secret_key: 'sk_test_routes',
			publishable_key: 'pk_test_routes',
			app_url: 'https://app.test',
			billing_scope: 'user',
		});
		stripe_mock.customers.search.mockResolvedValue({ data: [] });

		const event = makeEvent({
			method: 'POST',
			path: '/sync',
			locals: baseLocals({ is_org_admin: false }),
		});
		const response = await handleBillingRoute(event, user_config, '/sync', 'POST', {});
		expect(response.status).toBe(200);
	});

	it('uses a custom authorize callback with the route action', async () => {
		const authorize = vi.fn((_event: RequestEvent, action: string) => action !== 'sync');
		const custom = { ...config, authorize };

		const denied = makeEvent({ method: 'POST', path: '/sync', locals: baseLocals() });
		await expect(
			handleBillingRoute(denied, custom, '/sync', 'POST', {}),
		).rejects.toMatchObject({ status: 403 });
		expect(authorize).toHaveBeenCalledWith(denied, 'sync');

		// The callback replaces the default is_org_admin rule
		const allowed = makeEvent({
			method: 'GET',
			path: '/plan',
			locals: baseLocals({ is_org_admin: false }),
		});
		const response = await handleBillingRoute(allowed, custom, '/plan', 'GET', {});
		expect(response.status).toBe(200);
		expect(authorize).toHaveBeenLastCalledWith(allowed, 'list_plans');
	});

	it('still returns 404 for unknown routes', async () => {
		const event = makeEvent({ method: 'GET', path: '/nope', locals: baseLocals() });
		await expect(
			handleBillingRoute(event, config, '/nope', 'GET', {}),
		).rejects.toMatchObject({ status: 404 });
	});
});

describe('POST /subscription hardening', () => {
	function activeSub(status: string) {
		return {
			id: `sub_${status}`,
			status,
			created: 1000,
			items: {
				data: [{ id: 'si_1', price: { product: { metadata: { plan_id: 'pro' } } } }],
			},
			current_period_start: 1000,
			current_period_end: 2000,
			cancel_at: null,
			canceled_at: null,
			trial_start: null,
			trial_end: null,
		};
	}

	beforeEach(() => {
		stripe_mock.prices.list.mockResolvedValue({ data: [{ id: 'price_pro' }] });
		stripe_mock.subscriptions.create.mockResolvedValue({
			id: 'sub_new',
			status: 'active',
		});
		stripe_mock.subscriptions.update.mockImplementation((id: string) =>
			Promise.resolve({ id, status: 'active' }),
		);
	});

	async function subscribe(body: Record<string, unknown>, cfg = config) {
		const event = makeEvent({
			method: 'POST',
			path: '/subscription',
			body,
			locals: baseLocals(),
		});
		return handleBillingRoute(event, cfg, '/subscription', 'POST', {});
	}

	it('rejects a client coupon when no allowed_coupons are configured', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		await expect(subscribe({ plan_id: 'pro', coupon: 'FREE100' })).rejects.toMatchObject({
			status: 400,
		});
		expect(stripe_mock.subscriptions.create).not.toHaveBeenCalled();
		expect(stripe_mock.customers.create).not.toHaveBeenCalled();
	});

	it('rejects a coupon that is not in allowed_coupons', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		const cfg = { ...config, allowed_coupons: ['LAUNCH20'] };
		await expect(
			subscribe({ plan_id: 'pro', coupon: 'FREE100' }, cfg),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			subscribe({ plan_id: 'pro', coupon: { id: 'LAUNCH20' } }, cfg),
		).rejects.toMatchObject({ status: 400 });
		expect(stripe_mock.subscriptions.create).not.toHaveBeenCalled();
	});

	it('applies a coupon that is in allowed_coupons', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
		const cfg = { ...config, allowed_coupons: ['LAUNCH20'] };
		await subscribe({ plan_id: 'pro', coupon: 'LAUNCH20' }, cfg);
		expect(stripe_mock.subscriptions.create).toHaveBeenCalledWith(
			expect.objectContaining({ coupon: 'LAUNCH20' }),
			expect.anything(),
		);
	});

	for (const status of ['trialing', 'past_due']) {
		it(`switches a ${status} subscription instead of creating a second one`, async () => {
			// Honour the status filter, as Stripe does
			stripe_mock.subscriptions.list.mockImplementation((params: { status?: string }) =>
				Promise.resolve({
					data: [activeSub(status)].filter(
						(s) =>
							!params?.status || params.status === 'all' || s.status === params.status,
					),
					has_more: false,
				}),
			);
			await subscribe({ plan_id: 'pro' });

			expect(stripe_mock.subscriptions.create).not.toHaveBeenCalled();
			expect(stripe_mock.subscriptions.update).toHaveBeenCalledWith(
				`sub_${status}`,
				expect.objectContaining({
					items: [{ id: 'si_1', deleted: true }, { price: 'price_pro' }],
				}),
			);
		});
	}

	it('creates new subscriptions with an idempotency key so a double submit cannot double-subscribe', async () => {
		vi.useFakeTimers({ now: new Date('2026-01-01T00:00:10Z') });
		try {
			stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
			await subscribe({ plan_id: 'pro', payment_method_id: 'pm_1' });
			vi.setSystemTime(new Date('2026-01-01T00:00:40Z'));
			await subscribe({ plan_id: 'pro', payment_method_id: 'pm_1' });

			const [first, second] = stripe_mock.subscriptions.create.mock.calls.map(
				(call) => (call[1] as { idempotencyKey: string }).idempotencyKey,
			);
			expect(first).toBe(second);
			expect(first).toContain('cus_me');
			expect(first).toContain('price_pro');
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('org scope without an org', () => {
	for (const [path, body] of [
		['/subscription', { plan_id: 'pro' }],
		['/payment-method', {}],
		['/checkout', { plan_id: 'pro' }],
	] as const) {
		it(`POST ${path} returns 400 instead of creating an unlinked customer`, async () => {
			stripe_mock.prices.list.mockResolvedValue({ data: [{ id: 'price_pro' }] });
			const event = makeEvent({
				method: 'POST',
				path,
				body,
				locals: baseLocals({ org_id: null, org: null, org_state: {} }),
			});
			await expect(
				handleBillingRoute(event, config, path, 'POST', {}),
			).rejects.toMatchObject({ status: 400 });
			expect(stripe_mock.customers.create).not.toHaveBeenCalled();
		});
	}
});

describe('new subscriptions: duplicates, trials and archived plans', () => {
	const trial_config = defineBillingConfig({
		secret_key: 'sk_test_routes',
		publishable_key: 'pk_test_routes',
		app_url: 'https://app.test',
		plans: [
			{
				id: 'pro',
				name: 'Pro',
				lookup_key: 'pro_monthly',
				amount: 999,
				interval: 'month',
				trial_days: 14,
			},
			{
				id: 'team',
				name: 'Team',
				lookup_key: 'team_monthly',
				amount: 2999,
				interval: 'month',
			},
			{
				id: 'legacy',
				name: 'Legacy',
				lookup_key: 'legacy_monthly',
				amount: 499,
				interval: 'month',
				archived: true,
			},
		],
	});

	function sub(status: string) {
		return {
			id: `sub_${status}`,
			status,
			created: 1000,
			items: {
				data: [{ id: 'si_1', price: { product: { metadata: { plan_id: 'pro' } } } }],
			},
			current_period_start: 1000,
			current_period_end: 2000,
			cancel_at: null,
			canceled_at: null,
			trial_start: null,
			trial_end: null,
		};
	}

	beforeEach(() => {
		stripe_mock.prices.list.mockResolvedValue({ data: [{ id: 'price_1' }] });
		stripe_mock.subscriptions.create.mockResolvedValue({
			id: 'sub_new',
			status: 'active',
		});
		stripe_mock.checkout.sessions.create.mockResolvedValue({ client_secret: 'cs_test' });
	});

	function post(path: '/subscription' | '/checkout', plan_id: string) {
		const event = makeEvent({
			method: 'POST',
			path,
			body: { plan_id },
			locals: baseLocals(),
		});
		return handleBillingRoute(event, trial_config, path, 'POST', {});
	}

	for (const status of ['active', 'trialing', 'past_due']) {
		it(`refuses checkout for a recurring plan when the customer has a ${status} subscription`, async () => {
			stripe_mock.subscriptions.list.mockResolvedValue({
				data: [sub(status)],
				has_more: false,
			});

			await expect(post('/checkout', 'team')).rejects.toMatchObject({ status: 409 });
			expect(stripe_mock.subscriptions.list).toHaveBeenCalledWith(
				expect.objectContaining({ customer: 'cus_me', status: 'all' }),
			);
			expect(stripe_mock.checkout.sessions.create).not.toHaveBeenCalled();
		});
	}

	it('creates the checkout session when the only prior subscription is canceled', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('canceled')],
			has_more: false,
		});

		const response = await post('/checkout', 'team');

		expect(response.status).toBe(200);
		expect(stripe_mock.checkout.sessions.create).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'subscription' }),
		);
	});

	it('gives a new customer the trial on checkout and on POST /subscription', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });

		await post('/checkout', 'pro');
		await post('/subscription', 'pro');

		expect(stripe_mock.checkout.sessions.create).toHaveBeenCalledWith(
			expect.objectContaining({ subscription_data: { trial_period_days: 14 } }),
		);
		expect(stripe_mock.subscriptions.create).toHaveBeenCalledWith(
			expect.objectContaining({ trial_period_days: 14 }),
			expect.anything(),
		);
	});

	it('gives no second trial to a customer with a canceled subscription', async () => {
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [sub('canceled')],
			has_more: false,
		});

		await post('/checkout', 'pro');
		await post('/subscription', 'pro');

		const checkout_args = stripe_mock.checkout.sessions.create.mock
			.calls[0]![0] as Record<string, unknown>;
		expect(checkout_args.subscription_data).toBeUndefined();
		const create_args = stripe_mock.subscriptions.create.mock.calls[0]![0] as Record<
			string,
			unknown
		>;
		expect(create_args.trial_period_days).toBeUndefined();
	});

	for (const path of ['/subscription', '/checkout'] as const) {
		it(`POST ${path} refuses an archived plan`, async () => {
			stripe_mock.subscriptions.list.mockResolvedValue({ data: [], has_more: false });

			await expect(post(path, 'legacy')).rejects.toMatchObject({ status: 400 });
			expect(stripe_mock.customers.create).not.toHaveBeenCalled();
			expect(stripe_mock.subscriptions.create).not.toHaveBeenCalled();
			expect(stripe_mock.checkout.sessions.create).not.toHaveBeenCalled();
		});
	}
});

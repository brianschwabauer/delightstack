import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import RealStripe from 'stripe';
import type Stripe from 'stripe';
import { DelightError } from '@delightstack/utilities';
import { defineBillingConfig, type WebhookEventStore } from './billing.config.js';
import { handleWebhook, resetWebhookSecretCache } from './billing.webhook.js';

const { stripe_mock } = vi.hoisted(() => ({
	stripe_mock: {
		webhooks: { constructEvent: vi.fn(), constructEventAsync: vi.fn() },
		customers: { retrieve: vi.fn() },
		subscriptions: { list: vi.fn() },
		webhookEndpoints: { list: vi.fn(), create: vi.fn(), del: vi.fn() },
	},
}));

vi.mock('./billing.stripe', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./billing.stripe.js')>();
	return {
		...actual,
		getStripe: () => stripe_mock as unknown as Stripe,
	};
});

let event_counter = 0;

interface FakeStripeEvent {
	id: string;
	type: string;
	data: { object: Record<string, unknown> };
}

function makeStripeEvent(
	type: string,
	object: Record<string, unknown>,
	id?: string,
): FakeStripeEvent {
	return { id: id ?? `evt_${++event_counter}`, type, data: { object } };
}

function makeRequestEvent(signature: string | null = 'valid_sig'): RequestEvent {
	const headers: Record<string, string> = {};
	if (signature) headers['stripe-signature'] = signature;
	const request = new Request('https://app.test/api/billing/webhook', {
		method: 'POST',
		body: '{}',
		headers,
	});
	return {
		request,
		url: new URL('https://app.test/api/billing/webhook'),
	} as unknown as RequestEvent;
}

function makeConfig(overrides: Record<string, unknown> = {}) {
	return defineBillingConfig({
		secret_key: 'sk_test_webhook',
		publishable_key: 'pk_test_webhook',
		webhook_secret: 'whsec_test',
		app_url: 'https://app.test',
		...overrides,
	});
}

/** Makes constructEventAsync resolve the given event for 'valid_sig', reject otherwise */
function signEvent(stripe_event: FakeStripeEvent) {
	stripe_mock.webhooks.constructEventAsync.mockImplementation(
		async (_body: string, sig: string) => {
			if (sig !== 'valid_sig') throw new Error('Invalid signature');
			return stripe_event;
		},
	);
}

beforeEach(() => {
	stripe_mock.webhooks.constructEvent.mockReset();
	stripe_mock.webhooks.constructEventAsync.mockReset();
	// The sync variant cannot run on Workers' SubtleCrypto provider
	stripe_mock.webhooks.constructEvent.mockImplementation(() => {
		throw new Error('SubtleCryptoProvider cannot be used in a synchronous context.');
	});
	stripe_mock.customers.retrieve.mockReset();
	stripe_mock.subscriptions.list.mockReset();
	stripe_mock.webhookEndpoints.list.mockReset();
	stripe_mock.webhookEndpoints.create.mockReset();
	stripe_mock.webhookEndpoints.del.mockReset();
	resetWebhookSecretCache();

	// Sensible defaults
	stripe_mock.customers.retrieve.mockResolvedValue({
		id: 'cus_1',
		metadata: { org_id: 'org_1' },
	});
	stripe_mock.subscriptions.list.mockResolvedValue({
		data: [],
		has_more: false,
	});
});

describe('webhook signature handling', () => {
	it('rejects requests without a stripe-signature header', async () => {
		const config = makeConfig();
		await expect(handleWebhook(makeRequestEvent(null), config, {})).rejects.toThrow(
			DelightError,
		);
	});

	it('rejects requests with an invalid signature', async () => {
		const config = makeConfig();
		signEvent(makeStripeEvent('invoice.paid', {}));
		await expect(handleWebhook(makeRequestEvent('bad_sig'), config, {})).rejects.toThrow(
			'Invalid webhook signature',
		);
	});

	it('accepts requests with a valid signature', async () => {
		const config = makeConfig();
		signEvent(makeStripeEvent('some.unhandled.event', {}));
		const response = await handleWebhook(makeRequestEvent(), config, {});
		expect(response.status).toBe(200);
	});

	it('verifies with constructEventAsync and the SubtleCrypto provider, never the sync variant', async () => {
		const config = makeConfig();
		signEvent(makeStripeEvent('some.unhandled.event', {}));
		await handleWebhook(makeRequestEvent(), config, {});

		expect(stripe_mock.webhooks.constructEvent).not.toHaveBeenCalled();
		expect(stripe_mock.webhooks.constructEventAsync).toHaveBeenCalledWith(
			'{}',
			'valid_sig',
			'whsec_test',
			undefined,
			expect.any(RealStripe.createSubtleCryptoProvider().constructor),
		);
	});

	it('accepts a real Web Crypto signature and rejects a tampered body', async () => {
		const real = new RealStripe('sk_test_webhook');
		stripe_mock.webhooks.constructEventAsync.mockImplementation(
			(...args: Parameters<Stripe['webhooks']['constructEventAsync']>) =>
				real.webhooks.constructEventAsync(...args),
		);
		const payload = JSON.stringify({ id: 'evt_real', type: 'some.unhandled.event' });
		const header = await real.webhooks.generateTestHeaderStringAsync({
			payload,
			secret: 'whsec_test',
			cryptoProvider: RealStripe.createSubtleCryptoProvider(),
		});

		const signed = (body: string) =>
			({
				request: new Request('https://app.test/api/billing/webhook', {
					method: 'POST',
					body,
					headers: { 'stripe-signature': header },
				}),
				url: new URL('https://app.test/api/billing/webhook'),
			}) as unknown as RequestEvent;

		const response = await handleWebhook(signed(payload), makeConfig(), {});
		expect(response.status).toBe(200);

		await expect(
			handleWebhook(signed(payload.replace('evt_real', 'evt_fake')), makeConfig(), {}),
		).rejects.toThrow('Invalid webhook signature');
	});
});

describe('webhook idempotency', () => {
	it('does not double-apply a retried event (default store)', async () => {
		const onPaymentSuccess = vi.fn();
		const config = makeConfig({ hooks: { onPaymentSuccess } });
		const stripe_event = makeStripeEvent('invoice.paid', {
			id: 'in_1',
			customer: 'cus_1',
			amount_paid: 999,
			currency: 'usd',
		});
		signEvent(stripe_event);

		const first = await handleWebhook(makeRequestEvent(), config, {});
		const second = await handleWebhook(makeRequestEvent(), config, {});

		expect(first.status).toBe(200);
		expect(second.status).toBe(200);
		const second_body = (await second.json()) as { duplicate?: boolean };
		expect(second_body.duplicate).toBe(true);
		expect(onPaymentSuccess).toHaveBeenCalledTimes(1);
	});

	it('uses a custom webhook_event_store when provided', async () => {
		const seen = new Set<string>();
		const store: WebhookEventStore = {
			has: (id) => seen.has(id),
			add: (id) => {
				seen.add(id);
			},
		};
		const onPaymentSuccess = vi.fn();
		const config = makeConfig({
			hooks: { onPaymentSuccess },
			webhook_event_store: store,
		});
		const stripe_event = makeStripeEvent('invoice.paid', {
			id: 'in_2',
			customer: 'cus_1',
			amount_paid: 500,
			currency: 'usd',
		});
		signEvent(stripe_event);

		await handleWebhook(makeRequestEvent(), config, {});
		await handleWebhook(makeRequestEvent(), config, {});

		expect(onPaymentSuccess).toHaveBeenCalledTimes(1);
		expect(seen.has(stripe_event.id)).toBe(true);
	});

	it('does not mark a failed event as processed (Stripe can retry)', async () => {
		const seen = new Set<string>();
		const store: WebhookEventStore = {
			has: (id) => seen.has(id),
			add: (id) => {
				seen.add(id);
			},
		};
		const onPaymentSuccess = vi
			.fn()
			.mockRejectedValueOnce(new Error('transient failure'))
			.mockResolvedValueOnce(undefined);
		const config = makeConfig({
			hooks: { onPaymentSuccess },
			webhook_event_store: store,
		});
		const stripe_event = makeStripeEvent('invoice.paid', {
			id: 'in_3',
			customer: 'cus_1',
			amount_paid: 100,
			currency: 'usd',
		});
		signEvent(stripe_event);

		await expect(handleWebhook(makeRequestEvent(), config, {})).rejects.toThrow(
			'transient failure',
		);
		expect(seen.has(stripe_event.id)).toBe(false);

		// Retry succeeds and is then marked processed
		await handleWebhook(makeRequestEvent(), config, {});
		expect(onPaymentSuccess).toHaveBeenCalledTimes(2);
		expect(seen.has(stripe_event.id)).toBe(true);
	});
});

describe('subscription deletion', () => {
	it('fires onSubscriptionChange when a subscription is deleted with none remaining', async () => {
		const onSubscriptionChange = vi.fn();
		const config = makeConfig({ hooks: { onSubscriptionChange } });
		const stripe_event = makeStripeEvent('customer.subscription.deleted', {
			id: 'sub_gone',
			customer: 'cus_1',
		});
		signEvent(stripe_event);
		// No remaining subscriptions → syncSubscription returns null
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [],
			has_more: false,
		});

		const response = await handleWebhook(makeRequestEvent(), config, {});

		expect(response.status).toBe(200);
		expect(onSubscriptionChange).toHaveBeenCalledTimes(1);
		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				customer_id: 'cus_1',
				subscription_id: 'sub_gone',
				status: 'canceled',
				plan_id: null,
				entitlements: [],
			}),
		);
	});
});

describe('onSubscriptionChange when nothing in the priority list remains', () => {
	function listedSub(status: string, overrides: Record<string, unknown> = {}) {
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
			...overrides,
		};
	}

	const plan_config = {
		entitlements: ['premium', 'onboarded'],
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
	};

	for (const status of ['incomplete', 'unpaid', 'paused']) {
		it(`fires for a customer whose only subscription is ${status}`, async () => {
			const onSubscriptionChange = vi.fn();
			const config = makeConfig({ ...plan_config, hooks: { onSubscriptionChange } });
			const sub = listedSub(status);
			const stripe_event = makeStripeEvent('customer.subscription.updated', {
				...sub,
				customer: 'cus_1',
			});
			signEvent(stripe_event);
			stripe_mock.subscriptions.list.mockResolvedValue({ data: [sub], has_more: false });
			// premium (owned) + onboarded (app-owned) set before the webhook
			const auth = {
				updateOrg: vi.fn(),
				getOrg: vi.fn(async () => ({ plan: 0b11, json: null })),
			};

			const response = await handleWebhook(makeRequestEvent(), config, {
				getAuthServer: () => auth,
			});

			expect(response.status).toBe(200);
			expect(onSubscriptionChange).toHaveBeenCalledTimes(1);
			expect(onSubscriptionChange).toHaveBeenCalledWith(
				expect.objectContaining({
					customer_id: 'cus_1',
					subscription_id: sub.id,
					status,
					plan_id: null,
					entitlements: [],
					event_id: stripe_event.id,
				}),
			);
			// The grant is cleared; the app's onboarded bit stays
			expect(auth.updateOrg).toHaveBeenCalledWith(
				'org_1',
				expect.objectContaining({ plan: 0b10 }),
			);
		});
	}

	it('reports the newest subscription when several are outside the list', async () => {
		const onSubscriptionChange = vi.fn();
		const config = makeConfig({ ...plan_config, hooks: { onSubscriptionChange } });
		const older = listedSub('incomplete_expired', { id: 'sub_old', created: 1000 });
		const newer = listedSub('incomplete', { id: 'sub_new', created: 2000 });
		signEvent(
			makeStripeEvent('customer.subscription.created', { ...newer, customer: 'cus_1' }),
		);
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [older, newer],
			has_more: false,
		});

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({ subscription_id: 'sub_new', status: 'incomplete' }),
		);
	});

	it('falls back to the event payload while the list is still empty', async () => {
		const onSubscriptionChange = vi.fn();
		const config = makeConfig({ ...plan_config, hooks: { onSubscriptionChange } });
		signEvent(
			makeStripeEvent('customer.subscription.created', {
				...listedSub('incomplete', { id: 'sub_lagging' }),
				customer: 'cus_1',
			}),
		);

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				subscription_id: 'sub_lagging',
				status: 'incomplete',
				plan_id: null,
				entitlements: [],
			}),
		);
	});

	it('fires after a subscription checkout completes', async () => {
		const onSubscriptionChange = vi.fn();
		const config = makeConfig({ ...plan_config, hooks: { onSubscriptionChange } });
		const stripe_event = makeStripeEvent('checkout.session.completed', {
			id: 'cs_sub',
			mode: 'subscription',
			customer: 'cus_1',
			subscription: 'sub_active',
		});
		signEvent(stripe_event);
		stripe_mock.subscriptions.list.mockResolvedValue({
			data: [listedSub('active')],
			has_more: false,
		});

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onSubscriptionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				subscription_id: 'sub_active',
				status: 'active',
				plan_id: 'pro',
				entitlements: ['premium'],
				event_id: stripe_event.id,
			}),
		);
	});
});

describe('amounts stay integer cents', () => {
	it('passes integer cents to onPaymentSuccess and the broadcast', async () => {
		const onPaymentSuccess = vi.fn();
		const broadcast = vi.fn();
		const config = makeConfig({ hooks: { onPaymentSuccess } });
		const stripe_event = makeStripeEvent('invoice.paid', {
			id: 'in_cents',
			customer: 'cus_1',
			amount_paid: 1234,
			currency: 'usd',
		});
		signEvent(stripe_event);

		await handleWebhook(makeRequestEvent(), config, {
			getWebsocket: () => ({ broadcast }),
		});

		expect(onPaymentSuccess).toHaveBeenCalledWith(
			expect.objectContaining({ amount: 1234 }),
		);
		expect(broadcast).toHaveBeenCalledWith(
			expect.objectContaining({ amount: 1234, currency: 'usd' }),
		);
	});

	it('passes integer cents to onPaymentFailed', async () => {
		const onPaymentFailed = vi.fn();
		const config = makeConfig({ hooks: { onPaymentFailed } });
		const stripe_event = makeStripeEvent('invoice.payment_failed', {
			id: 'in_fail',
			customer: 'cus_1',
			amount_due: 567,
			currency: 'usd',
		});
		signEvent(stripe_event);

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onPaymentFailed).toHaveBeenCalledWith(
			expect.objectContaining({ amount: 567 }),
		);
	});
});

describe('webhook secret auto-registration', () => {
	it('only registers once when two cold-start webhooks arrive simultaneously', async () => {
		const config = makeConfig({ webhook_secret: undefined, dev: true });
		signEvent(makeStripeEvent('some.unhandled.event', {}));

		// Slow registration so both requests overlap
		stripe_mock.webhookEndpoints.list.mockImplementation(
			() =>
				new Promise((resolve) =>
					setTimeout(() => resolve({ data: [], has_more: false }), 20),
				),
		);
		stripe_mock.webhookEndpoints.create.mockResolvedValue({
			id: 'we_1',
			secret: 'whsec_auto',
		});

		const [a, b] = await Promise.all([
			handleWebhook(makeRequestEvent(), config, {}),
			handleWebhook(makeRequestEvent(), config, {}),
		]);

		expect(a.status).toBe(200);
		expect(b.status).toBe(200);
		expect(stripe_mock.webhookEndpoints.list).toHaveBeenCalledTimes(1);
		expect(stripe_mock.webhookEndpoints.create).toHaveBeenCalledTimes(1);
	});

	it('retries registration after a failure instead of caching it', async () => {
		const config = makeConfig({ webhook_secret: undefined, dev: true });
		signEvent(makeStripeEvent('some.unhandled.event', {}));

		stripe_mock.webhookEndpoints.list
			.mockRejectedValueOnce(new Error('stripe down'))
			.mockResolvedValueOnce({ data: [], has_more: false });
		stripe_mock.webhookEndpoints.create.mockResolvedValue({
			id: 'we_2',
			secret: 'whsec_auto2',
		});

		await expect(handleWebhook(makeRequestEvent(), config, {})).rejects.toThrow();
		const response = await handleWebhook(makeRequestEvent(), config, {});
		expect(response.status).toBe(200);
		expect(stripe_mock.webhookEndpoints.create).toHaveBeenCalledTimes(1);
	});

	it('fails with a configuration error outside dev mode and never auto-registers', async () => {
		const config = makeConfig({ webhook_secret: undefined, dev: false });
		signEvent(makeStripeEvent('some.unhandled.event', {}));

		const error = await handleWebhook(makeRequestEvent(), config, {}).catch(
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(DelightError);
		expect(error).toMatchObject({ status: 500, code: 'billing/webhook_secret_missing' });
		expect((error as DelightError).message).toContain('webhook_secret');
		expect(stripe_mock.webhookEndpoints.list).not.toHaveBeenCalled();
		expect(stripe_mock.webhookEndpoints.del).not.toHaveBeenCalled();
		expect(stripe_mock.webhookEndpoints.create).not.toHaveBeenCalled();
	});

	it('does not re-register (delete and recreate) once this isolate holds a secret', async () => {
		const config = makeConfig({ webhook_secret: undefined, dev: true });
		signEvent(makeStripeEvent('some.unhandled.event', {}));

		const endpoint = {
			id: 'we_dev',
			url: 'https://app.test/api/billing/webhook',
			status: 'enabled',
		};
		stripe_mock.webhookEndpoints.list.mockResolvedValue({ data: [], has_more: false });
		stripe_mock.webhookEndpoints.create.mockResolvedValue({
			...endpoint,
			secret: 'whsec_dev',
		});
		await handleWebhook(makeRequestEvent(), config, {});

		// The endpoint now exists in Stripe; later webhooks must keep using it
		stripe_mock.webhookEndpoints.list.mockResolvedValue({
			data: [endpoint],
			has_more: false,
		});
		await handleWebhook(makeRequestEvent(), config, {});
		await handleWebhook(makeRequestEvent(), config, {});

		expect(stripe_mock.webhookEndpoints.list).toHaveBeenCalledTimes(1);
		expect(stripe_mock.webhookEndpoints.create).toHaveBeenCalledTimes(1);
		expect(stripe_mock.webhookEndpoints.del).not.toHaveBeenCalled();
		expect(stripe_mock.webhooks.constructEventAsync).toHaveBeenLastCalledWith(
			'{}',
			'valid_sig',
			'whsec_dev',
			undefined,
			expect.anything(),
		);
	});

	it('does not call Stripe for an unsigned request in dev mode', async () => {
		const config = makeConfig({ webhook_secret: undefined, dev: true });

		await expect(handleWebhook(makeRequestEvent(null), config, {})).rejects.toThrow(
			'Missing Stripe signature',
		);
		expect(stripe_mock.webhookEndpoints.list).not.toHaveBeenCalled();
		expect(stripe_mock.webhookEndpoints.create).not.toHaveBeenCalled();
	});
});

describe('one-time purchases (checkout.session.completed, mode payment)', () => {
	it('fires onOneTimePurchase with the plan resolved from session metadata', async () => {
		const onOneTimePurchase = vi.fn();
		const config = makeConfig({
			plans: [
				{
					id: 'lifetime',
					name: 'Lifetime',
					lookup_key: 'lifetime_once',
					amount: 10000,
				},
			],
			hooks: { onOneTimePurchase },
		});
		const stripe_event = makeStripeEvent('checkout.session.completed', {
			id: 'cs_1',
			mode: 'payment',
			payment_status: 'paid',
			customer: 'cus_1',
			metadata: { plan_id: 'lifetime' },
			amount_total: 10000,
			currency: 'usd',
		});
		signEvent(stripe_event);

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onOneTimePurchase).toHaveBeenCalledWith(
			expect.objectContaining({
				customer_id: 'cus_1',
				org_id: 'org_1',
				plan_id: 'lifetime',
				amount: 10000,
				currency: 'usd',
				checkout_session_id: 'cs_1',
				event_id: stripe_event.id,
			}),
		);
	});

	it('waits for a delayed payment to clear before granting', async () => {
		const onOneTimePurchase = vi.fn();
		const config = makeConfig({
			plans: [
				{ id: 'lifetime', name: 'Lifetime', lookup_key: 'lifetime_once', amount: 10000 },
			],
			hooks: { onOneTimePurchase },
		});
		const session = {
			id: 'cs_ach',
			mode: 'payment',
			customer: 'cus_1',
			metadata: { plan_id: 'lifetime' },
			amount_total: 10000,
			currency: 'usd',
		};
		// A bank debit completes checkout before the money arrives.
		signEvent(
			makeStripeEvent('checkout.session.completed', {
				...session,
				payment_status: 'unpaid',
			}),
		);
		await handleWebhook(makeRequestEvent(), config, {});
		expect(onOneTimePurchase).not.toHaveBeenCalled();

		// Stripe never sends a success event for a failed debit.
		signEvent(
			makeStripeEvent('checkout.session.async_payment_succeeded', {
				...session,
				payment_status: 'paid',
			}),
		);
		await handleWebhook(makeRequestEvent(), config, {});
		expect(onOneTimePurchase).toHaveBeenCalledOnce();
		expect(onOneTimePurchase).toHaveBeenCalledWith(
			expect.objectContaining({ plan_id: 'lifetime', checkout_session_id: 'cs_ach' }),
		);
	});

	it('passes the webhook event id to payment hooks for app-side idempotency', async () => {
		const onPaymentSuccess = vi.fn();
		const config = makeConfig({ hooks: { onPaymentSuccess } });
		const stripe_event = makeStripeEvent('invoice.paid', {
			id: 'in_evt',
			customer: 'cus_1',
			amount_paid: 500,
			currency: 'usd',
		});
		signEvent(stripe_event);

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onPaymentSuccess).toHaveBeenCalledWith(
			expect.objectContaining({ invoice_id: 'in_evt', event_id: stripe_event.id }),
		);
	});

	it('ignores payment sessions with unknown or missing plan metadata', async () => {
		const onOneTimePurchase = vi.fn();
		const config = makeConfig({
			plans: [
				{
					id: 'lifetime',
					name: 'Lifetime',
					lookup_key: 'lifetime_once',
					amount: 10000,
				},
			],
			hooks: { onOneTimePurchase },
		});
		const stripe_event = makeStripeEvent('checkout.session.completed', {
			id: 'cs_2',
			mode: 'payment',
			customer: 'cus_1',
			metadata: {},
		});
		signEvent(stripe_event);

		await handleWebhook(makeRequestEvent(), config, {});

		expect(onOneTimePurchase).not.toHaveBeenCalled();
	});
});

describe('default-store warning', () => {
	it('warns once when grant hooks run against the in-memory default store', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const onPaymentSuccess = vi.fn();
			const config = makeConfig({ hooks: { onPaymentSuccess } });
			signEvent(
				makeStripeEvent('invoice.paid', {
					id: 'in_warn',
					customer: 'cus_1',
					amount_paid: 100,
					currency: 'usd',
				}),
			);

			await handleWebhook(makeRequestEvent(), config, {});
			await handleWebhook(makeRequestEvent(), config, {});

			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0][0])).toContain('webhook_event_store');
		} finally {
			warn.mockRestore();
		}
	});

	it('does not warn with a durable store, or without grant hooks', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// Durable store provided
			const seen = new Set<string>();
			const store: WebhookEventStore = {
				has: (id) => seen.has(id),
				add: (id) => {
					seen.add(id);
				},
			};
			const config = makeConfig({
				hooks: { onPaymentSuccess: vi.fn() },
				webhook_event_store: store,
			});
			signEvent(
				makeStripeEvent('invoice.paid', {
					id: 'in_warn2',
					customer: 'cus_1',
					amount_paid: 100,
					currency: 'usd',
				}),
			);
			await handleWebhook(makeRequestEvent(), config, {});

			// No grant-shaped hooks configured
			const config2 = makeConfig();
			signEvent(
				makeStripeEvent('invoice.paid', {
					id: 'in_warn3',
					customer: 'cus_1',
					amount_paid: 100,
					currency: 'usd',
				}),
			);
			await handleWebhook(makeRequestEvent(), config2, {});

			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});
});

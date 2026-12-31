import { beforeEach, describe, expect, it, vi } from 'vitest';

const stripe_mock = vi.hoisted(() => ({
	products: { search: vi.fn(), create: vi.fn(), update: vi.fn() },
	prices: { list: vi.fn(), create: vi.fn() },
}));

vi.mock('stripe', () => {
	class FakeStripe {
		static createFetchHttpClient = () => ({});
		static errors = { StripeError: class extends Error {} };
		constructor() {
			return stripe_mock;
		}
	}
	return { default: FakeStripe };
});

describe('syncProducts', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		stripe_mock.prices.list.mockResolvedValue({
			data: [{ unit_amount: 1900 }],
		});
	});

	async function sync(existing: { id: string }[], tax_code?: string) {
		const { defineBillingConfig } = await import('./billing.config.js');
		const { syncProducts } = await import('./billing.products.js');
		stripe_mock.products.search.mockResolvedValue({ data: existing });
		stripe_mock.products.create.mockResolvedValue({ id: 'prod_new' });
		await syncProducts(
			defineBillingConfig({
				secret_key: 'sk_test_products',
				publishable_key: 'pk_test_products',
				plans: [
					{
						id: 'pass',
						name: 'Pass',
						lookup_key: 'pass',
						amount: 1900,
						tax_code,
					},
				],
			}),
		);
	}

	it('writes a plan tax code to a new product and to one that exists', async () => {
		await sync([], 'txcd_10103100');
		expect(stripe_mock.products.create.mock.calls[0]![0]).toMatchObject({
			tax_code: 'txcd_10103100',
		});
		vi.resetModules();
		await sync([{ id: 'prod_1' }], 'txcd_10103100');
		expect(stripe_mock.products.update.mock.calls[0]).toMatchObject([
			'prod_1',
			{ tax_code: 'txcd_10103100' },
		]);
	});

	it('leaves the tax code set in the Dashboard alone when the plan names none', async () => {
		await sync([{ id: 'prod_1' }]);
		expect(stripe_mock.products.update.mock.calls[0]![1]).not.toHaveProperty('tax_code');
	});
});

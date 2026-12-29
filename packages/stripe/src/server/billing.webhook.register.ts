import type Stripe from 'stripe';
import type { ResolvedBillingConfig } from './billing.config.js';
import { DelightError } from '@delightstack/utilities';
import { getStripe, stripeCall } from './billing.stripe.js';

/** Webhook events the billing system needs to listen to */
const REQUIRED_EVENTS: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
	'customer.subscription.created',
	'customer.subscription.updated',
	'customer.subscription.deleted',
	'invoice.paid',
	'invoice.payment_failed',
	'invoice.finalized',
	'checkout.session.completed',
	'checkout.session.async_payment_succeeded',
	'customer.created',
	'customer.updated',
	'payment_method.attached',
	'payment_method.detached',
];

/**
 * Ensures a webhook endpoint is registered in Stripe for this app.
 * Called automatically on the first webhook request in dev mode when
 * webhook_secret is not provided (never outside dev mode).
 *
 * Deletes any existing webhook with the same URL and creates a fresh one. Called
 * directly outside dev mode, it throws `billing/webhook_secret_missing` when an
 * endpoint with this URL already exists, since that endpoint's secret cannot be
 * read back from Stripe.
 *
 * Returns the webhook signing secret.
 */
export async function ensureWebhookRegistered(
	config: ResolvedBillingConfig,
	app_url: string,
): Promise<string> {
	const stripe = getStripe(config);
	const webhook_url = `${app_url}${config.base_path}/webhook`;

	// Check for existing webhook with this URL
	const existing = await stripeCall(() => stripe.webhookEndpoints.list({ limit: 100 }));

	const match = existing.data.find(
		(wh) => wh.url === webhook_url && wh.status === 'enabled',
	);

	if (match) {
		if (config.dev) {
			// In dev mode, delete and recreate to get a fresh secret
			await stripeCall(() => stripe.webhookEndpoints.del(match.id));
		} else {
			// In production, the secret of an existing webhook can't be read back
			// from Stripe — fail loudly with a clear setup error instead of an
			// opaque "Webhook secret not configured" 500 later on
			throw new DelightError({
				message:
					'A Stripe webhook endpoint already exists for this app but webhook_secret is not configured. ' +
					'Set webhook_secret in your billing config (from the Stripe dashboard) for production use.',
				status: 500,
				code: 'billing/webhook_secret_missing',
			});
		}
	}

	// Create new webhook endpoint
	const webhook = await stripeCall(() =>
		stripe.webhookEndpoints.create({
			url: webhook_url,
			enabled_events: REQUIRED_EVENTS,
			description: '@delightstack/stripe auto-registered webhook',
			metadata: { delightstack: 'true' },
		}),
	);

	return webhook.secret!;
}

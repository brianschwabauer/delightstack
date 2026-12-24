import { describe, it, expect, vi, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { DelightError, SERVER_ERROR_MESSAGE } from '@delightstack/utilities';
import { createBillingHandle } from './billing.handler.js';

// What the billing routes answer when something goes wrong: a failure of the server
// never sends its own text, a mistake of the caller keeps its message.

async function send(options: {
	method?: string;
	path: string;
	body?: string;
	headers?: Record<string, string>;
	authorize?: () => boolean;
}) {
	const handle = createBillingHandle({
		config: {
			secret_key: 'sk_test_handler',
			publishable_key: 'pk_test_handler',
			authorize: options.authorize,
		},
	});
	const url = `https://app.test/api/billing${options.path}`;
	const event = {
		url: new URL(url),
		request: new Request(url, {
			method: options.method ?? 'GET',
			body: options.body,
			headers: options.headers,
		}),
		locals: { session: {}, user: { id: 'user_1' } },
	} as unknown as RequestEvent;
	const response = await handle({ event, resolve: () => new Response() } as never);
	return { status: response.status, body: (await response.json()) as unknown };
}

afterEach(() => vi.restoreAllMocks());

describe('createBillingHandle — errors', () => {
	it("logs a server failure and doesn't send its text", async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new Error('connect ECONNREFUSED 10.0.0.4:5432');
		const result = await send({
			path: '/config',
			authorize: () => {
				throw failure;
			},
		});
		expect(result).toEqual({
			status: 500,
			body: { status: 500, message: SERVER_ERROR_MESSAGE },
		});
		expect(log).toHaveBeenCalledWith('[@delightstack/stripe]', failure);
	});

	it('keeps the code of a webhook failure, without the setup advice', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const result = await send({
			method: 'POST',
			path: '/webhook',
			body: '{}',
			headers: { 'stripe-signature': 't=1,v1=x' },
		});
		expect(result.body).toEqual({
			status: 500,
			code: 'billing/webhook_secret_missing',
			message: SERVER_ERROR_MESSAGE,
		});
		expect(log.mock.calls[0][1]).toBeInstanceOf(DelightError);
		expect(String(log.mock.calls[0][1])).toContain('webhook_secret is not configured');
	});

	it("keeps the message of the caller's mistake", async () => {
		expect(await send({ path: '/config', authorize: () => false })).toEqual({
			status: 403,
			body: { status: 403, message: 'You do not have permission to manage billing' },
		});
	});

	it.each([
		['{"plan_id":', "The request couldn't be read."],
		['null', 'Request body must be a JSON object'],
	])('answers a 400 for the body %j', async (body, message) => {
		const result = await send({ method: 'POST', path: '/checkout', body });
		expect(result).toMatchObject({ status: 400, body: { message } });
	});
});

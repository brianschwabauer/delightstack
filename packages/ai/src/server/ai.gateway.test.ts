import { describe, it, expect, vi } from 'vitest';
import { DelightError } from '@delightstack/utilities';
import { createAiGateway } from './ai.gateway.js';

const MESSAGES = [{ role: 'user' as const, content: 'hi' }];

describe('Workers AI complete()', () => {
	it('maps usage and legacy tool calls from the binding response', async () => {
		const run = vi.fn(async () => ({
			response: '',
			tool_calls: [{ name: 'lookup', arguments: { id: 7 } }],
			usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
		}));
		const gateway = createAiGateway({ ai: { run } as unknown as Ai });

		const result = await gateway.complete({ messages: MESSAGES, model: '@cf/meta/x' });

		expect(result.usage).toEqual({
			prompt_tokens: 12,
			completion_tokens: 3,
			total_tokens: 15,
		});
		expect(result.finish_reason).toBe('tool_calls');
		expect(result.tool_calls).toEqual([
			{
				id: 'call_0',
				type: 'function',
				function: { name: 'lookup', arguments: '{"id":7}' },
			},
		]);
	});

	it('reads OpenAI-shaped responses and their finish_reason', async () => {
		const run = vi.fn(async () => ({
			choices: [{ message: { content: 'cut' }, finish_reason: 'length' }],
			usage: { prompt_tokens: 1, completion_tokens: 2 },
		}));
		const gateway = createAiGateway({ ai: { run } as unknown as Ai });

		const result = await gateway.complete({ messages: MESSAGES, model: '@cf/qwen/x' });

		expect(result.content).toBe('cut');
		expect(result.finish_reason).toBe('length');
		expect(result.usage.total_tokens).toBe(3);
	});

	it('passes the caller signal to the binding', async () => {
		const run = vi.fn(async () => ({ response: 'ok' }));
		const gateway = createAiGateway({ ai: { run } as unknown as Ai });
		const controller = new AbortController();

		await gateway.complete({
			messages: MESSAGES,
			model: '@cf/meta/x',
			signal: controller.signal,
		});

		expect(run).toHaveBeenCalledWith('@cf/meta/x', expect.anything(), {
			signal: controller.signal,
		});
	});
});

describe('stream() cancellation', () => {
	it("the caller's signal reaches the Workers AI request and ends the stream", async () => {
		let received_signal: AbortSignal | undefined;
		const body = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(new TextEncoder().encode('data: {"response":"a"}\n\n'));
			},
		});
		const run = vi.fn(
			async (_model: string, _input: unknown, options: { signal: AbortSignal }) => {
				received_signal = options.signal;
				return body;
			},
		);
		const gateway = createAiGateway({ ai: { run } as unknown as Ai });
		const caller = new AbortController();

		const stream = gateway.stream({
			messages: MESSAGES,
			model: '@cf/meta/x',
			signal: caller.signal,
		});
		const first = await stream.next();
		expect(first.value).toMatchObject({ delta: 'a' });

		caller.abort();
		expect(received_signal?.aborted).toBe(true);
		await expect(stream.next()).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' });
	});

	it('abort() cancels a gateway read that is waiting on the provider', async () => {
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			cancel() {
				cancelled = true;
			},
		});
		const gateway = createAiGateway({
			ai: {
				gateway: () => ({ run: async () => new Response(body) }),
			} as unknown as Ai,
			gateway: 'gw',
		});

		const stream = gateway.stream({ messages: MESSAGES, model: 'openai/gpt-4o' });
		const pending = stream.next();
		await new Promise((resolve) => setTimeout(resolve, 0));
		stream.abort();

		await expect(pending).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' });
		expect(cancelled).toBe(true);
	});
});

describe('provider errors', () => {
	function failingGateway(status: number, body: string) {
		return createAiGateway({
			ai: {
				gateway: () => ({ run: async () => new Response(body, { status }) }),
			} as unknown as Ai,
			gateway: 'gw',
		});
	}

	it('a provider 401 becomes a 502 PROVIDER_ERROR without the body', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const body = 'Invalid API key sk-live-123 for account acme-billing-42';
		const error = await failingGateway(401, body)
			.complete({ messages: MESSAGES, model: 'openai/gpt-4o' })
			.then(
				() => {
					throw new Error('expected a provider error');
				},
				(e: unknown) => e as DelightError,
			);

		expect(error).toBeInstanceOf(DelightError);
		expect(error).toMatchObject({ status: 502, code: 'PROVIDER_ERROR' });
		expect(error.message).not.toContain('acme');
		const serialized = JSON.stringify(error.toJSON()) + (await error.toResponse().text());
		expect(serialized).not.toContain('acme');
		expect(serialized).not.toContain('401');
		expect(log).toHaveBeenCalledWith(expect.stringContaining(body));
		log.mockRestore();
	});

	it('maps 429 to RATE_LIMITED and 404 to MODEL_NOT_FOUND, streaming too', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(
			failingGateway(429, 'slow down, org acme').complete({
				messages: MESSAGES,
				model: 'openai/gpt-4o',
			}),
		).rejects.toMatchObject({
			status: 429,
			code: 'RATE_LIMITED',
			message: expect.not.stringContaining('acme'),
		});
		await expect(
			failingGateway(404, 'no such model for org acme')
				.stream({ messages: MESSAGES, model: 'openai/gpt-5' })
				.next(),
		).rejects.toMatchObject({
			status: 404,
			code: 'MODEL_NOT_FOUND',
			message: expect.not.stringContaining('acme'),
		});
		log.mockRestore();
	});

	it('an embed 401 becomes a 502 PROVIDER_ERROR without the body', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const body = 'Invalid API key sk-live-123 for account acme-billing-42';
		const error = await failingGateway(401, body)
			.embed({ input: 'hi', model: 'openai/text-embedding-3-small' })
			.then(
				() => {
					throw new Error('expected a provider error');
				},
				(e: unknown) => e as DelightError,
			);

		expect(error).toBeInstanceOf(DelightError);
		expect(error).toMatchObject({ status: 502, code: 'PROVIDER_ERROR' });
		const serialized = JSON.stringify(error.toJSON()) + (await error.toResponse().text());
		expect(serialized).not.toContain('acme');
		expect(serialized).not.toContain('401');
		expect(log).toHaveBeenCalledWith(expect.stringContaining(body));
		log.mockRestore();
	});
});

describe('Workers AI errors', () => {
	function throwingGateway() {
		const run = vi.fn(async () => {
			throw new Error('account 123 quota: secret detail');
		});
		return createAiGateway({ ai: { run } as unknown as Ai });
	}

	it('complete() and embed() replace the thrown text with a fixed message', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const expected = {
			status: 502,
			code: 'PROVIDER_ERROR',
			message: 'The AI provider returned an error',
		};
		await expect(
			throwingGateway().complete({ messages: MESSAGES, model: '@cf/meta/x' }),
		).rejects.toMatchObject(expected);
		await expect(throwingGateway().embed({ input: 'hi' })).rejects.toMatchObject(
			expected,
		);
		await expect(
			throwingGateway().stream({ messages: MESSAGES, model: '@cf/meta/x' }).next(),
		).rejects.toMatchObject(expected);
		expect(log).toHaveBeenCalledTimes(3);
		log.mockRestore();
	});

	it('an aborted call stays an abort', async () => {
		const controller = new AbortController();
		const run = vi.fn(async () => {
			controller.abort();
			throw new DOMException('aborted', 'AbortError');
		});
		const gateway = createAiGateway({ ai: { run } as unknown as Ai });
		await expect(
			gateway.complete({
				messages: MESSAGES,
				model: '@cf/meta/x',
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' });
	});
});

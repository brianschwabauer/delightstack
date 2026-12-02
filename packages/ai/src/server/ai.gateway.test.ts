import { describe, it, expect, vi } from 'vitest';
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

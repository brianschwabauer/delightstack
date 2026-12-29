import { describe, it, expect, vi } from 'vitest';
import type { WebsocketMessage } from '@delightstack/websocket/types';
import { aiProcessing } from './ai.server.js';
import { createAiHandle } from './ai.handler.js';
import type { AiStreamChunkMessage } from '../types/message.type.js';

/** A provider SSE body the test feeds by hand, recording whether it was cancelled */
function controllableBody() {
	const encoder = new TextEncoder();
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const state = { cancelled: false };
	const body = new ReadableStream<Uint8Array>({
		start(c) {
			controller = c;
		},
		cancel() {
			state.cancelled = true;
		},
	});
	return {
		body,
		state,
		send(delta: string) {
			const event = { choices: [{ delta: { content: delta } }] };
			controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
		},
		finish() {
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		},
	};
}

function setup() {
	const provider = controllableBody();
	const broadcasts: WebsocketMessage[] = [];
	const direct: { user_id: string; message: WebsocketMessage }[] = [];
	const ws = {
		broadcast: (message: WebsocketMessage) => void broadcasts.push(message),
		sendToUser: (user_id: string, message: WebsocketMessage) =>
			void direct.push({ user_id, message }),
	};
	const binding = {
		gateway: () => ({
			run: async () => new Response(provider.body),
		}),
	};
	const ai = aiProcessing({} as unknown as Parameters<typeof aiProcessing>[0], {
		ai: () => binding as unknown as Ai,
		gateway: 'gw',
		ws: () => ws,
	});
	return { ai, provider, broadcasts, direct };
}

/** Let the background stream loop run */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const MESSAGES = [{ role: 'user' as const, content: 'hi' }];

describe('stream ownership', () => {
	it('only the user who started a stream may resume or cancel it', async () => {
		const { ai, provider } = setup();
		const { stream_id } = await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
			user_id: 'owner',
		});
		provider.send('Hello');
		await tick();

		expect(() => ai.resumeStream(stream_id, 0, 'intruder')).toThrow(
			expect.objectContaining({ status: 403 }),
		);
		expect(() => ai.resumeStream(stream_id, 0, null)).toThrow(
			expect.objectContaining({ status: 403 }),
		);
		expect(() => ai.cancelStream(stream_id, 'intruder')).toThrow(
			expect.objectContaining({ status: 403 }),
		);
		expect(provider.state.cancelled).toBe(false);

		expect(ai.resumeStream(stream_id, 0, 'owner')?.delta).toBe('Hello');
		ai.cancelStream(stream_id, 'owner');
		await tick();
		expect(provider.state.cancelled).toBe(true);
	});

	it('server-side calls without a user id stay trusted', async () => {
		const { ai, provider } = setup();
		const { stream_id } = await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
			user_id: 'owner',
		});
		ai.cancelStream(stream_id);
		await vi.waitFor(() => expect(provider.state.cancelled).toBe(true));
	});
});

describe('who receives a stream', () => {
	it("sends a user's stream to that user's connections only", async () => {
		const { ai, provider, broadcasts, direct } = setup();
		await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
			user_id: 'owner',
		});
		provider.send('secret');
		provider.finish();
		await vi.waitFor(() => expect(direct.at(-1)?.message).toMatchObject({ done: true }));
		expect(broadcasts).toEqual([]);
		expect(direct.every((entry) => entry.user_id === 'owner')).toBe(true);
		const text = direct
			.map(({ message }) => (message as unknown as AiStreamChunkMessage).delta)
			.join('');
		expect(text).toBe('secret');
	});
});

describe('cancelStream', () => {
	it('cancels the provider stream and stops broadcasting at once', async () => {
		const { ai, provider, broadcasts } = setup();
		const { stream_id } = await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
		});
		provider.send('one ');
		await tick();
		expect(broadcasts).toHaveLength(1);

		ai.cancelStream(stream_id);
		await tick();
		expect(provider.state.cancelled).toBe(true);
		try {
			provider.send('two');
		} catch {
			// The cancelled stream refuses more data, which is the point
		}
		await tick();

		// Only the final "done" marker follows the cancel
		expect(broadcasts).toHaveLength(2);
		expect(broadcasts[1]).toMatchObject({
			event: 'ai:stream:chunk',
			stream_id,
			delta: '',
			offset: 4,
			done: true,
		});
	});

	it('a stream that is not cancelled runs to completion', async () => {
		const { ai, provider, broadcasts } = setup();
		await ai.streamToClient({ messages: MESSAGES, model: 'openai/gpt-4o' });
		provider.send('a');
		provider.send('b');
		provider.finish();
		await vi.waitFor(() => expect(broadcasts.at(-1)).toMatchObject({ done: true }));
		expect(broadcasts.at(-1)).toMatchObject({ finish_reason: 'stop' });
		const text = (broadcasts as unknown as AiStreamChunkMessage[])
			.map((m) => m.delta)
			.join('');
		expect(text).toBe('ab');
	});
});

describe('resume over HTTP', () => {
	it('the /resume route replays a live stream from the offset', async () => {
		const { ai, provider } = setup();
		const { stream_id } = await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
			user_id: 'owner',
		});
		provider.send('Hello ');
		provider.send('world');
		await vi.waitFor(() =>
			expect(ai.resumeStream(stream_id, 0)?.delta).toBe('Hello world'),
		);

		const handle = createAiHandle({ getAi: () => ai, models: ['openai/gpt-4o'] });
		const url = 'http://localhost/api/ai/resume';
		const res = await handle({
			event: {
				url: new URL(url),
				request: new Request(url, {
					method: 'POST',
					body: JSON.stringify({ stream_id, last_offset: 6 }),
				}),
				locals: { session: { uid: 'owner' } },
			},
			resolve: () => new Response('passthrough'),
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			event: 'ai:stream:chunk',
			stream_id,
			delta: 'world',
			offset: 6,
			done: false,
		});
	});
});

describe('chunk offsets', () => {
	it('each chunk carries where its delta starts in the text', async () => {
		const { ai, provider, broadcasts } = setup();
		await ai.streamToClient({ messages: MESSAGES, model: 'openai/gpt-4o' });
		provider.send('Hello ');
		provider.send('world');
		provider.finish();
		await vi.waitFor(() => expect(broadcasts.at(-1)).toMatchObject({ done: true }));

		const chunks = broadcasts as unknown as AiStreamChunkMessage[];
		expect(chunks.map((m) => [m.delta, m.offset])).toEqual([
			['Hello ', 0],
			['world', 6],
			['', 11],
		]);
	});

	it('a resume of a finished stream with nothing missed points at the end', async () => {
		const { ai, provider } = setup();
		const { stream_id } = await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
		});
		provider.send('ab');
		provider.finish();
		await vi.waitFor(() => expect(ai.resumeStream(stream_id, 2)).not.toBeNull());
		expect(ai.resumeStream(stream_id, 2)).toEqual({
			event: 'ai:stream:chunk',
			stream_id,
			delta: '',
			offset: 2,
			done: true,
		});
	});
});

describe('provider errors on a stream', () => {
	it('the error event carries the fixed message, not the provider body', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const broadcasts: WebsocketMessage[] = [];
		const ai = aiProcessing({} as unknown as Parameters<typeof aiProcessing>[0], {
			ai: () =>
				({
					gateway: () => ({
						run: async () =>
							new Response('Invalid API key for account acme-billing-42', {
								status: 401,
							}),
					}),
				}) as unknown as Ai,
			gateway: 'gw',
			ws: () => ({
				broadcast: (message: WebsocketMessage) => void broadcasts.push(message),
				sendToUser: () => {},
			}),
		});

		await ai.streamToClient({ messages: MESSAGES, model: 'openai/gpt-4o' });
		await vi.waitFor(() => expect(broadcasts).toHaveLength(1));

		expect(broadcasts[0]).toEqual({
			event: 'ai:stream:error',
			stream_id: expect.any(String),
			message: 'The AI provider returned an error',
			code: 'PROVIDER_ERROR',
		});
		expect(log).toHaveBeenCalledWith(expect.stringContaining('acme-billing-42'));
		log.mockRestore();
	});

	it('a Workers AI model that throws mid-stream sends the fixed message', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const broadcasts: WebsocketMessage[] = [];
		const body = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(new TextEncoder().encode('data: {"response":"a"}\n\n'));
			},
			pull() {
				throw new Error('account 123 quota: secret detail');
			},
		});
		const ai = aiProcessing({} as unknown as Parameters<typeof aiProcessing>[0], {
			ai: () => ({ run: async () => body }) as unknown as Ai,
			ws: () => ({
				broadcast: (message: WebsocketMessage) => void broadcasts.push(message),
				sendToUser: () => {},
			}),
		});

		await ai.streamToClient({ messages: MESSAGES, model: '@cf/meta/x' });
		await vi.waitFor(() =>
			expect(broadcasts.at(-1)).toMatchObject({ event: 'ai:stream:error' }),
		);

		expect(broadcasts.at(-1)).toEqual({
			event: 'ai:stream:error',
			stream_id: expect.any(String),
			message: 'The stream was interrupted',
			code: 'STREAM_INTERRUPTED',
		});
		expect(JSON.stringify(broadcasts)).not.toContain('secret');
		expect(log).toHaveBeenCalledWith(expect.any(String), expect.any(Error));
		log.mockRestore();
	});

	it('a Workers AI model that refuses to start sends the fixed message', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const broadcasts: WebsocketMessage[] = [];
		const ai = aiProcessing({} as unknown as Parameters<typeof aiProcessing>[0], {
			ai: () =>
				({
					run: async () => {
						throw new Error('account 123 quota: secret detail');
					},
				}) as unknown as Ai,
			ws: () => ({
				broadcast: (message: WebsocketMessage) => void broadcasts.push(message),
				sendToUser: () => {},
			}),
		});

		await ai.streamToClient({ messages: MESSAGES, model: '@cf/meta/x' });
		await vi.waitFor(() => expect(broadcasts).toHaveLength(1));

		expect(broadcasts[0]).toEqual({
			event: 'ai:stream:error',
			stream_id: expect.any(String),
			message: 'The AI provider returned an error',
			code: 'PROVIDER_ERROR',
		});
		log.mockRestore();
	});
});

describe('Workers AI errors over /complete', () => {
	it('a model that throws answers with the fixed message', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const ai = aiProcessing({} as unknown as Parameters<typeof aiProcessing>[0], {
			ai: () =>
				({
					run: async () => {
						throw new Error('account 123 quota: secret detail');
					},
				}) as unknown as Ai,
		});
		const handle = createAiHandle({ getAi: () => ai, models: ['@cf/meta/x'] });
		const url = 'http://localhost/api/ai/complete';
		const res = await handle({
			event: {
				url: new URL(url),
				request: new Request(url, {
					method: 'POST',
					body: JSON.stringify({ messages: MESSAGES, model: '@cf/meta/x' }),
				}),
				locals: { session: { uid: 'owner' } },
			},
			resolve: () => new Response('passthrough'),
		});

		expect(res.status).toBe(502);
		const text = await res.text();
		expect(text).not.toContain('secret');
		expect(JSON.parse(text)).toMatchObject({
			message: 'The AI provider returned an error',
			code: 'PROVIDER_ERROR',
		});
		log.mockRestore();
	});
});

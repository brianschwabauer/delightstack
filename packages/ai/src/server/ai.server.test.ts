import { describe, it, expect, vi } from 'vitest';
import type { WebsocketMessage } from '@delightstack/websocket/types';
import { aiProcessing, createAiMessageHandler } from './ai.server.js';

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

	it('the WebSocket handler answers a non-owner with a 403 error', async () => {
		const { ai, provider } = setup();
		const { stream_id } = await ai.streamToClient({
			messages: MESSAGES,
			model: 'openai/gpt-4o',
			user_id: 'owner',
		});
		const handler = createAiMessageHandler(ai);

		const resume = handler(
			{ event: 'ai:stream:resume', stream_id, last_offset: 0 },
			{ meta: { user_id: 'intruder' } },
		);
		expect(resume?.reply).toMatchObject({ event: 'error', status: 403 });

		// No session means no user: refused too
		const cancel = handler({ event: 'ai:stream:cancel', stream_id });
		expect(cancel?.reply).toMatchObject({ event: 'error', status: 403 });
		await tick();
		expect(provider.state.cancelled).toBe(false);

		const own = handler(
			{ event: 'ai:stream:cancel', stream_id },
			{ meta: { user_id: 'owner' } },
		);
		expect(own).toEqual({ handled: true });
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
		expect(direct.at(-1)?.message).toMatchObject({ accumulated: 'secret' });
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
			done: true,
			accumulated: 'one ',
		});
	});

	it('a stream that is not cancelled runs to completion', async () => {
		const { ai, provider, broadcasts } = setup();
		await ai.streamToClient({ messages: MESSAGES, model: 'openai/gpt-4o' });
		provider.send('a');
		provider.send('b');
		provider.finish();
		await vi.waitFor(() => expect(broadcasts.at(-1)).toMatchObject({ done: true }));
		expect(broadcasts.at(-1)).toMatchObject({ accumulated: 'ab', finish_reason: 'stop' });
	});
});

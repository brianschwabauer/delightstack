import { describe, it, expect, vi, afterEach } from 'vitest';
import type { WebsocketClient } from '@delightstack/websocket/client';
import { AiClient } from './ai.client.svelte.js';

type Listener = (message: Record<string, unknown>) => void;

function createWs() {
	const listeners = new Map<string, Set<Listener>>();
	return {
		emit(message: Record<string, unknown> & { event: string }) {
			for (const listener of listeners.get(message.event) ?? []) listener(message);
		},
		ws: {
			on(event: string, listener: Listener) {
				if (!listeners.has(event)) listeners.set(event, new Set());
				listeners.get(event)!.add(listener);
				return () => listeners.get(event)!.delete(listener);
			},
			send: vi.fn(),
		} as unknown as WebsocketClient,
	};
}

/** A /stream response the test releases by hand */
function deferredStreamResponse() {
	let release!: (stream_id: string) => void;
	const response = new Promise<Response>((resolve) => {
		release = (stream_id) => resolve(Response.json({ stream_id }));
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(() => response),
	);
	return { release };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const OPTIONS = { messages: [{ role: 'user' as const, content: 'hi' }], model: 'm' };

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('ChatStream before stream_id is known', () => {
	it('replays chunks that arrived early and drops other streams', async () => {
		const { ws, emit } = createWs();
		const { release } = deferredStreamResponse();
		const stream = new AiClient({ ws }).chat(OPTIONS);

		emit({ event: 'ai:stream:chunk', stream_id: 'mine', delta: 'Hel', done: false });
		emit({ event: 'ai:stream:chunk', stream_id: 'other', delta: 'NOPE', done: false });
		emit({ event: 'ai:stream:chunk', stream_id: 'mine', delta: 'lo', done: false });
		expect(stream.content).toBe('');

		release('mine');
		await flush();

		expect(stream.stream_id).toBe('mine');
		expect(stream.content).toBe('Hello');
		expect(stream.streaming).toBe(true);

		emit({ event: 'ai:stream:chunk', stream_id: 'mine', delta: '!', done: false });
		expect(stream.content).toBe('Hello!');
	});

	it('an early done chunk still resolves finished and clears streaming', async () => {
		const { ws, emit } = createWs();
		const { release } = deferredStreamResponse();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		let finished = false;
		void stream.finished.then(() => (finished = true));

		emit({ event: 'ai:stream:chunk', stream_id: 'quick', delta: 'Hi', done: false });
		emit({
			event: 'ai:stream:chunk',
			stream_id: 'quick',
			delta: '',
			accumulated: 'Hi',
			done: true,
			finish_reason: 'stop',
			usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
		});

		release('quick');
		await flush();

		expect(finished).toBe(true);
		expect(stream.streaming).toBe(false);
		expect(stream.content).toBe('Hi');
		expect(stream.finish_reason).toBe('stop');
		expect(stream.usage?.total_tokens).toBe(2);
	});

	it('an early error for this stream is replayed too', async () => {
		const { ws, emit } = createWs();
		const { release } = deferredStreamResponse();
		const stream = new AiClient({ ws }).chat(OPTIONS);

		emit({
			event: 'ai:stream:error',
			stream_id: 'other',
			message: 'not mine',
			code: 'X',
		});
		emit({ event: 'ai:stream:error', stream_id: 'bad', message: 'boom', code: 'X' });

		release('bad');
		await stream.finished;

		expect(stream.error).toBe('boom');
		expect(stream.streaming).toBe(false);
	});

	it('ignores everything once finished', async () => {
		const { ws, emit } = createWs();
		const { release } = deferredStreamResponse();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		release('s');
		await flush();
		emit({
			event: 'ai:stream:chunk',
			stream_id: 's',
			delta: 'x',
			done: true,
			accumulated: 'x',
		});
		emit({ event: 'ai:stream:chunk', stream_id: 's', delta: 'late', done: false });
		expect(stream.content).toBe('x');
	});
});

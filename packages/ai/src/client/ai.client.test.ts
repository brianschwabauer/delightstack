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

		emit({
			event: 'ai:stream:chunk',
			stream_id: 'mine',
			delta: 'Hel',
			offset: 0,
			done: false,
		});
		emit({
			event: 'ai:stream:chunk',
			stream_id: 'other',
			delta: 'NOPE',
			offset: 0,
			done: false,
		});
		emit({
			event: 'ai:stream:chunk',
			stream_id: 'mine',
			delta: 'lo',
			offset: 3,
			done: false,
		});
		expect(stream.content).toBe('');

		release('mine');
		await flush();

		expect(stream.stream_id).toBe('mine');
		expect(stream.content).toBe('Hello');
		expect(stream.streaming).toBe(true);

		emit({
			event: 'ai:stream:chunk',
			stream_id: 'mine',
			delta: '!',
			offset: 5,
			done: false,
		});
		expect(stream.content).toBe('Hello!');
	});

	it('an early done chunk still resolves finished and clears streaming', async () => {
		const { ws, emit } = createWs();
		const { release } = deferredStreamResponse();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		let finished = false;
		void stream.finished.then(() => (finished = true));

		emit({
			event: 'ai:stream:chunk',
			stream_id: 'quick',
			delta: 'Hi',
			offset: 0,
			done: false,
		});
		emit({
			event: 'ai:stream:chunk',
			stream_id: 'quick',
			delta: '',
			offset: 2,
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
			offset: 0,
			done: true,
		});
		emit({
			event: 'ai:stream:chunk',
			stream_id: 's',
			delta: 'late',
			offset: 1,
			done: false,
		});
		expect(stream.content).toBe('x');
	});
});

/**
 * A fetch that starts stream 's' and holds every /resume request until the
 * test answers it, recording the offsets asked for.
 */
function resumableFetch() {
	const asked: number[] = [];
	const pending: ((reply: Record<string, unknown> | null) => void)[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url === '/api/ai/stream') return Response.json({ stream_id: 's' });
			if (url === '/api/ai/resume') {
				const body = JSON.parse(String(init?.body)) as { last_offset: number };
				asked.push(body.last_offset);
				return new Promise<Response>((resolve) => {
					pending.push((reply) => resolve(Response.json(reply)));
				});
			}
			throw new Error(`unexpected ${url}`);
		}),
	);
	return {
		asked,
		/** Answer the oldest open resume request */
		async answer(reply: Record<string, unknown> | null) {
			pending.shift()?.(reply);
			await flush();
		},
	};
}

function chunk(delta: string, offset: number, extra: Record<string, unknown> = {}) {
	return {
		event: 'ai:stream:chunk',
		stream_id: 's',
		delta,
		offset,
		done: false,
		...extra,
	};
}

describe('ChatStream places chunks by offset', () => {
	it('a delta that beats the resume reply is neither lost nor repeated', async () => {
		const { ws, emit } = createWs();
		const resume = resumableFetch();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		await flush();

		emit(chunk('Hel', 0));
		// Reconnected: the server reads "Hello " for the reply, then produces
		// "wor", which the socket delivers before the reply lands
		emit({ event: 'ws:connected' });
		emit(chunk('wor', 6));
		expect(stream.content).toBe('Hel');

		await resume.answer(chunk('lo ', 3));
		expect(stream.content).toBe('Hello wor');
		expect(resume.asked).toEqual([3, 9]);
		await resume.answer(null);

		emit(chunk('ld', 9));
		emit(chunk('', 11, { done: true }));
		await stream.finished;
		expect(stream.content).toBe('Hello world');
		expect(ws.send).not.toHaveBeenCalled();
	});

	it('deltas out of order wait for the gap to fill, then apply in order', async () => {
		const { ws, emit } = createWs();
		const resume = resumableFetch();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		await flush();

		emit(chunk('Hel', 0));
		emit(chunk('ld', 9));
		emit(chunk(' wor', 5));
		expect(stream.content).toBe('Hel');
		expect(resume.asked).toEqual([3]);

		emit(chunk('lo', 3));
		expect(stream.content).toBe('Hello world');

		// The reply for the gap is all old text by now
		await resume.answer(chunk('lo world', 3));
		expect(stream.content).toBe('Hello world');

		emit(chunk('', 11, { done: true }));
		await stream.finished;
		expect(stream.content).toBe('Hello world');
	});

	it('a duplicated delta adds its text once', async () => {
		const { ws, emit } = createWs();
		const resume = resumableFetch();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		await flush();

		emit(chunk('Hel', 0));
		emit(chunk('Hel', 0));
		emit(chunk('lo', 3));
		emit(chunk('lo', 3));
		emit(chunk('', 5, { done: true }));
		await stream.finished;

		expect(stream.content).toBe('Hello');
		expect(resume.asked).toEqual([]);
	});

	it('a final chunk held behind a gap still delivers its usage', async () => {
		const { ws, emit } = createWs();
		const resume = resumableFetch();
		const stream = new AiClient({ ws }).chat(OPTIONS);
		await flush();

		emit(chunk('Hel', 0));
		emit(
			chunk('', 11, {
				done: true,
				finish_reason: 'stop',
				usage: { prompt_tokens: 1, completion_tokens: 4, total_tokens: 5 },
			}),
		);
		expect(stream.streaming).toBe(true);

		await resume.answer(chunk('lo world', 3, { done: true }));
		await stream.finished;
		expect(stream.content).toBe('Hello world');
		expect(stream.usage?.total_tokens).toBe(5);
		expect(stream.finish_reason).toBe('stop');
	});
});

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { DelightError } from '@delightstack/utilities';
import type { MessageEndpoint } from './websocket.worker.js';
import { getWsWorker, wrapPort } from './websocket.worker.init.js';

// ---------------------------------------------------------------------------
// Fake browser globals
// ---------------------------------------------------------------------------

class FakeWebSocket {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	static instances: FakeWebSocket[] = [];

	readyState = FakeWebSocket.CONNECTING;
	sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;
	close = vi.fn((_code?: number, _reason?: string) => {
		this.readyState = FakeWebSocket.CLOSED;
	});

	constructor(public url: string) {
		FakeWebSocket.instances.push(this);
	}

	send(message: string): void {
		this.sent.push(message);
	}

	/** Simulate the server accepting the connection */
	open(): void {
		this.readyState = FakeWebSocket.OPEN;
		this.onopen?.();
	}
}

/** Web Locks as the worker sees them: a request waits until the tab lets go. */
class FakeLocks {
	#waiting = new Map<string, () => void>();
	requested: string[] = [];

	request(name: string, callback: () => unknown): Promise<unknown> {
		this.requested.push(name);
		return new Promise((resolve) => {
			this.#waiting.set(name, () => resolve(callback()));
		});
	}

	/** The tab holding `name` closed: grant the worker's request. */
	release(name: string): void {
		const grant = this.#waiting.get(name);
		this.#waiting.delete(name);
		grant?.();
	}
}

class FakeBroadcastChannel {
	messages: unknown[] = [];
	close = vi.fn();
	constructor(public name: string) {}
	postMessage(message: unknown): void {
		this.messages.push(message);
	}
}

// The worker module is imported dynamically AFTER globals are stubbed because
// it has module-level side effects (singleton + SharedWorker port wiring).
let WebsocketWorker: typeof import('./websocket.worker.js').WebsocketWorker;
let servePort: typeof import('./websocket.worker.js').servePort;

beforeAll(async () => {
	vi.stubGlobal('WebSocket', FakeWebSocket);
	vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
	vi.stubGlobal('self', { addEventListener: vi.fn() });
	({ WebsocketWorker, servePort } = await import('./websocket.worker.js'));
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PING = JSON.stringify({ event: 'ping' });
const PONG = JSON.stringify({ event: 'pong' });
const OPTIONS = {
	url: 'wss://example.com/api/websocket',
	channel_name: 'org1',
	tab_id: 'tab-1',
	tab_lock: null as string | null,
};
/** The same room, joined from another tab */
const TAB_2 = { ...OPTIONS, tab_id: 'tab-2' };

function lastSocket(): FakeWebSocket {
	return FakeWebSocket.instances.at(-1)!;
}

function statusEvents(): string[] {
	return channel()
		.messages.filter((m): m is { event: string; status: string } => {
			return (m as { event?: string }).event === '__ws_status';
		})
		.map((m) => m.status);
}

let channels: FakeBroadcastChannel[] = [];
function channel(): FakeBroadcastChannel {
	return channels[0];
}

/** What the plain-HTTP auth probe answers; a test replaces it. */
let probe: ReturnType<typeof vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>>;

/** Let the probe's promise chain settle (fake timers do not run microtasks). */
async function flush(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, 'random').mockReturnValue(0.5); // no reconnect jitter
	FakeWebSocket.instances = [];
	channels = [];
	probe = vi.fn(
		async (_url: URL, _init?: RequestInit) => new Response(null, { status: 404 }),
	);
	vi.stubGlobal('fetch', probe);
	vi.stubGlobal('navigator', {});
	const original = FakeBroadcastChannel;
	vi.stubGlobal(
		'BroadcastChannel',
		class extends original {
			constructor(name: string) {
				super(name);
				channels.push(this);
			}
		},
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WebsocketWorker', () => {
	describe('connect / status', () => {
		it('creates a WebSocket and reports connected after open', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);

			expect(FakeWebSocket.instances).toHaveLength(1);
			expect(lastSocket().url).toBe(OPTIONS.url);
			expect(await worker.getStatus('org1')).toBe('connecting');

			lastSocket().open();
			expect(await worker.getStatus('org1')).toBe('connected');
			expect(statusEvents()).toEqual(['connecting', 'connected']);
		});

		it('reuses the connection for a second tab on the same channel', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			await worker.connect(TAB_2);

			expect(FakeWebSocket.instances).toHaveLength(1);

			// The first tab leaving keeps the connection for the other
			await worker.disconnect('org1', 'tab-1');
			expect(lastSocket().close).not.toHaveBeenCalled();

			// Last tab leaving tears the connection down
			await worker.disconnect('org1', 'tab-2');
			expect(lastSocket().close).toHaveBeenCalledWith(1000, 'Client disconnect');
			expect(channel().close).toHaveBeenCalled();
		});

		it('tells a tab joining an already-open connection that it is connected', async () => {
			// A tab that attaches to a live socket sees no transition, so without an
			// explicit announcement it never learns the status and reports itself offline
			// forever — reloading cannot help, because the socket it joins never drops.
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			expect(statusEvents()).toEqual(['connecting', 'connected']);

			await worker.connect(TAB_2);

			expect(FakeWebSocket.instances).toHaveLength(1); // still one socket
			expect(statusEvents()).toEqual(['connecting', 'connected', 'connected']);
		});

		it('announces the true status to a tab that joins mid-reconnect', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			lastSocket().onclose?.(); // drops → schedules a reconnect
			const before = statusEvents().length;

			await worker.connect(TAB_2); // joins while reconnecting

			// A fresh announcement, not just the one the reconnect itself already sent.
			expect(statusEvents()).toHaveLength(before + 1);
			expect(statusEvents().at(-1)).toBe('reconnecting');
		});

		it('getStatus returns disconnected for unknown channels', async () => {
			const worker = new WebsocketWorker();
			expect(await worker.getStatus('nope')).toBe('disconnected');
		});
	});

	describe('ping keep-alive', () => {
		it('pings every 30s while connected', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();

			for (let i = 0; i < 3; i++) {
				vi.advanceTimersByTime(30_000);
				lastSocket().onmessage?.({ data: PONG });
			}
			expect(lastSocket().sent.filter((m) => m === PING)).toHaveLength(3);
			expect(FakeWebSocket.instances).toHaveLength(1);
		});

		it('replaces a socket that stopped answering, even though it still reports OPEN', async () => {
			// After sleep or a network switch a TCP connection can look open for
			// minutes with nothing flowing. Only the missing pong gives it away.
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const silent = lastSocket();
			silent.open();

			vi.advanceTimersByTime(90_000); // pings at 30s and 60s go unanswered
			expect(silent.close).toHaveBeenCalled();
			expect(await worker.getStatus('org1')).toBe('reconnecting');

			vi.advanceTimersByTime(1_000);
			expect(FakeWebSocket.instances).toHaveLength(2);
			lastSocket().open();
			expect(await worker.getStatus('org1')).toBe('connected');
		});

		it('stops pinging when the socket errors (before any close event)', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();

			vi.advanceTimersByTime(30_000);
			expect(socket.sent.filter((m) => m === PING)).toHaveLength(1);

			// Error fires without onclose — the ping timer must still be cleared
			socket.onerror?.();
			vi.advanceTimersByTime(120_000);
			expect(socket.sent.filter((m) => m === PING)).toHaveLength(1);
		});

		it('clears the old ping timer before reconnecting', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const first = lastSocket();
			first.open();
			vi.advanceTimersByTime(30_000);
			expect(first.sent.filter((m) => m === PING)).toHaveLength(1);

			// Server drops the connection — reconnect is scheduled (1s base delay)
			first.readyState = FakeWebSocket.CLOSED;
			first.onclose?.();
			vi.advanceTimersByTime(1_000);
			expect(FakeWebSocket.instances).toHaveLength(2);

			// While the new socket is still CONNECTING, no pings fire anywhere
			vi.advanceTimersByTime(120_000);
			expect(first.sent.filter((m) => m === PING)).toHaveLength(1);
			expect(lastSocket().sent).toHaveLength(0);

			// Once open, pings resume on the new socket only
			lastSocket().open();
			vi.advanceTimersByTime(30_000);
			expect(lastSocket().sent.filter((m) => m === PING)).toHaveLength(1);
		});

		it('stops pinging after teardown', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();
			await worker.disconnect('org1', 'tab-1');

			vi.advanceTimersByTime(120_000);
			expect(socket.sent.filter((m) => m === PING)).toHaveLength(0);
		});
	});

	describe('reconnection', () => {
		it('reconnects with exponential backoff after an unintentional close', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();

			lastSocket().onclose?.();
			expect(await worker.getStatus('org1')).toBe('reconnecting');

			// First retry after the 1s base delay
			vi.advanceTimersByTime(999);
			expect(FakeWebSocket.instances).toHaveLength(1);
			vi.advanceTimersByTime(1);
			expect(FakeWebSocket.instances).toHaveLength(2);

			// Second retry doubles to 2s
			lastSocket().onclose?.();
			vi.advanceTimersByTime(1_999);
			expect(FakeWebSocket.instances).toHaveLength(2);
			vi.advanceTimersByTime(1);
			expect(FakeWebSocket.instances).toHaveLength(3);
		});

		it('resets the backoff counter once a connection opens', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().onclose?.();
			vi.advanceTimersByTime(1_000);
			lastSocket().open(); // successful reconnect resets attempts

			lastSocket().onclose?.();
			vi.advanceTimersByTime(1_000); // back to base delay, not doubled
			expect(FakeWebSocket.instances).toHaveLength(3);
		});

		it('keeps retrying through a long outage instead of giving up', async () => {
			// It used to stop after 20 attempts (~8 minutes), so a tab that slept
			// through an outage stayed offline until it was reloaded.
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			for (let i = 0; i < 40; i++) {
				lastSocket().onclose?.();
				vi.advanceTimersByTime(30_000);
			}
			expect(FakeWebSocket.instances).toHaveLength(41);
			expect(await worker.getStatus('org1')).toBe('reconnecting');
			lastSocket().open();
			expect(await worker.getStatus('org1')).toBe('connected');
		});

		it('caps the backoff at 30s', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			for (let i = 0; i < 10; i++) {
				lastSocket().onclose?.();
				vi.advanceTimersByTime(30_000);
			}
			const before = FakeWebSocket.instances.length;
			lastSocket().onclose?.();
			vi.advanceTimersByTime(29_999);
			expect(FakeWebSocket.instances).toHaveLength(before);
			vi.advanceTimersByTime(1);
			expect(FakeWebSocket.instances).toHaveLength(before + 1);
		});

		it('does not reconnect after an intentional disconnect', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			await worker.disconnect('org1', 'tab-1');

			vi.advanceTimersByTime(120_000);
			expect(FakeWebSocket.instances).toHaveLength(1);
			expect(await worker.getStatus('org1')).toBe('disconnected');
		});
	});

	describe('nudge', () => {
		it('skips the remaining backoff and reconnects now', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			for (let i = 0; i < 6; i++) {
				lastSocket().onclose?.();
				vi.advanceTimersByTime(30_000);
			}
			lastSocket().onclose?.(); // next retry is 30s away
			const before = FakeWebSocket.instances.length;

			await worker.nudge('org1');
			expect(FakeWebSocket.instances).toHaveLength(before + 1);

			// The cancelled backoff timer must not open a second socket later.
			vi.advanceTimersByTime(30_000);
			expect(FakeWebSocket.instances).toHaveLength(before + 1);
		});

		it('probes an open-looking socket and replaces it when nothing answers', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();

			await worker.nudge('org1');
			expect(socket.sent).toContain(PING);
			vi.advanceTimersByTime(5_000);
			expect(socket.close).toHaveBeenCalled();
			vi.advanceTimersByTime(1_000);
			expect(FakeWebSocket.instances).toHaveLength(2);
		});

		it('keeps a socket that answers the probe', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();

			await worker.nudge('org1');
			socket.onmessage?.({ data: PONG });
			vi.advanceTimersByTime(5_000);
			expect(socket.close).not.toHaveBeenCalled();
			expect(FakeWebSocket.instances).toHaveLength(1);
		});

		it('leaves an attempt that is already connecting alone', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS); // CONNECTING
			await worker.nudge('org1');
			expect(FakeWebSocket.instances).toHaveLength(1);
		});
	});

	describe('unauthorized', () => {
		it.each([401, 403])(
			'stops retrying when a socket that never opened is answered %i over HTTP',
			async (status) => {
				probe.mockResolvedValue(new Response(null, { status }));
				const worker = new WebsocketWorker();
				await worker.connect(OPTIONS);
				lastSocket().onclose?.(); // refused before it ever opened
				await flush();

				expect(probe).toHaveBeenCalledTimes(1);
				const [url, init] = probe.mock.calls[0];
				expect(String(url)).toBe('https://example.com/api/websocket');
				expect(init).toEqual({ method: 'GET', credentials: 'include' });
				expect(await worker.getStatus('org1')).toBe('unauthorized');
				expect(statusEvents().at(-1)).toBe('unauthorized');

				vi.advanceTimersByTime(120_000);
				expect(FakeWebSocket.instances).toHaveLength(1);
			},
		);

		it('keeps the normal backoff for any other answer, or no answer', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);

			lastSocket().onclose?.(); // probe answers 404
			await flush();
			vi.advanceTimersByTime(1_000);
			expect(FakeWebSocket.instances).toHaveLength(2);

			probe.mockRejectedValueOnce(new TypeError('Failed to fetch'));
			lastSocket().onclose?.();
			await flush();
			vi.advanceTimersByTime(2_000);
			expect(FakeWebSocket.instances).toHaveLength(3);
			// One probe per failed attempt.
			expect(probe).toHaveBeenCalledTimes(2);
			expect(await worker.getStatus('org1')).toBe('reconnecting');
		});

		it('does not probe after a socket that had opened drops', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			lastSocket().onclose?.();
			await flush();
			expect(probe).not.toHaveBeenCalled();
		});

		it('ignores a probe answer that arrives after the next attempt started', async () => {
			let answer!: (response: Response) => void;
			probe.mockImplementationOnce(
				() =>
					new Promise<Response>((resolve) => {
						answer = resolve;
					}),
			);
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().onclose?.();
			vi.advanceTimersByTime(1_000); // the retry fires before the probe answers
			expect(FakeWebSocket.instances).toHaveLength(2);

			answer(new Response(null, { status: 401 }));
			await flush();
			expect(await worker.getStatus('org1')).toBe('reconnecting');
			lastSocket().open();
			expect(await worker.getStatus('org1')).toBe('connected');
		});

		it('tries again on a nudge, and when another tab connects', async () => {
			probe.mockResolvedValue(new Response(null, { status: 401 }));
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().onclose?.();
			await flush();
			expect(await worker.getStatus('org1')).toBe('unauthorized');

			await worker.nudge('org1');
			expect(FakeWebSocket.instances).toHaveLength(2);
			expect(await worker.getStatus('org1')).toBe('connecting');
			lastSocket().onclose?.();
			await flush();
			expect(await worker.getStatus('org1')).toBe('unauthorized');

			await worker.connect(TAB_2);
			expect(FakeWebSocket.instances).toHaveLength(3);
			lastSocket().open();
			expect(await worker.getStatus('org1')).toBe('connected');
		});
	});

	describe('messaging', () => {
		it('fans incoming messages out to the BroadcastChannel', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();

			socket.onmessage?.({ data: JSON.stringify({ event: 'entity:updated', id: 1 }) });
			expect(channel().messages.at(-1)).toEqual({ event: 'entity:updated', id: 1 });
		});

		it('swallows pong messages and unparseable data', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();
			const count = channel().messages.length;

			socket.onmessage?.({ data: JSON.stringify({ event: 'pong' }) });
			socket.onmessage?.({ data: 'not json{' });
			expect(channel().messages).toHaveLength(count);
		});

		it('send() forwards JSON when connected and throws when not', async () => {
			const worker = new WebsocketWorker();
			await expect(worker.send('org1', { event: 'x' })).rejects.toThrow(
				'WebSocket not connected',
			);

			await worker.connect(OPTIONS);
			await expect(worker.send('org1', { event: 'x' })).rejects.toThrow(
				'WebSocket not connected',
			);

			lastSocket().open();
			await worker.send('org1', { event: 'cursor:move', x: 2 });
			expect(lastSocket().sent).toContain(JSON.stringify({ event: 'cursor:move', x: 2 }));
		});
	});

	describe('session list', () => {
		it('hands a tab joining an open room the sessions the first tab holds', async () => {
			// The server sends session:list only when its socket opens, so a second
			// tab joining that socket used to start with an empty `ws.sessions`.
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			const socket = lastSocket();
			socket.open();
			const frames = [
				{
					event: 'session:list',
					sessions: [
						{ ws_session_id: 'a', meta: { user_id: 'u1' } },
						{ ws_session_id: 'b' },
					],
				},
				{
					event: 'session:connected',
					ws_session_id: 'c',
					num_connections: 3,
					meta: { user_id: 'u3' },
				},
				{ event: 'session:disconnected', ws_session_id: 'b', num_connections: 2 },
			];
			for (const frame of frames) socket.onmessage?.({ data: JSON.stringify(frame) });
			// What tab 1's client built from those frames
			const tab_1_sessions = [
				{ ws_session_id: 'a', meta: { user_id: 'u1' } },
				{ ws_session_id: 'c', meta: { user_id: 'u3' } },
			];

			const heard_before = channel().messages.length;

			const result = await worker.connect(TAB_2);

			expect(FakeWebSocket.instances).toHaveLength(1);
			expect(result.sessions).toEqual(tab_1_sessions);
			// Only the joining tab gets the list: the tabs already in the room would
			// otherwise hear a session:list on every other tab's join
			expect(
				channel()
					.messages.slice(heard_before)
					.filter((m) => (m as { event?: string }).event === 'session:list'),
			).toEqual([]);
		});

		it('sends no list to a tab that joins before the server sent one', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			const result = await worker.connect(TAB_2);
			expect(result.sessions).toBeNull();
			expect(channel().messages.at(-1)).toEqual({
				event: '__ws_status',
				status: 'connected',
			});
		});

		it('sends no stale list to a tab that joins while the socket is reconnecting', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			lastSocket().onmessage?.({
				data: JSON.stringify({
					event: 'session:list',
					sessions: [{ ws_session_id: 'a' }],
				}),
			});
			lastSocket().onclose?.(); // dropped: the list may no longer be true

			expect((await worker.connect(TAB_2)).sessions).toBeNull();

			vi.advanceTimersByTime(1_000);
			lastSocket().open();
			expect((await worker.connect({ ...OPTIONS, tab_id: 'tab-3' })).sessions).toBeNull();
		});
	});

	describe('closed tabs', () => {
		it('keeps a room open while a tab is left in it, and tears it down when the last one closes', async () => {
			// A tab that closes or crashes never calls disconnect(); the worker hears
			// it only through the Web Lock the tab held.
			const locks = new FakeLocks();
			vi.stubGlobal('navigator', { locks });
			const worker = new WebsocketWorker();
			await worker.connect({ ...OPTIONS, tab_lock: 'lock-1' });
			await worker.connect({ ...TAB_2, tab_lock: 'lock-2' });
			const socket = lastSocket();
			socket.open();
			expect(locks.requested).toEqual(['lock-1', 'lock-2']);

			locks.release('lock-1');
			await flush();
			expect(socket.close).not.toHaveBeenCalled();
			expect(await worker.getStatus('org1')).toBe('connected');

			locks.release('lock-2');
			await flush();
			expect(socket.close).toHaveBeenCalledWith(1000, 'Client disconnect');
			expect(channel().close).toHaveBeenCalled();
			expect(await worker.getStatus('org1')).toBe('disconnected');
		});

		it('removes a closed tab from every room it was in, and watches it once', async () => {
			const locks = new FakeLocks();
			vi.stubGlobal('navigator', { locks });
			const worker = new WebsocketWorker();
			await worker.connect({ ...OPTIONS, tab_lock: 'lock-1' });
			await worker.connect({ ...OPTIONS, channel_name: 'org2', tab_lock: 'lock-1' });
			expect(locks.requested).toEqual(['lock-1']);

			locks.release('lock-1');
			await flush();
			expect(
				FakeWebSocket.instances.every((socket) => socket.close.mock.calls.length),
			).toBe(true);
			expect(await worker.getStatus('org1')).toBe('disconnected');
			expect(await worker.getStatus('org2')).toBe('disconnected');
		});

		it('tells the tab whether it is watching its lock', async () => {
			const locks = new FakeLocks();
			vi.stubGlobal('navigator', { locks });
			const worker = new WebsocketWorker();
			expect((await worker.connect({ ...OPTIONS, tab_lock: 'lock-1' })).watched).toBe(
				true,
			);
			// A second client in the same tab: still watched, by the one request
			expect((await worker.connect({ ...OPTIONS, tab_lock: 'lock-1' })).watched).toBe(
				true,
			);
			expect(locks.requested).toEqual(['lock-1']);
			// A tab without Web Locks has no lock to watch
			expect((await worker.connect(TAB_2)).watched).toBe(false);
		});

		it('tells the tab it is not watched when the worker has no Web Locks', async () => {
			const worker = new WebsocketWorker();
			expect((await worker.connect({ ...OPTIONS, tab_lock: 'lock-1' })).watched).toBe(
				false,
			);
		});

		it('tells the tab it is not watched when the lock request is refused', async () => {
			const request = vi.fn(async () => {
				throw new DOMException('opaque origin', 'SecurityError');
			});
			vi.stubGlobal('navigator', { locks: { request } });
			const worker = new WebsocketWorker();
			expect((await worker.connect({ ...OPTIONS, tab_lock: 'lock-1' })).watched).toBe(
				false,
			);
			// Not remembered as watched: the next join asks again
			expect(
				(await worker.connect({ ...OPTIONS, channel_name: 'org2', tab_lock: 'lock-1' }))
					.watched,
			).toBe(false);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it('keeps the room while another client in the same tab is still in it', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			await worker.connect(OPTIONS); // a second WebsocketClient in the same tab
			await worker.disconnect('org1', 'tab-1');
			expect(lastSocket().close).not.toHaveBeenCalled();
			await worker.disconnect('org1', 'tab-1');
			expect(lastSocket().close).toHaveBeenCalled();
		});
	});

	describe('transport', () => {
		const ports: MessagePort[] = [];
		afterEach(() => {
			while (ports.length) ports.pop()?.close();
		});

		/** A worker served on one end of a real MessageChannel, called from the other. */
		function served() {
			const worker = new WebsocketWorker();
			const { port1, port2 } = new MessageChannel();
			ports.push(port1, port2);
			servePort(worker, port1 as unknown as MessageEndpoint);
			return wrapPort(port2 as unknown as MessageEndpoint);
		}

		it('runs calls on the worker and resolves with their results', async () => {
			const remote = served();
			await remote.connect(OPTIONS);
			expect(await remote.getStatus('org1')).toBe('connecting');
			lastSocket().open();
			expect(await remote.getStatus('org1')).toBe('connected');
			await remote.send('org1', { event: 'cursor:move', x: 2 });
			expect(lastSocket().sent).toContain(JSON.stringify({ event: 'cursor:move', x: 2 }));
		});

		it('rejects with the DelightError the worker threw', async () => {
			const remote = served();
			const error = await remote.send('org1', { event: 'x' }).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(DelightError);
			expect(error).toMatchObject({ message: 'WebSocket not connected', status: 503 });
		});

		it('rejects pending and later calls once the worker fails', async () => {
			const { port1, port2 } = new MessageChannel();
			ports.push(port1, port2);
			const failures = new EventTarget();
			// Nothing serves port1: a worker whose script never loaded
			const remote = wrapPort(port2 as unknown as MessageEndpoint, failures);
			const pending = remote.connect(OPTIONS);

			failures.dispatchEvent(new Event('error'));

			const error = await pending.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(DelightError);
			expect(error).toMatchObject({ status: 503 });
			await expect(remote.getStatus('org1')).rejects.toMatchObject({ status: 503 });
		});

		describe('getWsWorker', () => {
			/** A SharedWorker whose other end the test serves, or leaves silent. */
			class FakeSharedWorker extends EventTarget {
				static instances: FakeSharedWorker[] = [];
				port: MessagePort;
				worker_port: MessagePort;
				constructor(public url: URL) {
					super();
					const { port1, port2 } = new MessageChannel();
					ports.push(port1, port2);
					this.port = port2;
					this.worker_port = port1;
					FakeSharedWorker.instances.push(this);
				}
			}

			it('builds a new worker after the first one fails, so a stalled call does not stall the next', async () => {
				vi.stubGlobal('SharedWorker', FakeSharedWorker);
				const failing = await getWsWorker();
				const stalled = failing.connect({ ...OPTIONS, tab_id: failing.tab_id });

				// The script 404'd after a deploy: the call would never be answered
				FakeSharedWorker.instances[0].dispatchEvent(new Event('error'));
				await expect(stalled).rejects.toMatchObject({ status: 503 });

				const rebuilt = await getWsWorker();
				expect(rebuilt).not.toBe(failing);
				expect(FakeSharedWorker.instances).toHaveLength(2);
				servePort(
					new WebsocketWorker(),
					FakeSharedWorker.instances[1].worker_port as unknown as MessageEndpoint,
				);
				expect(await rebuilt.connect({ ...OPTIONS, tab_id: rebuilt.tab_id })).toEqual({
					watched: false,
					sessions: null,
				});
				expect(await getWsWorker()).toBe(rebuilt);

				FakeSharedWorker.instances[1].dispatchEvent(new Event('error'));
			});

			it('tries again after building the worker threw', async () => {
				let refuse = true;
				vi.stubGlobal(
					'SharedWorker',
					class extends FakeSharedWorker {
						constructor(url: URL) {
							if (refuse) throw new DOMException('blocked', 'SecurityError');
							super(url);
						}
					},
				);
				await expect(getWsWorker()).rejects.toThrow('blocked');
				refuse = false;
				const worker = await getWsWorker();
				expect(worker.tab_id).toBeTruthy();

				FakeSharedWorker.instances.at(-1)!.dispatchEvent(new Event('error'));
			});
		});
	});
});

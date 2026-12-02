import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

// Mock comlink so importing the module doesn't try to expose on the global scope
vi.mock('comlink', () => ({ expose: vi.fn() }));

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

beforeAll(async () => {
	vi.stubGlobal('WebSocket', FakeWebSocket);
	vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
	vi.stubGlobal('self', { addEventListener: vi.fn() });
	({ WebsocketWorker } = await import('./websocket.worker.js'));
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PING = JSON.stringify({ event: 'ping' });
const PONG = JSON.stringify({ event: 'pong' });
const OPTIONS = { url: 'wss://example.com/api/websocket', channel_name: 'org1' };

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
			await worker.connect(OPTIONS);

			expect(FakeWebSocket.instances).toHaveLength(1);

			// First disconnect only decrements the tab count
			await worker.disconnect('org1');
			expect(lastSocket().close).not.toHaveBeenCalled();

			// Last tab leaving tears the connection down
			await worker.disconnect('org1');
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

			await worker.connect(OPTIONS); // second tab

			expect(FakeWebSocket.instances).toHaveLength(1); // still one socket
			expect(statusEvents()).toEqual(['connecting', 'connected', 'connected']);
		});

		it('announces the true status to a tab that joins mid-reconnect', async () => {
			const worker = new WebsocketWorker();
			await worker.connect(OPTIONS);
			lastSocket().open();
			lastSocket().onclose?.(); // drops → schedules a reconnect
			const before = statusEvents().length;

			await worker.connect(OPTIONS); // second tab joins while reconnecting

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
			await worker.disconnect('org1');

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
			await worker.disconnect('org1');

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

			await worker.connect(OPTIONS); // a second tab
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
});

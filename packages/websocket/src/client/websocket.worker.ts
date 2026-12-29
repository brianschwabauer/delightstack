import { DelightError, type DelightErrorData } from '@delightstack/utilities';
import type {
	SessionConnectedMessage,
	SessionDisconnectedMessage,
	SessionListMessage,
} from '../types/index.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ConnectOptions {
	/** Full WebSocket URL (e.g. wss://example.com/api/websocket) */
	url: string;
	/** Channel name for BroadcastChannel event fan-out to tabs */
	channel_name: string;
	/** The joining tab; its place in the room is counted by this id */
	tab_id: string;
	/**
	 * The Web Lock the tab holds for as long as it is open, or null when the tab
	 * has no Web Locks. The worker asks for the same lock: it is granted only
	 * once the tab has closed, crashed or navigated away.
	 */
	tab_lock: string | null;
}

/** What a tab learns from joining a room */
export interface ConnectResult {
	/**
	 * Whether the worker is waiting on the tab's Web Lock. When it is not, the
	 * worker cannot tell the tab closed, so the tab has to leave by itself.
	 */
	watched: boolean;
	/**
	 * The room's sessions when the tab joined an open connection that already
	 * has them, or null. The server sends its list only when the socket opens.
	 */
	sessions: SessionListMessage['sessions'] | null;
}

type WorkerStatus =
	| 'disconnected'
	| 'connecting'
	| 'connected'
	| 'reconnecting'
	| 'unauthorized';

/** Per-org connection state */
interface Connection {
	ws: WebSocket | null;
	channel: BroadcastChannel;
	url: string;
	channel_name: string;
	status: WorkerStatus;
	/**
	 * The tabs in this room, by tab id, each with how many of its clients joined
	 * (two `WebsocketClient`s in one tab are two joins). Empty means nobody is
	 * listening and the connection is torn down.
	 */
	tabs: Map<string, number>;
	/**
	 * The room's sessions as of the latest `session:*` frame, or null before the
	 * current socket's `session:list`. The server sends that list only when the
	 * socket opens, so a tab joining an open connection is handed this copy.
	 */
	sessions: SessionListMessage['sessions'] | null;
	reconnect_attempts: number;
	reconnect_timer: ReturnType<typeof setTimeout> | null;
	ping_timer: ReturnType<typeof setInterval> | null;
	/** Epoch ms of the last frame received on the current socket (pongs included). */
	last_frame_at: number;
	/** Frames received on the current socket; a probe compares it before and after. */
	frame_count: number;
	/** Pending liveness probe started by `nudge()` on a socket that looks open. */
	probe_timer: ReturnType<typeof setTimeout> | null;
	/** Bumped by every connection attempt, so a late auth probe can tell it is stale. */
	attempt: number;
	intentional_close: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
const JITTER_FACTOR = 0.3;
const PING_INTERVAL_MS = 30_000;
/**
 * A socket that has delivered nothing — not even the server's auto-pong — for
 * this long is dead even if the browser still reports it OPEN. After a laptop
 * sleeps or the network changes, a TCP connection can sit "open" for many
 * minutes with nothing flowing; only a missing reply reveals it.
 */
const STALE_AFTER_MS = PING_INTERVAL_MS * 2 + 10_000;
/** How long a `nudge()` probe waits for any frame before declaring the socket dead. */
const PROBE_TIMEOUT_MS = 5_000;

const PING_MESSAGE = JSON.stringify({ event: 'ping' });

// ---------------------------------------------------------------------------
// WebsocketWorker
// ---------------------------------------------------------------------------

export class WebsocketWorker {
	#connections = new Map<string, Connection>();
	/** Tabs whose Web Lock the worker waits on, each with whether the wait took. */
	#watched_tabs = new Map<string, Promise<boolean>>();

	/**
	 * Connect a tab to the WebSocket server for a given room.
	 * If a connection for this channel_name already exists, the tab joins it.
	 * Otherwise creates a new connection and starts the WebSocket.
	 */
	async connect(options: ConnectOptions): Promise<ConnectResult> {
		const watching = this.#watchTab(options.tab_id, options.tab_lock);
		const existing = this.#connections.get(options.channel_name);
		if (existing) {
			existing.tabs.set(options.tab_id, (existing.tabs.get(options.tab_id) ?? 0) + 1);
			// The server refused this session; a tab connecting is a reason to ask again.
			if (existing.status === 'unauthorized') {
				existing.reconnect_attempts = 0;
				this.#doConnect(existing);
				return { watched: await watching, sessions: null };
			}
			// Announce the status this connection is ALREADY in. `#setStatus` only fires on
			// socket transitions, so a tab joining an already-open socket would otherwise
			// never hear one: its client stays at the initial 'disconnected' and reports
			// itself offline while events flow past it. Reloading can't fix it either — the
			// socket it joins never drops, so there is no transition to hear. Re-announcing
			// is safe: the client only dispatches ws:connected / ws:disconnected when the
			// status actually changes.
			this.#announceStatus(existing);
			// Same for who is here: the server's list went out when the socket opened.
			// Only the joining tab gets it; the others already have it.
			return { watched: await watching, sessions: existing.sessions };
		}

		const conn: Connection = {
			ws: null,
			channel: new BroadcastChannel(options.channel_name),
			url: options.url,
			channel_name: options.channel_name,
			status: 'disconnected',
			tabs: new Map([[options.tab_id, 1]]),
			sessions: null,
			reconnect_attempts: 0,
			reconnect_timer: null,
			ping_timer: null,
			last_frame_at: 0,
			frame_count: 0,
			probe_timer: null,
			attempt: 0,
			intentional_close: false,
		};
		this.#connections.set(options.channel_name, conn);
		this.#doConnect(conn);
		return { watched: await watching, sessions: null };
	}

	/**
	 * Disconnect one of a tab's clients from a room's connection. Tears the
	 * connection down when the last tab leaves.
	 */
	async disconnect(channel_name: string, tab_id: string): Promise<void> {
		const conn = this.#connections.get(channel_name);
		if (!conn) return;

		const joins = conn.tabs.get(tab_id) ?? 0;
		if (joins > 1) conn.tabs.set(tab_id, joins - 1);
		else conn.tabs.delete(tab_id);
		if (conn.tabs.size === 0) this.#teardown(conn);
	}

	/** Send a JSON message on a specific org's connection. */
	async send(channel_name: string, message: Record<string, unknown>): Promise<void> {
		const conn = this.#connections.get(channel_name);
		if (!conn?.ws || conn.ws.readyState !== WebSocket.OPEN) {
			throw new DelightError({ message: 'WebSocket not connected', status: 503 });
		}
		conn.ws.send(JSON.stringify(message));
	}

	/**
	 * Something suggests the connection may be stale or newly recoverable — the
	 * network came back, the tab became visible, the device woke up. Tabs call
	 * this; there is no way to hear those events from inside a SharedWorker for
	 * every browser.
	 *
	 * - Not connected: abandon any pending backoff and reconnect right now.
	 * - Looks connected: send a ping and give the server {@link PROBE_TIMEOUT_MS}
	 *   to answer; silence means the socket died while we weren't looking.
	 */
	async nudge(channel_name: string): Promise<void> {
		const conn = this.#connections.get(channel_name);
		if (!conn || conn.intentional_close) return;
		if (
			conn.status !== 'connected' ||
			!conn.ws ||
			conn.ws.readyState !== WebSocket.OPEN
		) {
			if (conn.ws && conn.ws.readyState === WebSocket.CONNECTING) return;
			this.#clearReconnectTimer(conn);
			conn.reconnect_attempts = 0;
			this.#doConnect(conn);
			return;
		}
		if (conn.probe_timer !== null) return;
		const probed = conn.ws;
		const frames_before = conn.frame_count;
		probed.send(PING_MESSAGE);
		conn.probe_timer = setTimeout(() => {
			conn.probe_timer = null;
			if (conn.ws === probed && conn.frame_count === frames_before)
				this.#dropDeadSocket(conn);
		}, PROBE_TIMEOUT_MS);
	}

	/** {@link nudge} every connection — used when the network comes back. */
	nudgeAll(): void {
		for (const name of this.#connections.keys()) void this.nudge(name);
	}

	/** Returns the current connection status for a specific org. */
	async getStatus(channel_name: string): Promise<WorkerStatus> {
		return this.#connections.get(channel_name)?.status ?? 'disconnected';
	}

	// -----------------------------------------------------------------------
	// Private
	// -----------------------------------------------------------------------

	/**
	 * A tab that closes, crashes or reloads never calls `disconnect()`, and this
	 * worker outlives it. Waiting on the lock the tab holds is how the worker
	 * hears that it is gone. Resolves with whether the worker is waiting, so a
	 * tab it cannot watch knows to leave by itself.
	 */
	#watchTab(tab_id: string, tab_lock: string | null): Promise<boolean> {
		if (!tab_lock) return Promise.resolve(false);
		const watching = this.#watched_tabs.get(tab_id);
		if (watching) return watching;
		const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
		if (!locks) return Promise.resolve(false);
		let refused = false;
		const refuse = () => {
			refused = true;
			this.#watched_tabs.delete(tab_id);
		};
		try {
			locks.request(tab_lock, () => this.#tabGone(tab_id)).catch(refuse);
		} catch {
			refuse();
		}
		// A request the worker may not make (opaque origin, bad name) is rejected
		// at once, so its `catch` runs before this microtask does
		const answer = Promise.resolve().then(() => !refused);
		if (!refused) this.#watched_tabs.set(tab_id, answer);
		return answer;
	}

	/** Remove a closed tab from every room, tearing down rooms left empty. */
	#tabGone(tab_id: string): void {
		this.#watched_tabs.delete(tab_id);
		for (const conn of this.#connections.values()) {
			if (conn.tabs.delete(tab_id) && conn.tabs.size === 0) this.#teardown(conn);
		}
	}

	/** Keep {@link Connection.sessions} current from the frames the server sends. */
	#trackSessions(conn: Connection, data: { event?: unknown }): void {
		if (data.event === 'session:list') {
			conn.sessions = (data as SessionListMessage).sessions;
		} else if (!conn.sessions) {
			return;
		} else if (data.event === 'session:connected') {
			const message = data as SessionConnectedMessage;
			conn.sessions = [
				...conn.sessions,
				{
					ws_session_id: message.ws_session_id,
					...(message.meta != null && { meta: message.meta }),
				},
			];
		} else if (data.event === 'session:disconnected') {
			const message = data as SessionDisconnectedMessage;
			conn.sessions = conn.sessions.filter(
				(session) => session.ws_session_id !== message.ws_session_id,
			);
		}
	}

	#doConnect(conn: Connection): void {
		// Clear any ping timer left over from a previous connection attempt
		// (e.g. a socket that errored without ever firing onclose).
		this.#stopPing(conn);
		// A nudge can start a fresh attempt while an old socket is still attached
		// (half-open after sleep). Detach it so its late onclose can't schedule a
		// second, competing reconnect.
		if (conn.ws) {
			const old = conn.ws;
			old.onopen = null;
			old.onmessage = null;
			old.onclose = null;
			old.onerror = null;
			try {
				old.close();
			} catch {
				/* already closed */
			}
			conn.ws = null;
		}
		// The new socket's server sends its own list; until then the old one is stale
		conn.sessions = null;
		this.#setStatus(conn, conn.reconnect_attempts > 0 ? 'reconnecting' : 'connecting');
		const attempt = ++conn.attempt;
		let opened = false;

		try {
			conn.ws = new WebSocket(conn.url);
		} catch {
			this.#scheduleReconnect(conn);
			return;
		}

		conn.ws.onopen = () => {
			opened = true;
			conn.reconnect_attempts = 0;
			conn.last_frame_at = Date.now();
			this.#setStatus(conn, 'connected');
			this.#startPing(conn);
		};

		conn.ws.onmessage = (event: MessageEvent) => {
			conn.last_frame_at = Date.now();
			conn.frame_count++;
			try {
				const data = JSON.parse(event.data as string);
				// Skip pong messages — they're just keep-alive responses
				if (data?.event === 'pong') return;
				if (data) this.#trackSessions(conn, data);
				// Fan out to all tabs listening on this org's channel
				conn.channel.postMessage(data);
			} catch {
				// Ignore unparseable messages
			}
		};

		conn.ws.onclose = () => {
			conn.ws = null;
			this.#stopPing(conn);
			if (!conn.intentional_close) {
				this.#scheduleReconnect(conn);
				if (!opened) void this.#probeAuth(conn, attempt);
			} else {
				this.#setStatus(conn, 'disconnected');
			}
		};

		conn.ws.onerror = () => {
			// Stop pinging immediately — onclose normally fires after this and
			// handles reconnection, but don't rely on it to clear the timer.
			this.#stopPing(conn);
		};
	}

	#teardown(conn: Connection): void {
		conn.intentional_close = true;
		this.#stopPing(conn);
		this.#clearReconnectTimer(conn);
		conn.reconnect_attempts = 0;
		if (conn.ws) {
			conn.ws.onclose = null;
			conn.ws.onerror = null;
			conn.ws.close(1000, 'Client disconnect');
			conn.ws = null;
		}
		this.#setStatus(conn, 'disconnected');
		conn.channel.close();
		this.#connections.delete(conn.channel_name);
	}

	/**
	 * Retries until the server says the session is not allowed (see
	 * {@link #probeAuth}). Giving up after N attempts left a tab that slept
	 * through an outage permanently offline — live updates stopped until a
	 * reload — and a capped backoff already keeps a long outage cheap.
	 */
	#scheduleReconnect(conn: Connection): void {
		this.#clearReconnectTimer(conn);
		// Whoever was here when the socket dropped may be gone by the time it is back
		conn.sessions = null;
		this.#setStatus(conn, 'reconnecting');

		const delay = Math.min(
			BASE_DELAY_MS * Math.pow(2, conn.reconnect_attempts),
			MAX_DELAY_MS,
		);
		const jitter = delay * JITTER_FACTOR * (Math.random() * 2 - 1);
		conn.reconnect_attempts++;
		conn.reconnect_timer = setTimeout(() => {
			conn.reconnect_timer = null;
			this.#doConnect(conn);
		}, delay + jitter);
	}

	/**
	 * A socket that closed without ever opening may have been refused by the
	 * server, and the WebSocket API hides the status of a failed upgrade. Ask
	 * the same URL over plain HTTP: a 401 or 403 means retrying cannot succeed
	 * until the session changes, so the retry loop stops at `'unauthorized'`
	 * until a tab connects again or a nudge arrives. Any other answer, or no
	 * answer, leaves the scheduled reconnect alone. The answer is ignored once
	 * a newer attempt has started.
	 */
	async #probeAuth(conn: Connection, attempt: number): Promise<void> {
		let status: number | undefined;
		try {
			const url = new URL(conn.url);
			if (url.protocol === 'wss:') url.protocol = 'https:';
			else if (url.protocol === 'ws:') url.protocol = 'http:';
			const response = await fetch(url, { method: 'GET', credentials: 'include' });
			status = response.status;
			void response.body?.cancel().catch(() => {});
		} catch {
			return;
		}
		if (status !== 401 && status !== 403) return;
		if (
			conn.attempt !== attempt ||
			conn.intentional_close ||
			conn.ws !== null ||
			this.#connections.get(conn.channel_name) !== conn
		) {
			return;
		}
		this.#clearReconnectTimer(conn);
		conn.reconnect_attempts = 0;
		this.#setStatus(conn, 'unauthorized');
	}

	#clearReconnectTimer(conn: Connection): void {
		if (conn.reconnect_timer !== null) {
			clearTimeout(conn.reconnect_timer);
			conn.reconnect_timer = null;
		}
	}

	#startPing(conn: Connection): void {
		this.#stopPing(conn);
		conn.ping_timer = setInterval(() => {
			if (conn.ws?.readyState !== WebSocket.OPEN) return;
			if (Date.now() - conn.last_frame_at > STALE_AFTER_MS) {
				this.#dropDeadSocket(conn);
				return;
			}
			conn.ws.send(PING_MESSAGE);
		}, PING_INTERVAL_MS);
	}

	/**
	 * The socket is open in name only. Closing a dead TCP connection can take
	 * minutes to fire `onclose`, so detach it and reconnect immediately.
	 */
	#dropDeadSocket(conn: Connection): void {
		if (conn.intentional_close) return;
		this.#stopPing(conn);
		const dead = conn.ws;
		conn.ws = null;
		if (dead) {
			dead.onopen = null;
			dead.onmessage = null;
			dead.onclose = null;
			dead.onerror = null;
			try {
				dead.close(4000, 'No response');
			} catch {
				/* already closed */
			}
		}
		conn.reconnect_attempts = 0;
		this.#scheduleReconnect(conn);
	}

	#stopPing(conn: Connection): void {
		if (conn.ping_timer !== null) {
			clearInterval(conn.ping_timer);
			conn.ping_timer = null;
		}
		if (conn.probe_timer !== null) {
			clearTimeout(conn.probe_timer);
			conn.probe_timer = null;
		}
	}

	#setStatus(conn: Connection, status: WorkerStatus): void {
		conn.status = status;
		this.#announceStatus(conn);
	}

	/**
	 * Broadcast a connection's current status to every tab on its channel, so their
	 * reactive state can follow it. Separate from #setStatus because a tab joining an
	 * existing connection needs to be told the status without anything having changed.
	 */
	#announceStatus(conn: Connection): void {
		conn.channel.postMessage({ event: '__ws_status', status: conn.status });
	}
}

// ---------------------------------------------------------------------------
// Tab ↔ worker calls over postMessage (supports SharedWorker and Worker)
// ---------------------------------------------------------------------------

/** The worker methods a tab can call */
export type WorkerMethod = 'connect' | 'disconnect' | 'send' | 'nudge' | 'getStatus';

/** A tab's call: answered by a {@link WorkerResponse} with the same `id` */
export interface WorkerRequest {
	id: number;
	method: WorkerMethod;
	args: unknown[];
}

/** The method's result, or the error it threw as `DelightError` data */
export type WorkerResponse =
	| { id: number; result: unknown }
	| { id: number; error: DelightErrorData };

/** A MessagePort, a Worker, or a dedicated worker's own global scope */
export interface MessageEndpoint {
	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
	postMessage(message: unknown): void;
	start?(): void;
}

const WORKER_METHODS = new Set<string>([
	'connect',
	'disconnect',
	'send',
	'nudge',
	'getStatus',
] satisfies WorkerMethod[]);

/** Answer the calls a tab makes on `endpoint` by running them on `worker`. */
export function servePort(worker: WebsocketWorker, endpoint: MessageEndpoint): void {
	endpoint.addEventListener('message', (event) => {
		const request = event.data as Partial<WorkerRequest> | null;
		if (typeof request?.id !== 'number') return;
		const { id, method, args } = request;
		void (async () => {
			try {
				if (!method || !WORKER_METHODS.has(method)) {
					throw DelightError.notFound(`Unknown websocket worker method: ${method}`);
				}
				const run = worker[method] as (...call_args: unknown[]) => Promise<unknown>;
				const result = await run.apply(worker, args ?? []);
				endpoint.postMessage({ id, result } satisfies WorkerResponse);
			} catch (error) {
				endpoint.postMessage({
					id,
					error: DelightError.from(error).toJSON(),
				} satisfies WorkerResponse);
			}
		})();
	});
	endpoint.start?.();
}

const worker = new WebsocketWorker();

// Regular Worker mode: the tab talks to this global scope directly
servePort(worker, self as unknown as MessageEndpoint);

// Workers hear the network come back too; reconnect without waiting out a backoff.
self.addEventListener('online', () => worker.nudgeAll());

// SharedWorker mode: each tab connects with its own port
self.addEventListener('connect', (event) => {
	const port = (event as MessageEvent)?.ports?.[0];
	if (port) servePort(worker, port);
});

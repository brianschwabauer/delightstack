import type { DatabaseClientHooks } from '@delightstack/database';
import type {
	WebsocketMessage,
	ConnectionStatus,
	EntityChangeEvent,
	EntityChangedMessage,
	SessionConnectedMessage,
	SessionDisconnectedMessage,
	SessionListMessage,
	ErrorMessage,
	AuthSessionMeta,
	SessionInfo,
} from '../types/index.js';
import { getWsWorker, type WsWorker } from './websocket.worker.init.js';
import type { ConnectResult } from './websocket.worker.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Configuration for the WebsocketClient */
export interface WebsocketClientConfig {
	/** The WebSocket endpoint path (used to build URL from window.location) @default '/api/websocket' */
	path?: string;
	/** Full WebSocket URL override — takes precedence over path. Use for external WS servers. */
	url?: string;
	/**
	 * Whether the app is in dev mode. When true:
	 * - a regular Worker is used instead of a SharedWorker (Vite SSR limitation);
	 * - if no `url` is provided, the client connects directly to the wrangler
	 *   worker at `ws://localhost:${dev_worker_port}${path}` because Vite can't
	 *   proxy WebSocket upgrades through its dev server's RPC proxy.
	 */
	dev?: boolean;
	/** Port of the wrangler dev worker. Used only when `dev` is true. @default 8787 */
	dev_worker_port?: number;
	/**
	 * Query params appended to the WebSocket URL in dev mode. Use to pass
	 * identity/session metadata (e.g. user_id, user_name) to the dev worker,
	 * since SvelteKit's auth handle is bypassed when connecting directly.
	 * Ignored in prod.
	 */
	dev_query?: Record<string, string | undefined>;
}

/** Built-in event names and their message types */
type BuiltinEventMap<Meta extends Record<string, unknown>> = {
	'entity:created': EntityChangedMessage;
	'entity:updated': EntityChangedMessage;
	'entity:deleted': EntityChangedMessage;
	'session:connected': SessionConnectedMessage<Meta>;
	'session:disconnected': SessionDisconnectedMessage<Meta>;
	'session:list': SessionListMessage<Meta>;
	error: ErrorMessage;
	'*': WebsocketMessage;
};

/** Full event map — built-in events merged with app-specific custom events */
type WebsocketEventMap<
	Meta extends Record<string, unknown>,
	Events extends object,
> = BuiltinEventMap<Meta> & Events;

type EventCallback<T = WebsocketMessage> = (message: T) => void;

/**
 * `url` with `query` merged into its search params. `undefined` values are
 * skipped, and a param the query names replaces one the URL already has.
 */
function withQuery(
	url: string,
	query: Record<string, string | undefined> | undefined,
): string {
	const entries = Object.entries(query ?? {}).filter(
		(entry): entry is [string, string] => entry[1] !== undefined,
	);
	if (entries.length === 0) return url;
	let parsed: URL;
	let relative = false;
	try {
		parsed = new URL(url);
	} catch {
		// A relative `url` override: resolve it only to edit its query.
		parsed = new URL(url, 'ws://relative.invalid');
		relative = true;
	}
	for (const [key, value] of entries) parsed.searchParams.set(key, value);
	if (!relative) return parsed.toString();
	return `${url.split('?')[0]}?${parsed.searchParams.toString()}`;
}

// ---------------------------------------------------------------------------
// WebsocketClient
// ---------------------------------------------------------------------------

/**
 * Reactive WebSocket client for Svelte 5.
 * Manages a WebSocket connection via a SharedWorker (shared across browser tabs)
 * and provides event subscription and DatabaseClient integration.
 *
 * The `room` parameter scopes the connection — use an org_id for multi-tenant apps,
 * or any arbitrary string for custom rooms/channels.
 *
 * @typeParam Meta - The session metadata shape. Defaults to `AuthSessionMeta`.
 *   Pass your own type to get typed `meta` access on session events.
 * @typeParam Events - Custom event map for app-specific events.
 *   Keys are event names, values are message types.
 *
 * @example
 * ```ts
 * // With @delightstack/auth (default):
 * const ws = new WebsocketClient({ dev: true });
 * await ws.connect(org_id);
 * ws.on('session:connected', (msg) => {
 *   console.log(msg.meta?.user_name); // typed as string | undefined
 * });
 * console.log(ws.sessions); // reactive list of connected sessions
 *
 * // With custom metadata and typed events:
 * type MyEvents = {
 *   'chat:message': { event: 'chat:message'; text: string; sender: string };
 * };
 * const ws = new WebsocketClient<AuthSessionMeta, MyEvents>();
 * ws.on('chat:message', (msg) => msg.text); // typed!
 * ```
 */
export class WebsocketClient<
	Meta extends Record<string, unknown> = AuthSessionMeta,
	Events extends object = object,
> {
	#config: WebsocketClientConfig;
	#worker: WsWorker | null = null;
	/**
	 * `connect()` and `disconnect()` run one after another through this chain.
	 * Svelte runs an effect's cleanup without awaiting it, so a room switch is
	 * `disconnect()` immediately followed by `connect(next)`; interleaved, both
	 * would tell the worker the old room was left, and a second tab in that room
	 * would lose its connection.
	 */
	#queue: Promise<void> = Promise.resolve();
	#channel: BroadcastChannel | null = null;
	#channel_name: string | null = null;
	#listeners = new Map<string, Set<EventCallback>>();
	#entity_change_listeners = new Set<(event: EntityChangeEvent) => void>();
	#reconnect_listeners = new Set<() => void>();
	/** Whether this room's socket has been connected at least once (so the next connect is a REconnect). */
	#ever_connected = false;
	#remove_wake_listeners: (() => void) | null = null;

	// Reactive state (Svelte 5 runes)
	#status = $state<ConnectionStatus>('disconnected');
	#connected = $derived(this.#status === 'connected');
	#sessions = $state<SessionInfo<Meta>[]>([]);

	/**
	 * Epoch ms when we last transitioned from `connected` to `disconnected`.
	 * `null` before we've ever been connected (or while currently connected).
	 * Used by `isLive` to give the feed a short grace window across
	 * transient drops so IDB-trusting consumers don't refetch on every blip.
	 */
	#disconnected_at: number | null = $state(null);

	/**
	 * How long after a disconnect we still consider the change feed
	 * trustworthy. A drop longer than this means consumers (e.g. the
	 * database client's stale-refresh path) should stop trusting the
	 * local cache and go back to refetching.
	 */
	#live_grace_ms = 60_000;

	/**
	 * Current connection status (reactive). `'unauthorized'` means the server
	 * refused the session with 401 or 403 and reconnecting has stopped; call
	 * `connect()` again (after signing in) or let the tab wake up to retry.
	 */
	get status(): ConnectionStatus {
		return this.#status;
	}

	/** Whether the WebSocket is currently connected (reactive) */
	get connected(): boolean {
		return this.#connected;
	}

	/**
	 * Whether the client believes it has a trustworthy live change feed
	 * right now — `true` when currently connected, or when we were connected
	 * and disconnected less than ~60s ago (transient drop). `false` after a
	 * longer outage or before the first connection. Used by `DatabaseClient`
	 * via `databaseHooks().isLive` to decide whether to skip redundant
	 * network refreshes.
	 */
	get isLive(): boolean {
		if (this.#connected) return true;
		if (this.#disconnected_at == null) return false;
		return Date.now() - this.#disconnected_at < this.#live_grace_ms;
	}

	/** Currently connected sessions (reactive). Auto-updates from session events. */
	get sessions(): readonly SessionInfo<Meta>[] {
		return this.#sessions;
	}

	constructor(config?: WebsocketClientConfig) {
		this.#config = {
			path: '/api/websocket',
			...config,
		};
	}

	/**
	 * Connect to the WebSocket server for the given room.
	 * The room scopes the BroadcastChannel so different rooms are isolated.
	 * Use an org_id for multi-tenant apps, or any string for custom rooms.
	 * Safe to call multiple times — handles room switching automatically.
	 *
	 * `query` params are appended to the connection URL (dev, prod, and an
	 * explicit `url`); `undefined` values are skipped. A WebSocket cannot send
	 * headers, so this is how a tab names its org when two tabs are on two
	 * orgs: `ws.connect(org_id, { query: { org: org_id } })` (the default auth
	 * resolver reads `?org=`). The query belongs to the room: the connection is
	 * keyed by room and shared by every tab on it, so give one room one query.
	 */
	connect(
		room: string,
		options?: { query?: Record<string, string | undefined> },
	): Promise<void> {
		if (typeof window === 'undefined') return Promise.resolve(); // SSR guard
		return this.#enqueue(() => this.#connect(room, options));
	}

	async #connect(
		room: string,
		options: { query?: Record<string, string | undefined> } | undefined,
	): Promise<void> {
		const channel_name = `ws:${room}`;
		const worker = await getWsWorker(this.#config.dev);

		// Already connected to this room — nothing to do, unless the server
		// refused the session: calling connect() again is how an app retries
		// after signing in. A worker that failed was replaced, and the room
		// is joined again on the new one.
		if (this.#channel_name === channel_name && this.#worker === worker) {
			if (this.#status === 'unauthorized') await this.checkConnection();
			return;
		}

		// Leave the previous room. Let go of its name first: a disconnect()
		// called while this waits must not leave it a second time.
		const previous = this.#channel_name;
		const previous_worker = this.#worker;
		this.#channel_name = null;
		if (previous && previous_worker) {
			await previous_worker
				.disconnect(previous, previous_worker.tab_id)
				// A worker that failed took the room with it
				.catch(() => {});
		}
		this.#channel?.close();
		this.#channel = null;

		this.#worker = worker;

		// Build the WebSocket URL. Precedence:
		//   1. explicit `url` override
		//   2. dev mode → direct connection to the wrangler worker at the
		//      configured port, with `room` and any `dev_query` appended
		//      (Vite can't proxy WS upgrades, so we bypass it in dev)
		//   3. prod → wss(s)://<host><path> derived from window.location
		// The connect() `query` is appended to whichever it is.
		const base_url =
			this.#config.url ??
			(() => {
				const path = this.#config.path ?? '/api/websocket';
				if (this.#config.dev) {
					const port = this.#config.dev_worker_port ?? 8787;
					const params = new URLSearchParams();
					params.set('room', room);
					for (const [key, value] of Object.entries(this.#config.dev_query ?? {})) {
						if (value !== undefined) params.set(key, value);
					}
					return `ws://localhost:${port}${path}?${params.toString()}`;
				}
				const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
				return `${protocol}//${window.location.host}${path}`;
			})();
		const url = withQuery(base_url, options?.query);

		this.#channel_name = channel_name;
		this.#ever_connected = false;

		// Set up BroadcastChannel to receive events from the SharedWorker
		this.#channel = new BroadcastChannel(channel_name);
		this.#channel.onmessage = (event: MessageEvent) => {
			const message = event.data as WebsocketMessage;
			if (!message?.event) return;

			// Handle internal status updates from the worker
			if (message.event === '__ws_status') {
				const new_status = (message as unknown as { status: ConnectionStatus }).status;
				const old_status = this.#status;
				this.#status = new_status;

				// Fire transport-level lifecycle events
				if (new_status === 'connected' && old_status !== 'connected') {
					// We're live again — clear the disconnect timestamp so any
					// grace-window check returns to "fully trusted."
					this.#disconnected_at = null;
					this.#dispatch('ws:connected', message);
					if (this.#ever_connected) {
						// Everything sent while the socket was down is gone for good —
						// tell listeners to catch up (DatabaseClient re-syncs).
						this.#dispatch('ws:reconnected', message);
						for (const cb of this.#reconnect_listeners) {
							try {
								cb();
							} catch {
								/* listener errors should not break the chain */
							}
						}
					}
					this.#ever_connected = true;
				} else if (old_status === 'connected' && new_status !== 'connected') {
					// Record the drop so `isLive` can grant a grace period. Covers
					// 'reconnecting' too: the worker goes straight there on a drop.
					this.#disconnected_at = Date.now();
					this.#dispatch('ws:disconnected', message);
				}
				return;
			}

			// Update reactive sessions state before dispatching to listeners
			this.#updateSessions(message);

			// Dispatch to event-specific listeners + wildcard
			this.#dispatch(message.event, message);

			// Map entity events to EntityChangeEvent for DatabaseClient integration
			if (
				message.event === 'entity:created' ||
				message.event === 'entity:updated' ||
				message.event === 'entity:deleted'
			) {
				const entity_msg = message as EntityChangedMessage;
				const type =
					message.event === 'entity:created'
						? 'create'
						: message.event === 'entity:updated'
							? 'update'
							: 'delete';
				const change_event: EntityChangeEvent = {
					type,
					entity_type: entity_msg.entity_type,
					id: entity_msg.id,
					data: entity_msg.data,
					sparse: entity_msg.sparse,
				};
				for (const cb of this.#entity_change_listeners) {
					try {
						cb(change_event);
					} catch {
						/* listener errors should not break the chain */
					}
				}
			}
		};

		// Tell the SharedWorker to connect (joins the room's connection or creates it)
		let result: ConnectResult;
		try {
			result = await worker.connect({
				url,
				channel_name,
				tab_id: worker.tab_id,
				tab_lock: worker.tab_lock,
			});
		} catch (error) {
			// Leave nothing set that would make the next connect() to this room a no-op
			if (this.#channel_name === channel_name) this.#detach();
			throw error;
		}
		// disconnect() was called while the worker answered; it leaves this room
		if (this.#channel_name !== channel_name) return;
		if (result.sessions) {
			// The list the room's socket got when it opened, before this tab joined
			const message: SessionListMessage = {
				event: 'session:list',
				sessions: result.sessions,
			};
			this.#updateSessions(message);
			this.#dispatch(message.event, message);
		}
		this.#watchForWake(room, options, result.watched);
	}

	/** Run `step` after every connect/disconnect queued before it, even failed ones. */
	#enqueue(step: () => Promise<void>): Promise<void> {
		const run = this.#queue.then(step);
		this.#queue = run.catch(() => {});
		return run;
	}

	/**
	 * Ask the worker to check the connection now: reconnect immediately if it is
	 * down, or probe it if it only looks up. Called automatically when the tab
	 * becomes visible, regains focus, or the network comes back — the moments a
	 * long-idle tab is most likely holding a dead socket.
	 */
	async checkConnection(): Promise<void> {
		if (!this.#worker || !this.#channel_name) return;
		try {
			await this.#worker.nudge(this.#channel_name);
		} catch {
			/* worker gone — the next connect() rebuilds it */
		}
	}

	#watchForWake(
		room: string,
		options: { query?: Record<string, string | undefined> } | undefined,
		watched: boolean,
	): void {
		this.#remove_wake_listeners?.();
		if (typeof window === 'undefined') return;
		let last = 0;
		const wake = () => {
			if (document.visibilityState === 'hidden') return;
			// visibilitychange + focus + pageshow often fire together; one check is enough.
			const now = Date.now();
			if (now - last < 1000) return;
			last = now;
			void this.checkConnection();
		};
		// A page restored from the back/forward cache may have lost its place: the
		// browser can let go of its Web Lock while it is cached, and the worker
		// then removed it. A nudge does nothing for a tab the room no longer
		// counts, so join again.
		const show = (event: PageTransitionEvent) => {
			if (!event.persisted) return wake();
			void this.disconnect();
			void this.connect(room, options);
		};
		// When the worker is not watching this tab's Web Lock it cannot tell the
		// tab closed, so leave the room on the way out. That includes going into
		// the back/forward cache, since the page may never come back; if it does,
		// it joins again.
		const leave = (event: PageTransitionEvent) => {
			void this.disconnect();
			if (event.persisted) {
				window.addEventListener('pageshow', () => void this.connect(room, options), {
					once: true,
				});
			}
		};
		window.addEventListener('online', wake);
		window.addEventListener('focus', wake);
		window.addEventListener('pageshow', show);
		document.addEventListener('visibilitychange', wake);
		if (!watched) window.addEventListener('pagehide', leave);
		this.#remove_wake_listeners = () => {
			window.removeEventListener('online', wake);
			window.removeEventListener('focus', wake);
			window.removeEventListener('pageshow', show);
			document.removeEventListener('visibilitychange', wake);
			if (!watched) window.removeEventListener('pagehide', leave);
			this.#remove_wake_listeners = null;
		};
	}

	/**
	 * Disconnect and clean up resources.
	 * Event listeners are preserved so they survive reconnection.
	 * Call `destroy()` for full cleanup including listeners.
	 */
	disconnect(): Promise<void> {
		// Let go of the room now, not after the worker answers: a `connect()`
		// called right after this must not find the old room still set.
		const left = this.#detach();
		return this.#enqueue(async () => {
			// A connect() queued ahead of this call joined its room after the
			// detach above; this disconnect covers it too.
			const late = this.#detach();
			const worker = this.#worker;
			if (!worker) return;
			for (const channel_name of [left, late]) {
				if (!channel_name) continue;
				// A worker that failed took the room with it
				await worker.disconnect(channel_name, worker.tab_id).catch(() => {});
			}
		});
	}

	/** Drop the current room's channel and state, returning its channel name. */
	#detach(): string | null {
		const channel_name = this.#channel_name;
		this.#remove_wake_listeners?.();
		if (this.#status === 'connected') this.#disconnected_at = Date.now();
		this.#channel?.close();
		this.#channel = null;
		this.#channel_name = null;
		this.#sessions = [];
		this.#status = 'disconnected';
		return channel_name;
	}

	/**
	 * Full teardown — disconnects and removes all event listeners.
	 * Use when the WebsocketClient instance is being disposed of entirely.
	 */
	async destroy(): Promise<void> {
		await this.disconnect();
		this.#listeners.clear();
		this.#entity_change_listeners.clear();
		this.#reconnect_listeners.clear();
	}

	/**
	 * Listen for a specific event type. Returns an unsubscribe function.
	 * Use `'*'` to listen for all events.
	 *
	 * @example
	 * ```ts
	 * const unsub = ws.on('session:connected', (msg) => {
	 *   console.log('User connected:', msg.meta?.user_name);
	 * });
	 *
	 * // Transport lifecycle
	 * ws.on('ws:connected', () => console.log('WebSocket connected'));
	 * ws.on('ws:disconnected', () => console.log('WebSocket disconnected'));
	 * // Connected again after a drop — anything sent meanwhile was missed
	 * ws.on('ws:reconnected', () => refetchWhatMatters());
	 *
	 * // Wildcard — receives any WebsocketMessage
	 * ws.on('*', (msg) => console.log(msg.event));
	 * ```
	 */
	on<K extends keyof WebsocketEventMap<Meta, Events>>(
		event: K,
		callback: EventCallback<WebsocketEventMap<Meta, Events>[K]>,
	): () => void;
	on(event: string, callback: EventCallback): () => void;
	on(event: string, callback: EventCallback): () => void {
		let set = this.#listeners.get(event);
		if (!set) {
			set = new Set();
			this.#listeners.set(event, set);
		}
		set.add(callback);
		return () => {
			set!.delete(callback);
			if (set!.size === 0) this.#listeners.delete(event);
		};
	}

	/**
	 * Listen for a specific event type once. The listener auto-removes after first invocation.
	 * Returns an unsubscribe function in case you need to cancel before the event fires.
	 */
	once<K extends keyof WebsocketEventMap<Meta, Events>>(
		event: K,
		callback: EventCallback<WebsocketEventMap<Meta, Events>[K]>,
	): () => void;
	once(event: string, callback: EventCallback): () => void;
	once(event: string, callback: EventCallback): () => void {
		const unsub = this.on(event, (message) => {
			unsub();
			callback(message);
		});
		return unsub;
	}

	/**
	 * Send a message to the server.
	 * The message must have an `event` field.
	 */
	async send(message: WebsocketMessage): Promise<void> {
		if (!this.#worker || !this.#channel_name) throw new Error('WebSocket not connected');
		await this.#worker.send(this.#channel_name, message as Record<string, unknown>);
	}

	// -----------------------------------------------------------------------
	// DatabaseClient integration
	// -----------------------------------------------------------------------

	/**
	 * Returns hooks compatible with `DatabaseClientConfig.hooks`.
	 * Wire this into your DatabaseClient to enable real-time entity sync.
	 *
	 * When a WebSocket `entity:created/updated/deleted` event arrives,
	 * it triggers the DatabaseClient to sync the affected entity type
	 * from the server (via `/api/sync`), keeping local data and all
	 * reactive searches up to date.
	 *
	 * @example
	 * ```ts
	 * const ws = new WebsocketClient();
	 * const db = new DatabaseClient({
	 *   tables,
	 *   db_name: `org:${org_id}`,
	 *   hooks: ws.databaseHooks(),
	 * });
	 * ```
	 */
	// Typed as the contract from @delightstack/database, so a drift between the
	// two packages is a compile error here rather than a runtime mismatch.
	databaseHooks(): Required<DatabaseClientHooks> {
		return {
			onEntityChange: () => {
				// No-op: when the local DatabaseClient performs a CRUD operation,
				// the server-side DatabaseServer already broadcasts the entity change
				// via ws().entityChanged(). No need to duplicate from the client.
			},
			onSubscribe: (callback) => {
				this.#entity_change_listeners.add(callback);
				return () => {
					this.#entity_change_listeners.delete(callback);
				};
			},
			// Lets DatabaseClient skip the worker's safety-net stale refresh
			// while the websocket is live (or just briefly dropped): change
			// events are flowing in, so IDB is the source of truth.
			isLive: () => this.isLive,
			// The change feed only carries what happens while connected; after a
			// drop the database pulls the gap with a catch-up sync.
			onReconnect: (callback) => {
				this.#reconnect_listeners.add(callback);
				return () => {
					this.#reconnect_listeners.delete(callback);
				};
			},
		};
	}

	// -----------------------------------------------------------------------
	// Private
	// -----------------------------------------------------------------------

	#updateSessions(message: WebsocketMessage): void {
		if (message.event === 'session:list') {
			const msg = message as SessionListMessage;
			this.#sessions = msg.sessions.map((s) => ({
				ws_session_id: s.ws_session_id,
				...(s.meta != null && { meta: s.meta as Meta }),
			}));
		} else if (message.event === 'session:connected') {
			const msg = message as SessionConnectedMessage;
			this.#sessions = [
				...this.#sessions,
				{
					ws_session_id: msg.ws_session_id,
					...(msg.meta != null && { meta: msg.meta as Meta }),
				},
			];
		} else if (message.event === 'session:disconnected') {
			const msg = message as SessionDisconnectedMessage;
			this.#sessions = this.#sessions.filter(
				(s) => s.ws_session_id !== msg.ws_session_id,
			);
		}
	}

	#dispatch(event_name: string, message: WebsocketMessage): void {
		const listeners = this.#listeners.get(event_name);
		if (listeners) {
			for (const cb of listeners) {
				try {
					cb(message);
				} catch {
					/* listener errors should not break the chain */
				}
			}
		}

		// Dispatch to wildcard listeners (skip for wildcard itself to avoid double-fire)
		if (event_name !== '*') {
			const wildcard = this.#listeners.get('*');
			if (wildcard) {
				for (const cb of wildcard) {
					try {
						cb(message);
					} catch {
						/* listener errors should not break the chain */
					}
				}
			}
		}
	}
}

import { DurableObject } from 'cloudflare:workers';
import { DelightError, generateID } from '@delightstack/utilities';
import type { DatabaseBroadcast, DatabaseBroadcastChange } from '@delightstack/database';
import type {
	WebsocketMessage,
	WebsocketSessionMeta,
	EntityChangedMessage,
	SessionListMessage,
	AuthSessionMeta,
} from '../types/index.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Configuration for the WebsocketServer Durable Object.
 * @typeParam Meta - The session metadata shape. Defaults to `AuthSessionMeta`.
 */
export interface WebsocketServerConfig<
	Meta extends Record<string, unknown> = AuthSessionMeta,
> {
	/**
	 * Handler for incoming client messages. Return a message to send back, or void.
	 * Only called for messages that are not handled internally (ping/pong is automatic).
	 */
	onMessage?: (
		message: WebsocketMessage,
		session: WebsocketSessionMeta<Meta>,
		server: WebsocketServer<Meta>,
	) => WebsocketMessage | void | Promise<WebsocketMessage | void>;

	/**
	 * Called after a new WebSocket connection is fully set up
	 * (session:list sent, session:connected broadcast).
	 * Use for side effects like logging, analytics, or database writes.
	 */
	onConnect?: (
		session: WebsocketSessionMeta<Meta>,
		server: WebsocketServer<Meta>,
	) => void | Promise<void>;

	/**
	 * Called after a WebSocket disconnects and session:disconnected is broadcast.
	 * The session metadata is still available for cleanup logic.
	 */
	onDisconnect?: (
		session: WebsocketSessionMeta<Meta>,
		server: WebsocketServer<Meta>,
	) => void | Promise<void>;

	/**
	 * Outbound gate for entity-change broadcasts. Return `false` to withhold
	 * this event from that session; `true` (or no filter at all) keeps the
	 * broadcast-to-everyone behaviour. Only `entity:*` events pass through it —
	 * presence (`session:*`) and custom broadcasts are unaffected.
	 *
	 * Staleness caveat: session metadata (including any `permission` bits) is
	 * captured at connect time and restored from the hibernation attachment, so
	 * a role change only takes effect when that client reconnects: when its
	 * session expires (`expires_at`), or right away if the app calls
	 * {@link WebsocketServer.closeUser} when it changes the role.
	 *
	 * A filter that throws withholds the event from that one session and is
	 * logged once per broadcast; the remaining sessions are unaffected.
	 *
	 * `data` and `sparse` are the payload the event would deliver, so a filter
	 * can decide by owner without a database read. Both are absent on a
	 * delete, and `data` is absent when the database runs with
	 * `broadcast_data: false`. Treat them as read-only: every admitted session
	 * receives the same serialized message.
	 */
	filterEntityChange?: (
		change: {
			action: 'created' | 'updated' | 'deleted';
			entity_type: string;
			id: string | number;
			data?: Record<string, unknown>;
			sparse?: Record<string, unknown>;
		},
		session: WebsocketSessionMeta<Meta>,
	) => boolean;

	/**
	 * Rate limit for incoming client messages (token bucket).
	 * @default { max_tokens: 30, refill_every_seconds: 10 }
	 */
	rate_limit?: {
		max_tokens?: number;
		refill_every_seconds?: number;
		/**
		 * Event names — or prefixes ending in `':'` — that bypass the standard
		 * bucket and use a separate, more generous "ephemeral" bucket. Intended
		 * for high-frequency, low-stakes traffic such as presence cursor updates
		 * (e.g. `['presence:']`). When omitted, all events share the standard
		 * bucket and behavior is unchanged.
		 */
		ephemeral_events?: string[];
		/** Max tokens for the ephemeral bucket. @default 60 */
		ephemeral_max_tokens?: number;
		/**
		 * Seconds per refilled token in the ephemeral bucket. The default, 1/30,
		 * refills 30 tokens a second: enough for a presence cursor sending every
		 * 45 ms, with room for bursts.
		 * @default 1 / 30
		 */
		ephemeral_refill_every_seconds?: number;
	};

	/**
	 * Maximum size (in bytes) of an incoming text message.
	 * Oversized messages are rejected with an error before parsing.
	 * @default 65536 (64KB)
	 */
	max_message_bytes?: number;
}

// ---------------------------------------------------------------------------
// WebsocketServer Durable Object
// ---------------------------------------------------------------------------

interface Env {
	[key: string]: unknown;
}

/**
 * WebSocket Durable Object that manages real-time connections for a room.
 * One instance per room/org — all connections belong to the same scope.
 *
 * Uses the Cloudflare Hibernation API for efficient connection management
 * and automatic ping/pong keep-alive.
 *
 * @typeParam Meta - The session metadata shape. Defaults to `AuthSessionMeta`.
 *
 * @example
 * ```ts
 * // With @delightstack/auth (default metadata):
 * export class WebsocketDO extends WebsocketServer {
 *   constructor(ctx: DurableObjectState, env: Env) {
 *     super({}, ctx, env);
 *   }
 * }
 *
 * // With lifecycle hooks:
 * export class WebsocketDO extends WebsocketServer {
 *   constructor(ctx: DurableObjectState, env: Env) {
 *     super({
 *       onConnect: (session) => console.log(`${session.meta?.user_name} joined`),
 *       onDisconnect: (session) => console.log(`${session.meta?.user_name} left`),
 *       onMessage: (msg, session) => console.log(msg.event),
 *     }, ctx, env);
 *   }
 * }
 * ```
 */
export class WebsocketServer<Meta extends Record<string, unknown> = AuthSessionMeta>
	extends DurableObject<Env>
	// The broadcast half of the database↔websocket contract — implementing it
	// here makes any drift in entityChanged() a compile error.
	implements DatabaseBroadcast
{
	private sessions = new Map<WebSocket, WebsocketSessionMeta<Meta>>();
	private config: WebsocketServerConfig<Meta>;

	// In-memory token bucket rate limiter (per ws_session_id)
	private rate_limit_buckets = new Map<string, { count: number; last_refill: number }>();

	// Separate, more generous bucket for high-frequency ephemeral events
	private ephemeral_buckets = new Map<string, { count: number; last_refill: number }>();

	constructor(config: WebsocketServerConfig<Meta>, ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.config = config;

		// Automatic ping/pong for keep-alive during hibernation
		this.ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair(
				JSON.stringify({ event: 'ping' }),
				JSON.stringify({ event: 'pong' }),
			),
		);

		// Recover sessions from hibernation
		this.ctx.getWebSockets().forEach((ws) => {
			try {
				const meta = ws.deserializeAttachment();
				if (meta) this.sessions.set(ws, { ...meta });
			} catch {
				// Corrupt/unreadable attachment — close the connection gracefully
				// so the client reconnects with fresh session metadata.
				this.sessions.delete(ws);
				try {
					ws.close(1011, 'Invalid session state');
				} catch {
					// Already closed — nothing to do
				}
			}
		});
	}

	// -----------------------------------------------------------------------
	// WebSocket lifecycle (Hibernation API callbacks)
	// -----------------------------------------------------------------------

	async webSocketMessage(
		ws: WebSocket,
		raw_message: string | ArrayBuffer,
	): Promise<void> {
		if (typeof raw_message !== 'string') {
			return this.sendError(ws, 'Binary messages are not supported', 400);
		}

		// Reject oversized messages before parsing. UTF-16 string length is a
		// lower bound on UTF-8 byte length, so this never allocates the payload.
		const max_message_bytes = this.config.max_message_bytes ?? 65_536;
		if (raw_message.length > max_message_bytes) {
			return this.sendError(
				ws,
				`Message too large (max ${max_message_bytes} bytes)`,
				413,
			);
		}

		const session = this.sessions.get(ws);
		if (!session) return;
		if (isExpired(session, Date.now())) {
			this.endSessions([[ws, session]], 4001, 'Session expired');
			return;
		}

		let parsed: Record<string, unknown>;
		try {
			parsed = JSON.parse(raw_message);
		} catch {
			return this.sendError(ws, 'Could not parse message', 400);
		}

		if (!parsed?.event || typeof parsed.event !== 'string') {
			return this.sendError(ws, 'Message missing event field', 400);
		}

		// Rate limit incoming messages. High-frequency, low-stakes events (e.g.
		// presence cursor updates) use a separate, more generous bucket so they
		// neither starve nor get starved by regular traffic.
		const allowed = this.isEphemeralEvent(parsed.event)
			? this.consumeEphemeralToken(session.ws_session_id)
			: this.consumeRateToken(session.ws_session_id);
		if (!allowed) {
			return this.sendError(ws, 'Too many messages. Please slow down.', 429);
		}

		// Delegate to app-provided handler (parsed is validated to have a string event field)
		if (this.config.onMessage) {
			const response = await this.config.onMessage(
				parsed as WebsocketMessage,
				session,
				this,
			);
			if (response) {
				this.send(ws, response);
			}
		}
	}

	async webSocketClose(
		ws: WebSocket,
		_code: number,
		_reason: string,
		_wasClean: boolean,
	): Promise<void> {
		await this.handleDisconnect(ws);
	}

	async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
		await this.handleDisconnect(ws);
	}

	// -----------------------------------------------------------------------
	// Fetch handler (upgrade requests from createWebsocketHandle)
	// -----------------------------------------------------------------------

	async fetch(request: Request): Promise<Response> {
		const headers = request.headers;

		// Only handle WebSocket upgrade requests
		if (headers.get('Upgrade') !== 'websocket') {
			return new Response(JSON.stringify({ status: 404, message: 'Not found' }), {
				status: 404,
				headers: { 'Content-Type': 'application/json' },
			});
		}

		// Session metadata is passed as JSON by createWebsocketHandle().
		// The DO trusts this header because it is only reachable via the CF binding.
		const raw_meta = headers.get('X-WS-Meta');
		let incoming_meta: Omit<WebsocketSessionMeta<Meta>, 'ws_session_id'> = {};
		if (raw_meta) {
			try {
				incoming_meta = JSON.parse(raw_meta);
			} catch {
				return DelightError.badRequest('Invalid session metadata').toResponse();
			}
		}

		// Expired connections leave before the newcomer is told who is here.
		this.sweepExpired();

		const ws_session_id = generateID();
		const webSocketPair = new WebSocketPair();
		const [client, server] = Object.values(webSocketPair);

		this.ctx.acceptWebSocket(server);

		const session_meta: WebsocketSessionMeta<Meta> = {
			...incoming_meta,
			ws_session_id,
		};

		// Snapshot the existing connections BEFORE registering the new one, so
		// the session:connected notification targets a stable list even if other
		// connections are added/removed while messages are being sent.
		const existing_sockets = this.ctx
			.getWebSockets()
			.filter((ws) => ws !== server && this.sessions.has(ws));

		this.sessions.set(server, session_meta);
		server.serializeAttachment(session_meta);

		// Send the new connection a list of all currently active sessions
		const active = this.getActiveSessions();
		this.send(server, {
			event: 'session:list',
			sessions: active.map((s) => sessionFields(s)),
		} satisfies SessionListMessage);

		// Notify existing connections about the new user
		if (existing_sockets.length > 0) {
			const connected_message = {
				event: 'session:connected',
				...sessionFields(session_meta),
				num_connections: active.length,
			} satisfies WebsocketMessage;
			for (const ws of existing_sockets) {
				this.send(ws, connected_message);
			}
		}

		if (this.config.onConnect) {
			await this.config.onConnect(session_meta, this);
		}

		return new Response(null, { status: 101, webSocket: client });
	}

	// -----------------------------------------------------------------------
	// Public API (called via RPC from DatabaseServer or app code)
	// -----------------------------------------------------------------------

	/**
	 * Called by DatabaseServer after a create/update/delete to broadcast
	 * the entity change to all connected WebSocket clients — or, when
	 * `filterEntityChange` is configured, to the subset it admits.
	 */
	entityChanged(
		action: 'created' | 'updated' | 'deleted',
		entity_type: string,
		id: string | number,
		data?: unknown,
		sparse?: unknown,
	): void {
		const message: WebsocketMessage = {
			event: `entity:${action}` as EntityChangedMessage['event'],
			entity_type,
			id,
			data: data as Record<string, unknown> | undefined,
			sparse: sparse as Record<string, unknown> | undefined,
		};
		const filter = this.config.filterEntityChange;
		if (!filter) {
			this.broadcast(message);
			return;
		}

		const change = {
			action,
			entity_type,
			id,
			data: data as Record<string, unknown> | undefined,
			sparse: sparse as Record<string, unknown> | undefined,
		};
		let logged_filter_error = false;
		this.deliver(message, (_ws, session) => {
			try {
				return filter(change, session) !== false;
			} catch (error) {
				// Withhold from this session only — one bad filter call must not
				// cost the rest of the room their event.
				if (!logged_filter_error) {
					logged_filter_error = true;
					console.error('filterEntityChange threw; withholding event', error);
				}
				return false;
			}
		});
	}

	/**
	 * Batched form of {@link entityChanged}: one RPC per DatabaseServer flush.
	 * Clients still receive one frame per change — the wire protocol is
	 * unchanged, only the DO-to-DO call count shrinks.
	 */
	entitiesChanged(changes: DatabaseBroadcastChange[]): void {
		for (const change of changes) {
			this.entityChanged(
				change.action,
				change.entity_type,
				change.id,
				change.data,
				change.sparse,
			);
		}
	}

	/** Broadcast a message to all connected clients. Optionally exclude one connection. */
	broadcast(message: WebsocketMessage, exclude?: WebSocket): void {
		this.deliver(message, (ws) => ws !== exclude);
	}

	/**
	 * Send a message to every connection of one user (`meta.user_id`): all of
	 * their tabs and devices in this room. Returns how many received it.
	 */
	sendToUser(user_id: string, message: WebsocketMessage): number {
		return this.deliver(
			message,
			(_ws, session) => metaField(session, 'user_id') === user_id,
		);
	}

	/** Send a message to one connection, by its `ws_session_id`. Returns whether it was sent. */
	sendToSession(ws_session_id: string, message: WebsocketMessage): boolean {
		return (
			this.deliver(message, (_ws, session) => session.ws_session_id === ws_session_id) > 0
		);
	}

	/**
	 * Close every connection of one user (`meta.user_id`), for when they lose
	 * access to this room: removed from the org, say. Their clients reconnect
	 * and are authorized again, which a removed user fails. Returns how many
	 * connections were closed.
	 */
	closeUser(user_id: string): number {
		return this.endSessions(
			this.liveSessions().filter(
				([, session]) => metaField(session, 'user_id') === user_id,
			),
			4003,
			'Access revoked',
		);
	}

	/**
	 * Close the connections opened under one sign-in (`meta.user_session_id`),
	 * for when that session is revoked or signs out. Returns how many were closed.
	 */
	closeUserSession(user_session_id: string): number {
		return this.endSessions(
			this.liveSessions().filter(
				([, session]) => metaField(session, 'user_session_id') === user_session_id,
			),
			4003,
			'Access revoked',
		);
	}

	/** Send a message to a specific connection. */
	send(ws: WebSocket, message: WebsocketMessage): void {
		const session = this.sessions.get(ws);
		if (session && isExpired(session, Date.now())) {
			this.endSessions([[ws, session]], 4001, 'Session expired');
			return;
		}
		try {
			ws.send(JSON.stringify(message));
		} catch {
			// Dead connection — ignore
		}
	}

	/** Returns metadata for all active sessions. */
	getActiveSessions(): WebsocketSessionMeta<Meta>[] {
		return this.ctx
			.getWebSockets()
			.filter(
				(ws) =>
					this.sessions.has(ws) &&
					ws.readyState !== WebSocket.CLOSED &&
					ws.readyState !== WebSocket.CLOSING,
			)
			.map((ws) => this.sessions.get(ws)!);
	}

	// -----------------------------------------------------------------------
	// Private
	// -----------------------------------------------------------------------

	/**
	 * Send `message` to every live connection `admit` accepts, serialized once.
	 * Expired connections are closed first; connections that turn out to be
	 * dead are dropped. The rest of the room hears about both.
	 * Returns how many connections received the message.
	 */
	private deliver(
		message: WebsocketMessage,
		admit: (ws: WebSocket, session: WebsocketSessionMeta<Meta>) => boolean,
	): number {
		this.sweepExpired();
		// Serialize ONCE and reuse: a per-session JSON.stringify would scale the
		// cost of every write with the size of the room.
		const serialized = JSON.stringify(message);
		const dead: WebsocketSessionMeta<Meta>[] = [];
		let delivered = 0;
		for (const [ws, session] of this.liveSessions()) {
			if (!admit(ws, session)) continue;
			try {
				ws.send(serialized);
				delivered++;
			} catch {
				this.forget(ws, session);
				dead.push(session);
			}
		}
		this.announceDisconnected(dead);
		return delivered;
	}

	/** Every connection with session metadata, in socket order. */
	private liveSessions(): Array<[WebSocket, WebsocketSessionMeta<Meta>]> {
		const live: Array<[WebSocket, WebsocketSessionMeta<Meta>]> = [];
		for (const ws of this.ctx.getWebSockets()) {
			const session = this.sessions.get(ws);
			if (session) live.push([ws, session]);
		}
		return live;
	}

	/**
	 * Close every connection whose session has expired. The session metadata
	 * (permissions included) was captured at connect time; past `expires_at`
	 * it is no longer vouched for, so the client has to reconnect and be
	 * authorized again before it receives anything else.
	 */
	private sweepExpired(): void {
		const now = Date.now();
		const expired = this.liveSessions().filter(([, session]) => isExpired(session, now));
		if (expired.length > 0) this.endSessions(expired, 4001, 'Session expired');
	}

	/** Close these connections, drop them from the room and tell everyone else. */
	private endSessions(
		targets: Array<[WebSocket, WebsocketSessionMeta<Meta>]>,
		code: number,
		reason: string,
	): number {
		for (const [ws, session] of targets) {
			this.forget(ws, session);
			try {
				ws.close(code, reason);
			} catch {
				// Already closed — nothing to do
			}
		}
		this.announceDisconnected(targets.map(([, session]) => session));
		return targets.length;
	}

	/** Remove a connection from the room's bookkeeping. */
	private forget(ws: WebSocket, session: WebsocketSessionMeta<Meta>): void {
		this.sessions.delete(ws);
		this.rate_limit_buckets.delete(session.ws_session_id);
		this.ephemeral_buckets.delete(session.ws_session_id);
	}

	/**
	 * Tell the remaining connections about sessions that left without a close
	 * frame reaching {@link handleDisconnect} first (non-recursive: a send that
	 * fails here is cleaned up on the next delivery), and run `onDisconnect`.
	 */
	private announceDisconnected(sessions: WebsocketSessionMeta<Meta>[]): void {
		if (sessions.length === 0) return;
		const remaining = this.liveSessions();
		for (const session of sessions) {
			const notice = JSON.stringify({
				event: 'session:disconnected',
				...sessionFields(session),
				num_connections: remaining.length,
			});
			for (const [ws] of remaining) {
				try {
					ws.send(notice);
				} catch {
					// Already dead — cleaned up on the next delivery
				}
			}
			if (this.config.onDisconnect) {
				Promise.resolve(this.config.onDisconnect(session, this)).catch((error) =>
					console.error('onDisconnect threw', error),
				);
			}
		}
	}

	private async handleDisconnect(ws: WebSocket): Promise<void> {
		const session = this.sessions.get(ws);
		this.sessions.delete(ws);
		if (session) {
			this.rate_limit_buckets.delete(session.ws_session_id);
			this.ephemeral_buckets.delete(session.ws_session_id);
			this.broadcast({
				event: 'session:disconnected',
				...sessionFields(session),
				num_connections: this.getActiveSessions().length,
			});
			if (this.config.onDisconnect) {
				await this.config.onDisconnect(session, this);
			}
		}
	}

	private sendError(ws: WebSocket, message: string, status: number): void {
		try {
			ws.send(JSON.stringify({ event: 'error', message, status }));
		} catch {
			// Connection already dead — nothing to do
		}
	}

	/** Whether an event uses the separate, more generous ephemeral rate bucket. */
	private isEphemeralEvent(event: string): boolean {
		const events = this.config.rate_limit?.ephemeral_events;
		if (!events || events.length === 0) return false;
		return events.some(
			(entry) => event === entry || (entry.endsWith(':') && event.startsWith(entry)),
		);
	}

	/** Standard token bucket. Returns true if the request is allowed. */
	private consumeRateToken(key: string): boolean {
		return this.consumeBucket(
			this.rate_limit_buckets,
			key,
			this.config.rate_limit?.max_tokens ?? 30,
			this.config.rate_limit?.refill_every_seconds ?? 10,
		);
	}

	/** Generous token bucket for high-frequency ephemeral events. */
	private consumeEphemeralToken(key: string): boolean {
		return this.consumeBucket(
			this.ephemeral_buckets,
			key,
			this.config.rate_limit?.ephemeral_max_tokens ?? 60,
			this.config.rate_limit?.ephemeral_refill_every_seconds ?? 1 / 30,
		);
	}

	/**
	 * Token bucket rate limiter against a given bucket map. Returns true if the
	 * request is allowed. Cleans up stale buckets to prevent memory leaks.
	 */
	private consumeBucket(
		buckets: Map<string, { count: number; last_refill: number }>,
		key: string,
		max_tokens: number,
		refill_every_seconds: number,
	): boolean {
		const now = Date.now();

		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = { count: max_tokens, last_refill: now };
		} else {
			const refill = Math.floor(
				(now - bucket.last_refill) / (refill_every_seconds * 1000),
			);
			if (refill > 0) {
				bucket.count = Math.min(bucket.count + refill, max_tokens);
				bucket.last_refill += refill * refill_every_seconds * 1000;
			}
		}

		// Consume one token. A denied message takes nothing: an empty bucket
		// stays at zero, so the sender is allowed again as soon as one token
		// refills rather than after paying back every message it was refused.
		const allowed = bucket.count > 0;
		if (allowed) bucket.count--;
		buckets.set(key, bucket);

		// Clean up stale buckets (older than 10 minutes)
		if (buckets.size > 100) {
			for (const [k, b] of buckets.entries()) {
				if (b.last_refill < now - 600_000) {
					buckets.delete(k);
				}
			}
		}

		return allowed;
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Whether a session's authorization has run out. */
function isExpired(
	session: WebsocketSessionMeta<Record<string, unknown>>,
	now: number,
): boolean {
	return typeof session.expires_at === 'number' && now >= session.expires_at;
}

/** A field of a session's `meta`, whatever the app's meta shape is. */
function metaField(
	session: WebsocketSessionMeta<Record<string, unknown>>,
	field: string,
): unknown {
	return (session.meta as Record<string, unknown> | undefined)?.[field];
}

/** Extract session fields for broadcast messages (omits internal-only fields like `room`) */
function sessionFields(s: WebsocketSessionMeta<Record<string, unknown>>) {
	return {
		ws_session_id: s.ws_session_id,
		...(s.meta != null && { meta: s.meta }),
	};
}

import type { AuthSessionMeta, WebsocketMessage } from '@delightstack/websocket/types';
import type { WebsocketServerConfig } from '@delightstack/websocket/server';
import type {
	PeerPresence,
	PresenceUser,
	PresenceUpdateMessage,
	PresenceRemoveMessage,
	PresenceRequestMessage,
	PresenceSnapshotMessage,
	PresenceReactionMessage,
} from '../types/index.js';

/**
 * Event prefixes that should use the websocket server's generous "ephemeral"
 * rate bucket. Pass to `rate_limit.ephemeral_events` so high-frequency cursor
 * updates aren't throttled by the standard limit.
 */
export const PRESENCE_EPHEMERAL_EVENTS = ['presence:'];

type Handlers<Meta extends Record<string, unknown>> = Pick<
	WebsocketServerConfig<Meta>,
	'onMessage' | 'onDisconnect'
>;

export interface PresenceServerOptions<
	Meta extends Record<string, unknown> = AuthSessionMeta,
> {
	/** Chained handler for non-presence messages. */
	onMessage?: WebsocketServerConfig<Meta>['onMessage'];
	/** Chained handler run after presence cleanup on disconnect. */
	onDisconnect?: WebsocketServerConfig<Meta>['onDisconnect'];
}

/**
 * Server-side presence support for the `@delightstack/websocket` Durable Object.
 *
 * Returns `onMessage` / `onDisconnect` handlers that:
 * - relay `presence:*` messages room-wide,
 * - keep an in-memory snapshot so a newcomer's `presence:request` is answered
 *   instantly (delivered only to the requester), and
 * - emit `presence:remove` for a connection's presences when it closes.
 *
 * Every relayed presence id is prefixed with the sender's connection,
 * `${ws_session_id}:${presence_id}`. That makes a connection's presences
 * derivable from its session id alone, so a close after a hibernation wake
 * (which empties every in-memory map) still removes them, and a client can only
 * ever update or remove its own. The `user` on an update or reaction is pinned
 * to the session's identity: `user.id` always comes from `session.meta.user_id`,
 * and `name` / `image` from `user_name` / `user_image` when the session has them.
 *
 * Pair with `rate_limit.ephemeral_events: PRESENCE_EPHEMERAL_EVENTS` so cursor
 * updates use the generous bucket.
 *
 * The snapshot map is in-memory (per Durable Object) and intentionally not
 * persisted: it is rebuilt as clients re-announce after a hibernation wake, and
 * client-side TTL is the ultimate backstop.
 *
 * @example
 * ```ts
 * export class WebsocketDO extends WebsocketServer {
 *   constructor(ctx: DurableObjectState, env: Env) {
 *     const presence = createPresenceServer();
 *     super(
 *       {
 *         onMessage: presence.onMessage,
 *         onDisconnect: presence.onDisconnect,
 *         rate_limit: { ephemeral_events: PRESENCE_EPHEMERAL_EVENTS },
 *       },
 *       ctx,
 *       env,
 *     );
 *   }
 * }
 * ```
 */
export function createPresenceServer<
	Meta extends Record<string, unknown> = AuthSessionMeta,
>(options: PresenceServerOptions<Meta> = {}): Handlers<Meta> {
	/** Latest state per scoped presence id (one per remote tab). */
	const snapshot = new Map<string, PeerPresence>();

	return {
		onMessage: (message, session, server) => {
			switch (message.event) {
				case 'presence:update': {
					const m = message as unknown as PresenceUpdateMessage;
					const relayed: PresenceUpdateMessage = {
						...m,
						presence_id: scopedId(session, m.presence_id),
						user: pinUser(m.user, session),
					};
					snapshot.set(relayed.presence_id, {
						presence_id: relayed.presence_id,
						user: relayed.user,
						state: relayed.state,
						clock: relayed.clock,
						t: relayed.t,
					});
					server.broadcast(relayed as unknown as WebsocketMessage);
					return;
				}
				case 'presence:remove': {
					// Scoped to the sender, so it can only ever name its own presence.
					const m = message as unknown as PresenceRemoveMessage;
					const presence_id = scopedId(session, m.presence_id);
					snapshot.delete(presence_id);
					server.broadcast({
						event: 'presence:remove',
						presence_id,
					} satisfies PresenceRemoveMessage as unknown as WebsocketMessage);
					return;
				}
				case 'presence:reaction': {
					const m = message as unknown as PresenceReactionMessage;
					server.broadcast({
						...m,
						presence_id: scopedId(session, m.presence_id),
						user: pinUser(m.user, session),
					} satisfies PresenceReactionMessage as unknown as WebsocketMessage);
					return;
				}
				case 'presence:request': {
					const m = message as unknown as PresenceRequestMessage;
					const requester = scopedId(session, m.presence_id);
					const peers = [...snapshot.values()].filter((p) => p.presence_id !== requester);
					// Returned value is delivered only to the requesting connection.
					return {
						event: 'presence:snapshot',
						peers,
					} satisfies PresenceSnapshotMessage as unknown as WebsocketMessage;
				}
				default:
					return options.onMessage?.(message, session, server);
			}
		},

		onDisconnect: async (session, server) => {
			// Derived from the session id, not from a map: after a hibernation wake
			// the snapshot is empty but this connection's peers are still on
			// every client's screen.
			const prefix = `${session.ws_session_id}:`;
			// oxlint-disable-next-line no-useless-spread -- the loop deletes from `snapshot`, so it walks a copy
			for (const presence_id of [...snapshot.keys()]) {
				if (presence_id.startsWith(prefix)) snapshot.delete(presence_id);
			}
			server.broadcast({
				event: 'presence:remove',
				presence_id: prefix,
				ws_session_id: session.ws_session_id,
			} satisfies PresenceRemoveMessage as unknown as WebsocketMessage);
			await options.onDisconnect?.(session, server);
		},
	};
}

/** A presence id as relayed: prefixed with the connection that sent it. */
function scopedId(session: { ws_session_id: string }, presence_id: unknown): string {
	return `${session.ws_session_id}:${typeof presence_id === 'string' ? presence_id : ''}`;
}

/**
 * The sender's `user`, with what the session vouches for written over it. The
 * id is always the session's; a name or avatar only when the session has one,
 * since session metadata often carries no avatar at all.
 */
function pinUser(
	user: PresenceUser,
	session: { meta?: Record<string, unknown> },
): PresenceUser {
	const meta = session.meta;
	const id = meta?.user_id;
	if (typeof id !== 'string' || !id) return user;
	const name = meta?.user_name;
	const image = meta?.user_image;
	return {
		...user,
		id,
		...(typeof name === 'string' && name ? { name } : {}),
		...(typeof image === 'string' && image ? { image } : {}),
	};
}

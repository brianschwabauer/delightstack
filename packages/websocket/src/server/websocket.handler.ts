import type { RequestEvent } from '@sveltejs/kit';
import type { WebsocketSessionMeta, AuthSessionMeta } from '../types/index.js';

/**
 * SvelteKit's `Handle`, written out: SvelteKit 2 exports the type from `@sveltejs/kit`
 * and SvelteKit 3 from `@sveltejs/kit/hooks`, and this package works with both.
 */
type Handle = (input: {
	event: RequestEvent;
	resolve: (event: RequestEvent) => Response | Promise<Response>;
}) => Response | Promise<Response>;

// ---------------------------------------------------------------------------
// Minimal auth locals shape (used by default authorize behavior)
// ---------------------------------------------------------------------------

/** Subset of AuthLocals that the default authorize behavior needs */
interface WebsocketAuthLocals {
	/** The decoded session JWT; `exp` is its expiry in epoch seconds */
	session: { exp?: number } | null;
	user: {
		id: string;
		name: string;
		user_auth_id: string;
		user_session_id: string;
	} | null;
	org_id: string | null;
	org: {
		permissions: number;
	} | null;
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** What `authorize` returns to admit a connection */
type AuthorizedSession = Omit<
	WebsocketSessionMeta<Record<string, unknown>>,
	'ws_session_id'
>;

/** Options for `createWebsocketHandle()` */
export interface WebsocketHandleOptions {
	/**
	 * The URL path to intercept for WebSocket upgrades.
	 * @default '/api/websocket'
	 */
	path?: string;

	/**
	 * Returns the WebSocket Durable Object stub for an authorized upgrade.
	 * `session_meta` is what `authorize` returned: pick the Durable Object from
	 * `session_meta.room`, never from the request, so a client cannot join a
	 * room it was not authorized for by editing the URL. The handle passes
	 * `session_meta` on to the DO in an internal header.
	 * Return undefined if no WebSocket is available.
	 *
	 * @example
	 * ```ts
	 * getWebsocket: (event, session_meta) => {
	 *   if (!session_meta.room) return undefined;
	 *   const platform = event.platform as App.Platform;
	 *   return platform.env.WS.get(platform.env.WS.idFromName(session_meta.room));
	 * }
	 * ```
	 */
	getWebsocket: (
		event: RequestEvent,
		session_meta: AuthorizedSession,
	) => { fetch: typeof fetch } | undefined;

	/**
	 * Origins, besides the request's own, allowed to open a socket from a
	 * browser (e.g. `['https://admin.example.com']`). A handshake carries
	 * cookies but is not covered by SvelteKit's CSRF check, so an upgrade with
	 * any other `Origin` is refused with 403. An upgrade with no `Origin`
	 * header did not come from a browser page and is allowed.
	 */
	allowed_origins?: string[];

	/**
	 * Custom authorization callback. Return session metadata to allow the
	 * connection, or undefined to reject with 401.
	 *
	 * When omitted, the default behavior checks `@delightstack/auth` locals
	 * (`locals.session`, `locals.user`, `locals.org_id`, `locals.org`).
	 *
	 * @example
	 * ```ts
	 * authorize: (event) => {
	 *   const token = event.url.searchParams.get('token');
	 *   const user = verifyToken(token);
	 *   if (!user) return undefined;
	 *   return { room: 'my-room', meta: { user_id: user.id, role: user.role } };
	 * }
	 * ```
	 */
	authorize?: (
		event: RequestEvent,
	) => AuthorizedSession | undefined | Promise<AuthorizedSession | undefined>;
}

// ---------------------------------------------------------------------------
// Handle
// ---------------------------------------------------------------------------

/**
 * Creates a SvelteKit Handle that intercepts WebSocket upgrade requests
 * and forwards them to a WebSocket Durable Object.
 *
 * By default, uses `@delightstack/auth` locals for authorization. Provide
 * a custom `authorize` callback to use your own auth logic.
 *
 * @example
 * ```ts
 * // With @delightstack/auth (default): the room is the org from auth locals
 * const websocketHandle = createWebsocketHandle({
 *   getWebsocket: (event, session_meta) => {
 *     if (!session_meta.room) return undefined;
 *     const platform = event.platform as App.Platform;
 *     return platform.env.WS.get(platform.env.WS.idFromName(session_meta.room));
 *   },
 * });
 *
 * // Standalone with custom auth: authorize decides the room
 * const websocketHandle = createWebsocketHandle({
 *   authorize: (event) => {
 *     const user = verifyMyAuth(event);
 *     const room = event.url.searchParams.get('room');
 *     if (!user || !room || !userMayJoin(user, room)) return undefined;
 *     return { room, meta: { user_id: user.id, user_name: user.name } };
 *   },
 *   getWebsocket: (event, session_meta) => {
 *     if (!session_meta.room) return undefined;
 *     const platform = event.platform as App.Platform;
 *     return platform.env.WS.get(platform.env.WS.idFromName(session_meta.room));
 *   },
 * });
 * ```
 */
export function createWebsocketHandle(options: WebsocketHandleOptions): Handle {
	const path = options.path ?? '/api/websocket';
	// As origins, so case and a trailing slash in the option do not matter
	const allowed_origins = new Set<string>();
	for (const entry of options.allowed_origins ?? []) {
		try {
			allowed_origins.add(new URL(entry).origin);
		} catch {
			/* not a URL: it can match no Origin header */
		}
	}

	return async ({ event, resolve }) => {
		if (event.url.pathname !== path) return resolve(event);

		const upgrade = event.request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
		if (upgrade && !originAllowed(event, allowed_origins)) {
			return new Response(
				JSON.stringify({ status: 403, message: 'Origin is not allowed' }),
				{ status: 403, headers: { 'Content-Type': 'application/json' } },
			);
		}

		// Authorize before looking for an upgrade. The client worker cannot see
		// the status of a refused upgrade, so after a failed attempt it asks the
		// same URL over plain HTTP; a 401 here is what stops it retrying.
		const session_meta = options.authorize
			? await options.authorize(event)
			: defaultAuthorize(event);

		if (!session_meta) {
			return new Response(JSON.stringify({ status: 401, message: 'Unauthorized' }), {
				status: 401,
				headers: { 'Content-Type': 'application/json' },
			});
		}

		// An authorized request that is not an upgrade is not ours to answer
		if (!upgrade) return resolve(event);

		const ws_stub = options.getWebsocket(event, session_meta);
		if (!ws_stub) {
			return new Response(
				JSON.stringify({ status: 503, message: 'WebSocket not available' }),
				{ status: 503, headers: { 'Content-Type': 'application/json' } },
			);
		}

		// Forward the upgrade request to the DO with session metadata in a header.
		// The DO trusts this header because it is only reachable via the CF binding.
		const forward_headers = new Headers(event.request.headers);
		forward_headers.set('X-WS-Meta', JSON.stringify(session_meta));

		return ws_stub.fetch(event.request.url, {
			headers: forward_headers,
			method: event.request.method,
		});
	};
}

/**
 * No `Origin` means no browser page sent the request, so there is nothing to
 * defend against; otherwise the origin must be on the request's own host or
 * be one the app listed.
 */
function originAllowed(event: RequestEvent, allowed_origins: Set<string>) {
	const origin = event.request.headers.get('Origin');
	if (!origin) return true;
	let parsed: URL;
	try {
		parsed = new URL(origin);
	} catch {
		return false;
	}
	if (allowed_origins.has(parsed.origin)) return true;
	// Host, not the whole origin: behind a TLS-terminating proxy (and in
	// `vite dev` behind one) the request URL reads `http:` while the page's
	// Origin is `https:`. The other way round is a downgrade: a network
	// attacker can serve an `http:` page on the same host when there is no HSTS.
	if (parsed.protocol === 'http:' && event.url.protocol === 'https:') return false;
	return parsed.host === event.url.host;
}

// ---------------------------------------------------------------------------
// Default authorize (uses @delightstack/auth locals)
// ---------------------------------------------------------------------------

function defaultAuthorize(
	event: RequestEvent,
): Omit<WebsocketSessionMeta<AuthSessionMeta>, 'ws_session_id'> | undefined {
	const locals = event.locals as WebsocketAuthLocals;

	if (!locals.session || !locals.user || !locals.org_id || !locals.org) {
		return undefined;
	}

	return {
		room: locals.org_id,
		// The permissions below are only as current as this token: once it
		// expires, the connection has to be authorized again.
		...(typeof locals.session.exp === 'number'
			? { expires_at: locals.session.exp * 1000 }
			: {}),
		meta: {
			user_id: locals.user.id,
			user_name: locals.user.name,
			user_auth_id: locals.user.user_auth_id,
			user_session_id: locals.user.user_session_id,
			permission: locals.org.permissions,
		},
	};
}

import type { RequestEvent } from '@sveltejs/kit';
import type { AuthConfig, ResolvedAuthConfig } from './auth.config.js';
import type { AuthDatabaseServer } from './auth.db.server.js';
import type { AuthClientData } from '../client/auth.client.svelte.js';
import {
	decodePermissions,
	type SessionToken,
	type UserSessionMeta,
} from '../types/index.js';
import { DelightError } from '@delightstack/utilities';
import { decodeJwt, extractJwtRefreshToken } from './jwt.server.js';
import { matchRoute } from './auth.routes.js';
import {
	getSessionCookie,
	setSessionCookie,
	deleteSessionCookie,
	serializeSessionCookie,
	serializeDeleteSessionCookie,
	getPreferencesCookie,
	setPreferencesCookie,
	serializePreferencesCookie,
	getOrgStateCookie,
	setOrgStateCookie,
	serializeOrgStateCookie,
	deleteOrgStateCookie,
} from '../sveltekit/cookies.js';
import { defineAuthConfig } from './auth.config.js';
import { describeUserAgent } from './user-agent.js';

/**
 * SvelteKit's `Handle`, written out: SvelteKit 2 exports the type from `@sveltejs/kit`
 * and SvelteKit 3 from `@sveltejs/kit/hooks`, and this package works with both.
 */
type Handle = (input: {
	event: RequestEvent;
	resolve: (event: RequestEvent) => Response | Promise<Response>;
}) => Response | Promise<Response>;

/** Generic auth server type — the subset of AuthDatabaseServer used by the handler */
export type AuthServer = DurableObjectStub<
	Omit<
		AuthDatabaseServer,
		'alarm' | 'webSocketMessage' | 'webSocketClose' | 'webSocketError' | 'fetch' | 'Rpc'
	>
>;

/** Options for `createAuthHandle()` */
export interface AuthHandleOptions<Config extends AuthConfig> {
	/** The auth configuration */
	config: Config;

	/**
	 * Get the auth server instance.
	 * Returns a DurableObjectStub or compatible RPC interface.
	 */
	getAuthServer: (event: RequestEvent) => AuthServer;

	/** Whether the app is building (static build step) @default false */
	building?: boolean;
}

/** Auth-related properties populated on `event.locals` by the auth handler */
export interface AuthLocals {
	/** The decoded session token (null if not authenticated) */
	session: SessionToken<'auth'> | null;

	/** The raw JWT string (null if not authenticated) */
	jwt: string | null;

	/** Convenience user accessor (null if not authenticated) */
	user: {
		id: string;
		name: string;
		email: string;
		/** The user's profile image, from the session token. Absent when they have none */
		image?: string;
		verified: boolean;
		user_auth_id: string;
		user_session_id: string;
	} | null;

	/** The current organization ID (resolved from URL params/query/header/auto-select) */
	org_id: string | null;

	/** Current org info from the session token */
	org: {
		id: string;
		name: string;
		permissions: number;
		db?: string;
		entitlements?: number;
	} | null;

	/**
	 * Whether the signed-in user's session token grants `org_admin_permission` in the
	 * current org (`org_id`). False with no session, no org, or no membership claim.
	 *
	 * It is the permission bit only. The auth routes also let the org's owner through,
	 * but the token doesn't carry the owner, so an owner whose admin bit was taken away
	 * reads `false` here. Owners get the bit when they create the org or receive it by
	 * transfer, so this only matters after their permission was changed. Check
	 * `auth.getOrg(org_id).owner_id` when ownership must count.
	 *
	 * `undefined` when `org_admin_permission` is not one of the configured
	 * `permissions`: the app has no admin permission, so nobody could ever hold it.
	 */
	is_org_admin: boolean | undefined;

	/**
	 * Global user preferences (from signed preferences cookie).
	 * Persists across signouts and is synced to the user DB for cross-device access.
	 */
	preferences: Record<string, unknown>;

	/**
	 * Per-org state for the current org (from signed org state cookie).
	 * Cleared on signout. NOT synced to DB — intended for caching org data like org name.
	 */
	org_state: Record<string, unknown>;

	/**
	 * Merge updates into the user preferences cookie. Set a value to null/undefined to remove it.
	 * Changes are automatically persisted to both the signed cookie and the user DB.
	 */
	setPreferences: (updates: Record<string, unknown>) => void;

	/**
	 * Merge updates into the current org's state cookie. Set a value to null/undefined to remove it.
	 * Changes are written to the signed cookie only (not synced to DB).
	 */
	setOrgState: (updates: Record<string, unknown>) => void;

	/** Pre-built serialized auth data for passing to the client via +layout.server.ts */
	auth_client_data: AuthClientData;

	/** User session metadata (IP, geo, user agent) */
	meta: UserSessionMeta;

	/** The auth server instance */
	auth: AuthServer;
}

/** Extract UserSessionMeta from the request */
function extractMeta(event: RequestEvent): UserSessionMeta {
	const request = event.request;
	// Where Cloudflare says the visitor is: on `platform` in SvelteKit 2, on the request itself
	// in SvelteKit 3, whose Cloudflare adapter has no `platform`.
	type Located = { cf?: Record<string, string> };
	const cf = (event.platform as Located | undefined)?.cf ?? (request as Located).cf;

	const user_agent = request.headers.get('User-Agent') || undefined;

	// getClientAddress throws when there is no address to read: in `vite dev` it
	// reads the socket at call time, and a client that already hung up has none;
	// prerendering has none either. Leave it unset rather than failing the request
	// (it keys rate limits, so never substitute a made-up address).
	let ip_address: string | undefined;
	try {
		ip_address = event.getClientAddress?.() || undefined;
	} catch {
		ip_address = undefined;
	}

	return {
		ip_address,
		city: cf?.city || undefined,
		country: cf?.country || undefined,
		latitude: cf?.latitude || undefined,
		longitude: cf?.longitude || undefined,
		region: cf?.region || cf?.regionCode || undefined,
		timezone: cf?.timezone || undefined,
		user_agent,
		...describeUserAgent(user_agent),
	};
}

/**
 * The `typ` claim of a JWT, read without verifying it. Only call it on a token whose
 * signature already checked out (decodeJwt reports expiry only after the signature).
 */
function readJwtType(jwt: string): unknown {
	try {
		const payload = jwt.split('.')[1].replace(/_/g, '/').replace(/-/g, '+');
		return (JSON.parse(atob(payload)) as { typ?: unknown }).typ;
	} catch {
		return undefined;
	}
}

/** Verify CSRF by checking Origin/Referer headers */
function verifyCsrf(event: RequestEvent, config: ResolvedAuthConfig): boolean {
	const method = event.request.method;
	if (method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') return true;

	if (config.csrf === false) return true;

	const origin = event.request.headers.get('Origin');
	const referer = event.request.headers.get('Referer');
	const host = event.url.origin;

	const allowed_origins =
		typeof config.csrf === 'object' ? config.csrf.allowed_origins || [] : [];

	if (origin) {
		if (origin === host) return true;
		if (allowed_origins.includes(origin)) return true;
		return false;
	}

	if (referer) {
		try {
			const referer_origin = new URL(referer).origin;
			if (referer_origin === host) return true;
			if (allowed_origins.includes(referer_origin)) return true;
		} catch {
			// invalid referer
		}
		return false;
	}

	// No Origin or Referer — allow for non-browser clients
	return true;
}

/**
 * Default org_id resolver.
 * Priority: URL params (org_id) > query (?org=) > header (Org-ID) > auto-select (single org).
 * Verifies the user has access to the resolved org.
 */
function defaultResolveOrgId(
	event: RequestEvent,
	session: SessionToken<'auth'> | null,
): string | null {
	const { url, request } = event;
	const params = event.params;

	// Priority: URL params > query > header > auto-select
	let org_id: string | null =
		params.org_id || url.searchParams.get('org') || request.headers.get('Org-ID') || null;

	// Tokens with no permission bits are not memberships (defensive — newer
	// servers never issue them, but older tokens may still be in flight).
	const orgs = session?.org || {};
	const member_org_ids = Object.keys(orgs).filter((id) => (orgs[id]?.p ?? 0) > 0);

	// Auto-select if user has exactly one org
	if (!org_id && session && member_org_ids.length === 1) {
		org_id = member_org_ids[0];
	}

	// Verify user has access to this org
	if (org_id && session && !member_org_ids.includes(org_id)) {
		org_id = null;
	}

	if (org_id === 'null') org_id = null;

	return org_id;
}

/**
 * Creates a SvelteKit Handle function for authentication.
 * Composable with SvelteKit's sequence().
 */
export function createAuthHandle<Config extends AuthConfig>(
	options: AuthHandleOptions<Config>,
): Handle {
	const config = defineAuthConfig(options.config) as ResolvedAuthConfig;

	return async ({ event, resolve }) => {
		// 1. Skip during static builds
		if (options.building) {
			return resolve(event);
		}

		// 1b. Dev behind a TLS-terminating proxy (e.g. Caddy → Vite over http):
		// SvelteKit builds event.url from the plain-http hop, so the browser's
		// https Origin fails the CSRF check and OAuth callbacks, email links and
		// passkey origins come out as http://. Trust X-Forwarded-Proto in dev
		// only; in production the platform hands over the real URL.
		if (
			config.dev &&
			event.url.protocol === 'http:' &&
			event.request.headers.get('x-forwarded-proto') === 'https'
		) {
			event.url.protocol = 'https:';
		}

		// 2. Extract meta
		const meta = extractMeta(event);

		// 3. Initialize auth server (lazy)
		let _cached_auth: AuthServer | undefined;
		const getAuth = () => {
			if (!_cached_auth) {
				_cached_auth = options.getAuthServer(event);
			}
			return _cached_auth;
		};

		// 4. Extract JWT from: cookie > Authorization header > ?auth= query param
		// (query param is opt-in: URLs leak into Referer headers, browser
		// history, and server logs, so it must never be a default token source)
		const cookie_jwt = getSessionCookie(event.cookies, config);
		let jwt: string | undefined =
			cookie_jwt ||
			event.request.headers.get('Authorization')?.match(/Bearer\s+([^\s;]+)/)?.[1] ||
			(config.allow_query_token ? event.url.searchParams.get('auth') : null) ||
			undefined;

		// 5. Decode JWT and refresh if expired. A rotation only happens where the new token
		// is sure to reach the client, once per request:
		// - A token from the header or query rotates only on the refresh route, whose body
		//   hands the new one back. Anywhere else it would leave only as a Set-Cookie header
		//   that such a client ignores, and the old token it keeps sending would soon count
		//   as reuse and end the session. Elsewhere it is no session.
		// - A cookie token rotates on any request but two: a WebSocket upgrade, whose
		//   response can't be relied on to carry a cookie, and an auth route, since the
		//   routes that rotate (refresh, org switch...) do it themselves with this token.
		//   Those read the session's current claims instead and leave the cookie as it is.
		const base_path = config.base_path;
		const pathname = event.url.pathname;
		const is_refresh_request =
			event.request.method === 'POST' && pathname === `${base_path}/session/refresh`;
		const is_auth_route = pathname.startsWith(base_path);
		const is_upgrade =
			event.request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
		let session: SessionToken<'auth'> | null = null;
		let session_rotated = false;
		/** The session came from `readSessionClaims`: `jwt` is still the expired token */
		let claims_only = false;
		/** The refresh failed for a reason other than the token being refused */
		let keep_cookie = false;
		if (jwt) {
			try {
				const decoded = await decodeJwt<'auth'>(config.secret, jwt);
				if (decoded.typ === 'auth') {
					session = decoded;
				}
			} catch (error: unknown) {
				const apiErr = DelightError.is(error) ? error : DelightError.from(error);
				// Only a session token refreshes into a session. The other signed tokens
				// (sign-in links, resets, verifications) expire for good
				const refreshable =
					apiErr.detail === 'auth/expired' && readJwtType(jwt) === 'auth';
				const rotate = refreshable && !!cookie_jwt && !is_upgrade && !is_auth_route;
				const read_claims =
					refreshable && (cookie_jwt ? is_upgrade || is_auth_route : is_refresh_request);
				if (rotate || read_claims) {
					try {
						const jti = extractJwtRefreshToken(jwt);
						// The expired token itself goes along: only the session's current token
						// rotates it, and an older one presented again ends the session
						if (rotate) {
							const refreshed = await getAuth().refreshSession(jti, meta, jwt);
							jwt = refreshed.jwt;
							session = refreshed.decoded_jwt as SessionToken<'auth'>;
							session_rotated = true;
						} else {
							session = (await getAuth().readSessionClaims(
								jti,
								jwt,
							)) as SessionToken<'auth'>;
							claims_only = true;
						}
					} catch (refresh_error: unknown) {
						// Only a refusal means the token is done for: the Durable Object's 404
						// for a session that is gone, or its 401 for a deleted account.
						// Anything else, an unreachable Durable Object say, leaves the cookie
						// for the next request to try again
						const refusal_status = DelightError.from(refresh_error).status;
						keep_cookie = refusal_status !== 404 && refusal_status !== 401;
						jwt = undefined;
						session = null;
					}
				} else {
					jwt = undefined;
					session = null;
				}
			}
		}

		// 6. Update session cookie
		if (session && jwt) {
			const current_cookie = getSessionCookie(event.cookies, config);
			if (!claims_only && current_cookie !== jwt) {
				setSessionCookie(event.cookies, config, jwt);
			}
		} else if (!keep_cookie) {
			const has_cookie = !!getSessionCookie(event.cookies, config);
			if (has_cookie) {
				deleteSessionCookie(event.cookies, config);
			}
		}

		// 7. Read preferences cookie (always — persists across signouts for things like dark mode)
		let preferences = await getPreferencesCookie(event.cookies, config, config.secret);
		let preferences_dirty = false;
		let preferences_persist = false; // when true, flush also writes to user DB for cross-device sync

		// 8. Resolve org_id (custom resolver or default: URL params > query > header > auto-select)
		const resolveOrgId = config.resolveOrgId ?? defaultResolveOrgId;
		const org_id = resolveOrgId(event, session);

		// 9. Read org state cookie for current org
		const org_state = org_id
			? await getOrgStateCookie(event.cookies, config, config.secret, org_id)
			: {};
		let org_state_dirty = false;

		// 10. Build user convenience object
		const user = session
			? {
					id: session.uid,
					name: session.name,
					email: session.email,
					...(session.image ? { image: session.image } : {}),
					verified: session.verified,
					user_auth_id: session.sub,
					user_session_id: session.jti,
				}
			: null;

		// 11. Build org object (map short token keys to developer-facing names)
		const org_token = session && org_id ? session.org?.[org_id] : undefined;
		const org =
			org_token && org_id
				? {
						id: org_id,
						name: org_token.n,
						permissions: org_token.p,
						db: org_token.d,
						entitlements: org_token.e,
					}
				: null;
		// The admin permission bit in the token. The org routes' admin check reads the
		// Durable Object instead, so a member demoted since the token was issued still
		// reads true here until it refreshes. Left undefined when the app defines no such
		// permission, so code that only restricts known non-admins (the billing routes)
		// doesn't lock every member out.
		const is_org_admin = !(config.permissions as readonly string[]).includes(
			config.org_admin_permission,
		)
			? undefined
			: org
				? decodePermissions(config.permissions, org.permissions).includes(
						config.org_admin_permission,
					)
				: false;

		// 12. Build setState closures
		const setPreferences = (updates: Record<string, unknown>) => {
			for (const [key, value] of Object.entries(updates)) {
				if (value === undefined || value === null) {
					delete preferences[key];
				} else {
					preferences[key] = value;
				}
			}
			preferences_dirty = true;
			preferences_persist = true;
		};

		const setOrgState = (updates: Record<string, unknown>) => {
			if (!org_id) return;
			for (const [key, value] of Object.entries(updates)) {
				if (value === undefined || value === null) {
					delete org_state[key];
				} else {
					org_state[key] = value;
				}
			}
			org_state_dirty = true;
		};

		// 13. Populate event.locals with AuthLocals
		const locals: AuthLocals = {
			session,
			jwt: jwt || null,
			user,
			org_id,
			org,
			is_org_admin,
			preferences,
			org_state,
			setPreferences,
			setOrgState,
			// No raw token: this is serialized into the page, where any script could read
			// what the HttpOnly cookie keeps from it
			auth_client_data: {
				session,
				org_id,
				preferences,
				org_state,
				permissions: config.permissions,
				entitlements: config.entitlements,
			},
			meta,
			get auth() {
				return getAuth();
			},
		};
		// defineProperties, not Object.assign: assign invokes the `auth` getter, which builds
		// the auth server on every request — and on a prerenderable route, where the adapter's
		// stand-in env throws on any binding access, that turns every page into a 500
		Object.defineProperties(event.locals, Object.getOwnPropertyDescriptors(locals));

		// 14. Check if URL matches auth routes. Step 5 never rotates on these paths, so the
		// cookie only changes when the route itself issues a token
		if (is_auth_route) {
			const route_path = pathname.slice(base_path.length) || '/';
			const method = event.request.method;

			const match = matchRoute(method, route_path);
			if (match) {
				// Verify CSRF on mutating requests
				if (!verifyCsrf(event, config)) {
					return new Response(
						JSON.stringify({
							code: 'csrf_failed',
							message: 'CSRF verification failed',
							status: 403,
						}),
						{ status: 403, headers: { 'Content-Type': 'application/json' } },
					);
				}

				// Merge route params into event.params
				Object.assign(event.params, match.params);

				/**
				 * Starts the session a route just created: sets the session cookie and restores
				 * the user's saved preferences. Routes that redirect (the OAuth callback) call
				 * this themselves, since there's no JSON body for the check below to read.
				 */
				const applySession = async (
					session_jwt: string,
					decoded_jwt?: { uid?: string },
				) => {
					setSessionCookie(event.cookies, config, session_jwt);

					// Restore preferences from DB on sign-in (DB wins on conflict for cross-device sync)
					if (!decoded_jwt?.uid) return;
					try {
						const db_prefs = (await getAuth().getUserPreferences(
							decoded_jwt.uid,
						)) as Record<string, unknown>;
						if (Object.keys(db_prefs).length > 0) {
							preferences = { ...preferences, ...db_prefs };
							preferences_dirty = true;
							// preferences_persist stays false — no need to write back what we just read
						}
					} catch {
						/* ignore DB errors */
					}
				};

				// The token's claims couldn't be read just now (step 5), which says nothing about
				// the session. Without this the refresh route would answer 401, as if it had ended
				if (is_refresh_request && keep_cookie) {
					return new DelightError({
						message: `Can't refresh the session right now`,
						status: 503,
					}).toResponse();
				}

				let response = await match.handler({
					event,
					config,
					auth: getAuth(),
					locals,
					meta,
					applySession,
				});

				// After route: update session cookie from response JWT
				if (
					response.status >= 200 &&
					response.status < 300 &&
					response.headers.get('Content-Type')?.includes('application/json')
				) {
					try {
						const cloned = response.clone();
						const data = (await cloned.json()) as Record<string, unknown>;
						if (data.jwt && typeof data.jwt === 'string') {
							await applySession(data.jwt, data.decoded_jwt as { uid?: string });
							// The cookie now carries the token. Left in the body, any script on the
							// page could fetch it and read what HttpOnly keeps from it
							if (!config.session.return_token) {
								delete data.jwt;
								const headers = new Headers(response.headers);
								headers.delete('Content-Length');
								response = new Response(JSON.stringify(data), {
									status: response.status,
									statusText: response.statusText,
									headers,
								});
							}
						}
					} catch {
						// ignore parse errors
					}
				}

				// On signout: clear session + org state cookies (preferences persist across signouts)
				if (
					route_path === '/signout' &&
					(response.status === 204 || response.status === 302)
				) {
					deleteSessionCookie(event.cookies, config);
					// Delete all org state cookies (caching only — not persisted to DB)
					if (session) {
						for (const oid of Object.keys(session.org || {})) {
							deleteOrgStateCookie(event.cookies, config, oid);
							response.headers.append(
								'Set-Cookie',
								await serializeOrgStateCookie(config, config.secret, oid, {}),
							);
						}
					}
					// Preferences cookie is intentionally kept — it persists across signouts
					// so users don't lose settings like dark mode. Preferences are also synced
					// to the user DB, so they restore automatically on sign-in from any device.
					preferences_dirty = false;
					preferences_persist = false;
					org_state_dirty = false;
				}

				// A refused refresh means the session is over (404: it is gone, 401: its account
				// is), though its token may not have expired yet. Left in place, the cookie
				// would go on reading as signed in until then, and an app that sends the person
				// to its sign-in page would be sent straight back
				if (is_refresh_request && (response.status === 404 || response.status === 401)) {
					deleteSessionCookie(event.cookies, config);
				}

				// Flush dirty cookies before returning auth route response.
				// SvelteKit only adds event.cookies to responses that go through
				// resolve(), and auth routes return their own Response — so every
				// cookie written here also needs its Set-Cookie header appended by
				// hand, or the write is silently lost.
				if (preferences_dirty) {
					await setPreferencesCookie(event.cookies, config, config.secret, preferences);
					response.headers.append(
						'Set-Cookie',
						await serializePreferencesCookie(config, config.secret, preferences),
					);
					preferences_dirty = false;
				}
				if (preferences_persist && session) {
					try {
						await getAuth().setUserPreferences(session.uid, preferences);
					} catch {
						/* ignore */
					}
					preferences_persist = false;
				}
				if (org_state_dirty && org_id) {
					await setOrgStateCookie(
						event.cookies,
						config,
						config.secret,
						org_id,
						org_state,
					);
					response.headers.append(
						'Set-Cookie',
						await serializeOrgStateCookie(config, config.secret, org_id, org_state),
					);
				}

				// Only a token that changed goes back. Setting the one the request arrived with
				// could put back a token that a parallel refresh replaced meanwhile, and once
				// that one is past its grace window the next refresh ends the session
				const final_jwt = getSessionCookie(event.cookies, config);
				if (final_jwt) {
					if (final_jwt !== cookie_jwt) {
						response.headers.append(
							'Set-Cookie',
							serializeSessionCookie(config, final_jwt),
						);
					}
				} else if (session) {
					// Session was deleted during this request (e.g. signout)
					response.headers.append('Set-Cookie', serializeDeleteSessionCookie(config));
				}
				return response;
			}
		}

		// 15. Not an auth route — resolve normally
		let response = await resolve(event);

		// 16. Post-resolve: intercept 500 JSON responses and normalize
		if (
			response.status === 500 &&
			response.headers.get('content-type')?.startsWith('application/json')
		) {
			// Read from a clone, so a body that isn't JSON leaves this response intact
			try {
				const body: unknown = await response.clone().json();
				const normalized = DelightError.from(body).toResponse();
				// The cookies SvelteKit wrote, a rotated session token among them, would
				// otherwise be lost with the original
				for (const cookie of response.headers.getSetCookie()) {
					normalized.headers.append('Set-Cookie', cookie);
				}
				response = normalized;
			} catch {
				// not JSON: keep the original
			}
		}

		// 17. Flush what loads, actions, endpoints and later handles wrote through
		// `locals.setPreferences` / `locals.setOrgState`. SvelteKit adds `event.cookies`
		// to the response inside `resolve` (and refuses `cookies.set` once it returns),
		// so these go on the response as Set-Cookie headers.
		const set_cookies: string[] = [];
		// The token step 5 rotated, too: a later handle that answered by itself (a sync or
		// CRUD route, say) skipped SvelteKit's cookie pipeline, and without it the browser
		// keeps the replaced token, which ends the session once its grace window is over
		const session_cookie_prefix = `${config.cookies.session_name}=`;
		if (
			session_rotated &&
			jwt &&
			!response.headers
				.getSetCookie()
				.some((cookie) => cookie.startsWith(session_cookie_prefix))
		) {
			set_cookies.push(serializeSessionCookie(config, jwt));
		}
		if (preferences_dirty) {
			set_cookies.push(
				await serializePreferencesCookie(config, config.secret, preferences),
			);
			preferences_dirty = false;
		}
		if (preferences_persist && session) {
			try {
				await getAuth().setUserPreferences(session.uid, preferences);
			} catch {
				/* ignore */
			}
			preferences_persist = false;
		}
		if (org_state_dirty && org_id) {
			set_cookies.push(
				await serializeOrgStateCookie(config, config.secret, org_id, org_state),
			);
		}
		return appendSetCookies(response, set_cookies);
	};
}

/**
 * Appends Set-Cookie headers to a response. A response straight from `fetch` or
 * `Response.redirect()` has immutable headers, so it's copied into one that takes them.
 * A WebSocket upgrade goes back untouched: a copy would lose its `webSocket`, and the
 * Response constructor refuses status 101.
 */
function appendSetCookies(response: Response, set_cookies: string[]): Response {
	if (!set_cookies.length) return response;
	if (
		response.status === 101 ||
		(response as Response & { webSocket?: unknown }).webSocket
	) {
		return response;
	}
	let target = response;
	try {
		target.headers.append('Set-Cookie', set_cookies[0]);
	} catch {
		target = new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers: new Headers(response.headers),
		});
		target.headers.append('Set-Cookie', set_cookies[0]);
	}
	for (const cookie of set_cookies.slice(1)) target.headers.append('Set-Cookie', cookie);
	return target;
}

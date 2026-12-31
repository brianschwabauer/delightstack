import { afterEach, describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { DelightError, SERVER_ERROR_MESSAGE } from '@delightstack/utilities';
import { createAuthHandle, type AuthServer } from './auth.handler.js';
import { generateJwt } from './jwt.server.js';
import { verifyState } from '../sveltekit/cookies.js';

type HandleInput = Parameters<ReturnType<typeof createAuthHandle>>[0];

/** A plain-http request as Vite sees it behind a TLS-terminating proxy */
function makeEvent(url: string, init: RequestInit = {}): RequestEvent {
	return {
		url: new URL(url),
		request: new Request(url, init),
		cookies: {
			get: () => undefined,
			getAll: () => [],
			set: () => {},
			delete: () => {},
			serialize: () => '',
		},
		locals: {},
		params: {},
		platform: undefined,
		getClientAddress: () => '127.0.0.1',
	} as unknown as RequestEvent;
}

function makeHandle(dev: boolean) {
	return createAuthHandle({
		config: {
			dev,
			secret: 'a'.repeat(64),
			issuer: 'test',
			permissions: ['read'] as const,
			oauth_scopes: ['profile'] as const,
		},
		getAuthServer: () => ({}) as unknown as AuthServer,
	});
}

async function run(dev: boolean, event: RequestEvent) {
	let seen: URL | undefined;
	const response = await makeHandle(dev)({
		event,
		resolve: (e: RequestEvent) => {
			seen = e.url;
			return new Response('ok');
		},
	} as unknown as HandleInput);
	return { response, seen };
}

describe('createAuthHandle behind a TLS-terminating proxy', () => {
	it('upgrades event.url to https in dev when X-Forwarded-Proto is https', async () => {
		const event = makeEvent('http://app.example.test/page', {
			headers: { 'x-forwarded-proto': 'https' },
		});
		const { seen } = await run(true, event);
		expect(seen?.origin).toBe('https://app.example.test');
	});

	it('ignores X-Forwarded-Proto outside dev', async () => {
		const event = makeEvent('http://app.example.test/page', {
			headers: { 'x-forwarded-proto': 'https' },
		});
		const { seen } = await run(false, event);
		expect(seen?.origin).toBe('http://app.example.test');
	});

	it('leaves event.url alone in dev without the header', async () => {
		const { seen } = await run(true, makeEvent('http://localhost:5173/page'));
		expect(seen?.origin).toBe('http://localhost:5173');
	});

	it('passes CSRF for an https Origin proxied over http in dev', async () => {
		const event = makeEvent('http://app.example.test/api/auth/signout', {
			method: 'POST',
			headers: {
				origin: 'https://app.example.test',
				'x-forwarded-proto': 'https',
			},
		});
		const { response } = await run(true, event).catch(() => ({ response: undefined }));
		expect(response?.status).not.toBe(403);
	});

	it('still rejects the mismatched Origin outside dev', async () => {
		const event = makeEvent('http://app.example.test/api/auth/signout', {
			method: 'POST',
			headers: {
				origin: 'https://app.example.test',
				'x-forwarded-proto': 'https',
			},
		});
		const { response } = await run(false, event);
		expect(response.status).toBe(403);
	});
});

describe('createAuthHandle user.image', () => {
	async function localsFor(claims: Record<string, unknown>) {
		const secret = 'a'.repeat(64);
		const { jwt } = await generateJwt<'auth'>(secret, {
			typ: 'auth',
			iss: 'test',
			sub: 'auth_1',
			uid: 'user_1',
			jti: 'session_1',
			name: 'Ada',
			email: 'ada@example.test',
			verified: true,
			org: {},
			...claims,
		});
		const event = makeEvent('https://app.example.test/page');
		(event.cookies as { get: (name: string) => string | undefined }).get = (name) =>
			name === 'auth-session' ? jwt : undefined;
		await makeHandle(false)({
			event,
			resolve: () => new Response('ok'),
		} as unknown as HandleInput);
		return event.locals as unknown as { user: { image?: string } | null };
	}

	it('carries the image claim onto locals.user', async () => {
		const locals = await localsFor({ image: '/avatar/user_1/abc' });
		expect(locals.user?.image).toBe('/avatar/user_1/abc');
	});

	it('leaves image off when the token has none', async () => {
		const locals = await localsFor({});
		expect(locals.user).not.toBeNull();
		expect(locals.user && 'image' in locals.user).toBe(false);
	});

	it('keeps the raw session token out of auth_client_data', async () => {
		const locals = (await localsFor({})) as unknown as {
			jwt: string | null;
			auth_client_data: Record<string, unknown> & { session: { uid: string } | null };
		};
		// Server code still has it; the page never does
		expect(locals.jwt).toBeTruthy();
		expect(locals.auth_client_data).not.toHaveProperty('jwt');
		expect(JSON.stringify(locals.auth_client_data)).not.toContain(locals.jwt);
		expect(locals.auth_client_data.session?.uid).toBe('user_1');
	});
});

describe('createAuthHandle meta.ip_address', () => {
	async function ipFor(getClientAddress: () => string | null) {
		const event = makeEvent('https://app.example.test/page');
		(event as { getClientAddress: () => string | null }).getClientAddress =
			getClientAddress;
		await makeHandle(false)({
			event,
			resolve: () => new Response('ok'),
		} as unknown as HandleInput);
		return (event.locals as unknown as { meta: { ip_address?: string } }).meta.ip_address;
	}

	it('leaves the address unset when getClientAddress throws (client hung up, prerender)', async () => {
		const ip = await ipFor(() => {
			throw new Error('Could not determine clientAddress');
		});
		expect(ip).toBeUndefined();
	});

	it('carries the client address', async () => {
		expect(await ipFor(() => '203.0.113.7')).toBe('203.0.113.7');
	});

	it('leaves the address unset when getClientAddress returns nothing', async () => {
		expect(await ipFor(() => null)).toBeUndefined();
		expect(await ipFor(() => '')).toBeUndefined();
	});
});

describe('createAuthHandle meta location', () => {
	const cf = { city: 'Austin', country: 'US', region: 'Texas' };

	async function metaFor(event: RequestEvent) {
		await makeHandle(false)({
			event,
			resolve: () => new Response('ok'),
		} as unknown as HandleInput);
		return (event.locals as unknown as { meta: Record<string, unknown> }).meta;
	}

	it('reads it from the platform (SvelteKit 2)', async () => {
		const event = makeEvent('https://app.example.test/page');
		(event as { platform: unknown }).platform = { cf };
		expect(await metaFor(event)).toMatchObject(cf);
	});

	it('reads it from the request (SvelteKit 3)', async () => {
		const event = makeEvent('https://app.example.test/page');
		Object.assign(event.request, { cf });
		expect(await metaFor(event)).toMatchObject(cf);
	});
});

describe('createAuthHandle meta browser and os', () => {
	it('reads them from the User-Agent header', async () => {
		const event = makeEvent('https://app.example.test/page');
		event.request.headers.set(
			'User-Agent',
			'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
		);
		await makeHandle(false)({
			event,
			resolve: () => new Response('ok'),
		} as unknown as HandleInput);
		const { meta } = event.locals as unknown as { meta: Record<string, unknown> };
		expect(meta).toMatchObject({ browser: 'Firefox', os: 'Linux' });
	});
});

describe('createAuthHandle locals.is_org_admin', () => {
	const secret = 'a'.repeat(64);
	// org:read = 1, org:admin = 2
	const handle = createAuthHandle({
		config: {
			secret,
			issuer: 'test',
			permissions: ['org:read', 'org:admin'] as const,
			oauth_scopes: ['profile'] as const,
		},
		getAuthServer: () => ({}) as unknown as AuthServer,
	});

	// No admin permission among the app's permissions
	const handle_without_admin = createAuthHandle({
		config: {
			secret,
			issuer: 'test',
			permissions: ['org:read', 'org:write'] as const,
			oauth_scopes: ['profile'] as const,
		},
		getAuthServer: () => ({}) as unknown as AuthServer,
	});

	async function isOrgAdmin(
		org: Record<string, { p: number; n: string }> | null,
		url: string,
		use_handle = handle,
	) {
		const event = makeEvent(url);
		if (org) {
			const { jwt } = await generateJwt<'auth'>(secret, {
				typ: 'auth',
				iss: 'test',
				sub: 'auth_1',
				uid: 'user_1',
				jti: 'session_1',
				name: 'Ada',
				email: 'ada@example.test',
				verified: true,
				org,
			});
			(event.cookies as { get: (name: string) => string | undefined }).get = (name) =>
				name === 'auth-session' ? jwt : undefined;
		}
		await use_handle({
			event,
			resolve: () => new Response('ok'),
		} as unknown as HandleInput);
		return (event.locals as unknown as { is_org_admin: boolean | undefined })
			.is_org_admin;
	}

	it('is true for an admin of the current org', async () => {
		expect(
			await isOrgAdmin(
				{ org_1: { p: 0b11, n: 'One' } },
				'https://app.example.test/?org=org_1',
			),
		).toBe(true);
	});

	it('is false for a plain member', async () => {
		expect(
			await isOrgAdmin(
				{ org_1: { p: 0b01, n: 'One' } },
				'https://app.example.test/?org=org_1',
			),
		).toBe(false);
	});

	it('follows the current org, not any org', async () => {
		expect(
			await isOrgAdmin(
				{ org_1: { p: 0b11, n: 'One' }, org_2: { p: 0b01, n: 'Two' } },
				'https://app.example.test/?org=org_2',
			),
		).toBe(false);
	});

	it('is false with no org and with no session', async () => {
		expect(
			await isOrgAdmin(
				{ org_1: { p: 0b11, n: 'One' }, org_2: { p: 0b11, n: 'Two' } },
				'https://app.example.test/',
			),
		).toBe(false);
		expect(await isOrgAdmin(null, 'https://app.example.test/?org=org_1')).toBe(false);
	});

	it('is undefined when the app has no admin permission', async () => {
		expect(
			await isOrgAdmin(
				{ org_1: { p: 0b11, n: 'One' } },
				'https://app.example.test/?org=org_1',
				handle_without_admin,
			),
		).toBeUndefined();
	});
});

describe('createAuthHandle — state written during resolve reaches the browser', () => {
	const secret = 'a'.repeat(64);

	async function signedInEvent(url: string) {
		const { jwt } = await generateJwt<'auth'>(secret, {
			typ: 'auth',
			iss: 'test',
			sub: 'auth_1',
			uid: 'user_1',
			jti: 'session_1',
			name: 'Ada',
			email: 'ada@example.test',
			verified: true,
			org: { org_1: { p: 1, n: 'One' } },
		});
		const event = makeEvent(url);
		(event.cookies as { get: (name: string) => string | undefined }).get = (name) =>
			name === 'auth-session' ? jwt : undefined;
		// What SvelteKit does once `resolve` has returned
		event.cookies.set = () => {
			throw new Error(
				'Cannot use `cookies.set(...)` after the response has been generated',
			);
		};
		return event;
	}

	async function runWith(resolve: (event: RequestEvent) => Response) {
		const setUserPreferences = vi.fn(async () => {});
		const handle = createAuthHandle({
			config: {
				secret,
				issuer: 'test',
				permissions: ['read'] as const,
				oauth_scopes: ['profile'] as const,
			},
			getAuthServer: () => ({ setUserPreferences }) as unknown as AuthServer,
		});
		const event = await signedInEvent('https://app.example.test/page?org=org_1');
		const response = await handle({ event, resolve } as unknown as HandleInput);
		return { response, setUserPreferences };
	}

	function writeState(event: RequestEvent) {
		const locals = event.locals as unknown as {
			setOrgState: (updates: Record<string, unknown>) => void;
			setPreferences: (updates: Record<string, unknown>) => void;
		};
		locals.setOrgState({ plan: 'pro' });
		locals.setPreferences({ theme: 'dark' });
	}

	async function readCookie(response: Response, name: string) {
		const header = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
		if (!header) return undefined;
		const value = decodeURIComponent(header.slice(name.length + 1).split(';')[0]);
		return verifyState(value, secret, name);
	}

	it('sets both cookies when a page writes org state and preferences', async () => {
		const { response, setUserPreferences } = await runWith((event) => {
			writeState(event);
			return new Response('page');
		});
		expect(await readCookie(response, 'auth-org-org_1')).toEqual({ plan: 'pro' });
		expect(await readCookie(response, 'auth-pref')).toEqual({ theme: 'dark' });
		expect(await response.text()).toBe('page');
		expect(setUserPreferences).toHaveBeenCalledWith('user_1', { theme: 'dark' });
	});

	it('sets them on a Response a later handle returned itself, even with immutable headers', async () => {
		const { response } = await runWith((event) => {
			writeState(event);
			return Response.redirect('https://app.example.test/elsewhere', 303);
		});
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('https://app.example.test/elsewhere');
		expect(await readCookie(response, 'auth-org-org_1')).toEqual({ plan: 'pro' });
		expect(await readCookie(response, 'auth-pref')).toEqual({ theme: 'dark' });
	});

	it('adds no cookies when nothing was written', async () => {
		const { response } = await runWith(() => new Response('page'));
		expect(response.headers.getSetCookie()).toEqual([]);
	});
});

describe('createAuthHandle refreshes only session tokens', () => {
	const secret = 'a'.repeat(64);

	async function refreshCalls(typ: string) {
		const iat = Math.floor(Date.now() / 1000) - 60 * 60 * 3;
		const { jwt } = await generateJwt(secret, {
			typ,
			iss: 'test',
			sub: 'auth_1',
			uid: 'user_1',
			jti: 'session_1',
			name: 'Ada',
			email: 'ada@example.test',
			verified: true,
			org: {},
			iat,
			exp: iat + 60,
		} as Parameters<typeof generateJwt>[1]);
		const refreshSession = vi.fn(async () => {
			throw new Error('not reached in this test');
		});
		const handle = createAuthHandle({
			config: {
				secret,
				issuer: 'test',
				permissions: ['read'] as const,
				oauth_scopes: ['profile'] as const,
			},
			getAuthServer: () => ({ refreshSession }) as unknown as AuthServer,
		});
		const event = makeEvent('https://app.example.test/page');
		(event.cookies as { get: (name: string) => string | undefined }).get = (name) =>
			name === 'auth-session' ? jwt : undefined;
		await handle({ event, resolve: () => new Response('ok') } as unknown as HandleInput);
		last_refresh_args = refreshSession.mock.calls[0] as unknown[] | undefined;
		last_presented = jwt;
		return refreshSession.mock.calls.length;
	}
	let last_refresh_args: unknown[] | undefined;
	let last_presented: string | undefined;

	it('tries to refresh an expired auth token, handing over the token itself', async () => {
		expect(await refreshCalls('auth')).toBe(1);
		expect(last_refresh_args?.[0]).toBe('session_1');
		expect(last_refresh_args?.[2]).toBe(last_presented);
	});

	it.each(['email_signin', 'password_reset', 'email_verification'])(
		'never refreshes an expired %s token',
		async (typ) => {
			expect(await refreshCalls(typ)).toBe(0);
		},
	);
});

describe('createAuthHandle — what the browser reads when a route fails', () => {
	afterEach(() => vi.restoreAllMocks());

	async function signIn(body: string, signInWithEmail: () => Promise<unknown>) {
		const handle = createAuthHandle({
			config: {
				secret: 'a'.repeat(64),
				issuer: 'test',
				permissions: ['read'] as const,
				oauth_scopes: ['profile'] as const,
			},
			getAuthServer: () => ({ signInWithEmail }) as unknown as AuthServer,
		});
		const event = makeEvent('https://app.example.test/api/auth/signin/email', {
			method: 'POST',
			body,
		});
		const response = await handle({ event, resolve: vi.fn() } as unknown as HandleInput);
		return { status: response.status, body: (await response.json()) as unknown };
	}
	const credentials = JSON.stringify({
		email: 'ada@example.test',
		password: 'x'.repeat(12),
	});

	it("logs a server failure and doesn't send its text", async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new DelightError({
			message: 'Uh oh, a database error occurred.',
			status: 500,
			detail: 'no such column: user_auth.secret',
			code: 'db/failed',
		});
		const result = await signIn(credentials, async () => {
			throw failure;
		});
		expect(result).toEqual({
			status: 500,
			body: { status: 500, code: 'db/failed', message: SERVER_ERROR_MESSAGE },
		});
		expect(log).toHaveBeenCalledWith('[@delightstack/auth]', failure);
	});

	it("keeps the message and code of the caller's mistake", async () => {
		const result = await signIn(credentials, async () => {
			throw DelightError.unauthorized('Incorrect email or password');
		});
		expect(result).toEqual({
			status: 401,
			body: {
				status: 401,
				code: 'invalid_credentials',
				message: 'Incorrect email or password',
			},
		});
	});

	it('answers a 400 for a body that is not JSON', async () => {
		const sign_in = vi.fn();
		expect(await signIn('{"email":', sign_in)).toEqual({
			status: 400,
			body: {
				status: 400,
				code: 'invalid_json',
				message: "The request couldn't be read.",
			},
		});
		expect(sign_in).not.toHaveBeenCalled();
	});
});

describe('createAuthHandle — rotating an expired session token', () => {
	const secret = 'a'.repeat(64);
	const claims = {
		typ: 'auth',
		iss: 'test',
		sub: 'auth_1',
		uid: 'user_1',
		jti: 'session_1',
		name: 'Ada',
		email: 'ada@example.test',
		verified: true,
		org: {},
	} as const;

	async function makeTokens() {
		const iat = Math.floor(Date.now() / 1000) - 60 * 60 * 3;
		const expired = await generateJwt<'auth'>(secret, { ...claims, iat, exp: iat + 60 });
		const live = await generateJwt<'auth'>(secret, { ...claims });
		// What refreshSession hands back: a different token from either of those
		const fresh = await generateJwt<'auth'>(secret, {
			...claims,
			exp: Math.floor(Date.now() / 1000) + 7200,
		});
		// What readSessionClaims hands back: the claims as they are now, an org included
		const { decoded_jwt: now_claims } = await generateJwt<'auth'>(secret, {
			...claims,
			org: { org_1: { p: 1, n: 'One' } },
			exp: Math.floor(Date.now() / 1000) + 5400,
		});
		return { expired: expired.jwt, live: live.jwt, fresh, now_claims };
	}

	/** A cookie store that reads back what was written, as SvelteKit's does */
	function cookieJar(initial: Record<string, string>) {
		const values = new Map(Object.entries(initial));
		const written = new Map<string, string>();
		const cookies = {
			get: (name: string) => values.get(name),
			getAll: () => [...values].map(([name, value]) => ({ name, value })),
			set: (name: string, value: string) => {
				values.set(name, value);
				written.set(name, value);
			},
			delete: (name: string) => {
				values.delete(name);
				written.set(name, '');
			},
			serialize: () => '',
		};
		return { cookies, written };
	}

	async function setup(
		options: { return_token?: boolean; refresh_error?: unknown } = {},
	) {
		const tokens = await makeTokens();
		const refreshSession = vi.fn<
			(
				session_id: string,
				meta: unknown,
				presented_jwt: string,
			) => Promise<typeof tokens.fresh>
		>(async () => {
			if (options.refresh_error) throw options.refresh_error;
			return tokens.fresh;
		});
		const readSessionClaims = vi.fn<
			(session_id: string, presented_jwt: string) => Promise<typeof tokens.now_claims>
		>(async () => {
			if (options.refresh_error) throw options.refresh_error;
			return tokens.now_claims;
		});
		const updateSignInMethodPassword = vi.fn(async () => ({
			type: 'password-change',
			jwt: tokens.fresh.jwt,
			decoded_jwt: tokens.fresh.decoded_jwt,
		}));
		const revokeSession = vi.fn(async () => {});
		const signInWithEmail = vi.fn(async () => ({
			type: 'signin',
			jwt: tokens.fresh.jwt,
			decoded_jwt: tokens.fresh.decoded_jwt,
		}));
		const handle = createAuthHandle({
			config: {
				secret,
				issuer: 'test',
				permissions: ['read'] as const,
				oauth_scopes: ['profile'] as const,
				session: { return_token: options.return_token },
			},
			getAuthServer: () =>
				({
					refreshSession,
					readSessionClaims,
					updateSignInMethodPassword,
					revokeSession,
					signInWithEmail,
					getUserPreferences: async () => ({}),
					setUserPreferences: async () => {},
				}) as unknown as AuthServer,
		});
		return {
			tokens,
			refreshSession,
			readSessionClaims,
			updateSignInMethodPassword,
			revokeSession,
			handle,
		};
	}

	async function send(
		ctx: Awaited<ReturnType<typeof setup>>,
		cookie: string | undefined,
		url = 'https://app.example.test/page',
		init: RequestInit = {},
		resolve: (event: RequestEvent, written: Map<string, string>) => Response = (
			_event,
			written,
		) => withSvelteKitCookies(new Response('ok'), written),
	) {
		const event = makeEvent(url, init);
		const jar = cookieJar(cookie ? { 'auth-session': cookie } : {});
		(event as { cookies: unknown }).cookies = jar.cookies;
		const response = await ctx.handle({
			event,
			resolve: (e: RequestEvent) => resolve(e, jar.written),
		} as unknown as HandleInput);
		const locals = event.locals as unknown as {
			session: { jti: string; exp: number } | null;
			jwt: string | null;
		};
		return { response, locals, written: jar.written };
	}

	/** What SvelteKit's resolve does: the cookies written so far go on the response */
	function withSvelteKitCookies(response: Response, written: Map<string, string>) {
		for (const [name, value] of written) {
			response.headers.append('Set-Cookie', `${name}=${value}; Path=/`);
		}
		return response;
	}

	function sessionCookie(response: Response) {
		const header = response.headers
			.getSetCookie()
			.find((c) => c.startsWith('auth-session='));
		return (
			header && decodeURIComponent(header.slice('auth-session='.length).split(';')[0])
		);
	}

	const REFRESH_URL = 'https://app.example.test/api/auth/session/refresh';

	describe('only a cookie token rotates behind the client', () => {
		it('treats an expired Bearer token on an app route as no session', async () => {
			const ctx = await setup();
			const { response, locals } = await send(ctx, undefined, undefined, {
				headers: { authorization: `Bearer ${ctx.tokens.expired}` },
			});
			expect(ctx.refreshSession).not.toHaveBeenCalled();
			expect(locals.session).toBeNull();
			expect(locals.jwt).toBeNull();
			expect(sessionCookie(response)).toBeUndefined();
		});

		it('rotates an expired Bearer token on the refresh route, once', async () => {
			const ctx = await setup({ return_token: true });
			const { response } = await send(ctx, undefined, REFRESH_URL, {
				method: 'POST',
				headers: { authorization: `Bearer ${ctx.tokens.expired}` },
			});
			expect(response.status).toBe(200);
			expect(ctx.refreshSession).toHaveBeenCalledTimes(1);
			expect(ctx.refreshSession.mock.calls[0]).toEqual([
				'session_1',
				expect.anything(),
				ctx.tokens.expired,
			]);
			expect(((await response.json()) as { jwt?: string }).jwt).toBe(
				ctx.tokens.fresh.jwt,
			);
			// The handle only read the claims; the route did the rotation
			expect(ctx.readSessionClaims).toHaveBeenCalledTimes(1);
			expect(ctx.readSessionClaims.mock.calls[0]).toEqual([
				'session_1',
				ctx.tokens.expired,
			]);
		});

		it.each([401, 404])(
			'clears the cookie when the refresh route answers %i, though its token is still valid',
			async (status) => {
				const ctx = await setup({
					refresh_error: new DelightError({ message: 'The session ended', status }),
				});
				const { response } = await send(ctx, ctx.tokens.fresh.jwt, REFRESH_URL, {
					method: 'POST',
				});
				expect(response.status).toBe(status);
				expect(sessionCookie(response)).toBe('');
			},
		);

		it('keeps the cookie when the refresh route could not reach the session', async () => {
			for (const token of ['fresh', 'expired'] as const) {
				const ctx = await setup({ refresh_error: new Error('Network connection lost') });
				const { tokens } = ctx;
				const cookie = token === 'fresh' ? tokens.fresh.jwt : tokens.expired;
				const { response } = await send(ctx, cookie, REFRESH_URL, { method: 'POST' });
				// Not a 401: the client takes that for the end of the session
				expect(response.status).toBeGreaterThanOrEqual(500);
				expect(sessionCookie(response)).toBeUndefined();
			}
		});

		it('rotates an expired cookie token on an app route, once', async () => {
			const ctx = await setup();
			const { response, locals } = await send(ctx, ctx.tokens.expired);
			expect(ctx.refreshSession).toHaveBeenCalledTimes(1);
			expect(ctx.readSessionClaims).not.toHaveBeenCalled();
			expect(locals.jwt).toBe(ctx.tokens.fresh.jwt);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
			expect(
				response.headers.getSetCookie().filter((c) => c.startsWith('auth-session=')),
			).toHaveLength(1);
		});
	});

	describe('a WebSocket upgrade never rotates', () => {
		const SOCKET_URL = 'https://app.example.test/ws';

		it('reads the claims for an expired cookie and leaves the cookie alone', async () => {
			const ctx = await setup();
			const { response, locals, written } = await send(
				ctx,
				ctx.tokens.expired,
				SOCKET_URL,
				{
					headers: { Upgrade: 'WebSocket', Connection: 'Upgrade' },
				},
			);
			expect(ctx.refreshSession).not.toHaveBeenCalled();
			expect(ctx.readSessionClaims).toHaveBeenCalledWith('session_1', ctx.tokens.expired);
			expect(locals.session).toEqual(ctx.tokens.now_claims);
			expect(locals.jwt).toBe(ctx.tokens.expired);
			expect(written.size).toBe(0);
			expect(sessionCookie(response)).toBeUndefined();
		});

		it('is no session for a token outside the rule, and the session lives on', async () => {
			const ctx = await setup({
				refresh_error: new DelightError({
					message: "Can't refresh a revoked session",
					status: 404,
				}),
			});
			const { locals } = await send(ctx, ctx.tokens.expired, SOCKET_URL, {
				headers: { upgrade: 'websocket' },
			});
			expect(locals.session).toBeNull();
			expect(locals.jwt).toBeNull();
			// Only the read was asked for, and it never deletes the row; the rotation,
			// which would end the session for a replayed token, was not
			expect(ctx.readSessionClaims).toHaveBeenCalledTimes(1);
			expect(ctx.refreshSession).not.toHaveBeenCalled();
			expect(ctx.revokeSession).not.toHaveBeenCalled();
		});
	});

	describe('an auth route that rotates does it once, with the token it was sent', () => {
		it('POST /org/switch with an expired cookie', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				'https://app.example.test/api/auth/org/switch',
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ org_id: 'org_1' }),
				},
			);
			expect(response.status).toBe(200);
			expect(ctx.refreshSession).toHaveBeenCalledTimes(1);
			expect(ctx.refreshSession.mock.calls[0]?.[2]).toBe(ctx.tokens.expired);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});

		it('PATCH /password with an expired cookie', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				'https://app.example.test/api/auth/password',
				{
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ password: 'a new password 4', current_password: 'x' }),
				},
			);
			expect(response.status).toBe(200);
			// The password change is the rotation: nothing rotated before it
			expect(ctx.refreshSession).not.toHaveBeenCalled();
			expect(ctx.updateSignInMethodPassword).toHaveBeenCalledTimes(1);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});
	});

	describe('a rotated cookie reaches the browser whoever builds the response', () => {
		it('goes on a response a later handle built itself, once', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				undefined,
				undefined,
				() => new Response('x'),
			);
			expect(ctx.refreshSession).toHaveBeenCalledTimes(1);
			expect(
				response.headers.getSetCookie().filter((c) => c.startsWith('auth-session=')),
			).toHaveLength(1);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
			expect(await response.text()).toBe('x');
		});

		it('goes on a response with immutable headers', async () => {
			const ctx = await setup();
			const { response } = await send(ctx, ctx.tokens.expired, undefined, undefined, () =>
				Response.redirect('https://app.example.test/elsewhere', 303),
			);
			expect(response.status).toBe(303);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});

		it('is not added twice to a response that already carries it', async () => {
			const ctx = await setup();
			const { response } = await send(ctx, ctx.tokens.expired);
			expect(
				response.headers.getSetCookie().filter((c) => c.startsWith('auth-session=')),
			).toHaveLength(1);
		});
	});

	describe('an auth route sets the session cookie only when it changed', () => {
		it('GET /session with a live cookie sets no session cookie', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.live,
				'https://app.example.test/api/auth/session',
			);
			expect(response.status).toBe(200);
			expect(sessionCookie(response)).toBeUndefined();
		});

		it('a sign-out still deletes it', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.live,
				'https://app.example.test/api/auth/signout',
				{ method: 'POST' },
			);
			expect(response.status).toBe(204);
			expect(ctx.revokeSession).toHaveBeenCalledWith('session_1');
			const header = response.headers
				.getSetCookie()
				.find((c) => c.startsWith('auth-session='));
			expect(header).toMatch(/^auth-session=;.*Max-Age=0/);
		});
	});

	describe('a refresh that fails without a refusal keeps the cookie', () => {
		it('leaves the cookie when the Durable Object could not be reached', async () => {
			const ctx = await setup({ refresh_error: new Error('Network connection lost') });
			const { response, locals, written } = await send(ctx, ctx.tokens.expired);
			expect(locals.session).toBeNull();
			expect(written.has('auth-session')).toBe(false);
			expect(sessionCookie(response)).toBeUndefined();
		});

		it('deletes the cookie when the Durable Object refused the token', async () => {
			const ctx = await setup({
				refresh_error: new DelightError({
					message: "Can't refresh a revoked session",
					status: 404,
				}),
			});
			const { response, locals, written } = await send(ctx, ctx.tokens.expired);
			expect(locals.session).toBeNull();
			expect(written.get('auth-session')).toBe('');
			expect(sessionCookie(response)).toBe('');
		});

		it('deletes the cookie when the account behind the session is gone', async () => {
			const ctx = await setup({
				refresh_error: new DelightError({ message: 'Account deleted', status: 401 }),
			});
			const { written } = await send(ctx, ctx.tokens.expired);
			expect(written.get('auth-session')).toBe('');
		});

		it('leaves the cookie when the Durable Object is rate limiting', async () => {
			const ctx = await setup({
				refresh_error: new DelightError({ message: 'Slow down', status: 429 }),
			});
			const { written } = await send(ctx, ctx.tokens.expired);
			expect(written.has('auth-session')).toBe(false);
		});

		it('reads a refusal that crossed the RPC boundary as one', async () => {
			// Over Workers RPC a DelightError arrives as a plain Error with its own props
			const refusal = Object.assign(new Error("Can't refresh a revoked session"), {
				status: 404,
			});
			const ctx = await setup({ refresh_error: refusal });
			const { written } = await send(ctx, ctx.tokens.expired);
			expect(written.get('auth-session')).toBe('');
		});
	});

	describe('the refresh route rotates once per request', () => {
		it('rotates an expired cookie once, in the route, with the token it was sent', async () => {
			const ctx = await setup();
			const { response } = await send(ctx, ctx.tokens.expired, REFRESH_URL, {
				method: 'POST',
			});
			expect(response.status).toBe(200);
			expect(ctx.refreshSession).toHaveBeenCalledTimes(1);
			expect(ctx.refreshSession.mock.calls[0]?.[2]).toBe(ctx.tokens.expired);
			const body = (await response.json()) as { decoded_jwt: { exp: number } };
			expect(body.decoded_jwt.exp).toBe(ctx.tokens.fresh.decoded_jwt.exp);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});

		it('rotates a live token once, in the route', async () => {
			const ctx = await setup();
			const { response } = await send(ctx, ctx.tokens.live, REFRESH_URL, {
				method: 'POST',
			});
			expect(response.status).toBe(200);
			expect(ctx.refreshSession).toHaveBeenCalledTimes(1);
			expect(ctx.refreshSession.mock.calls[0]?.[2]).toBe(ctx.tokens.live);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});
	});

	describe('auth responses keep the token out of the body', () => {
		const SIGN_IN_URL = 'https://app.example.test/api/auth/signin/email';
		const SIGN_IN = {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'ada@example.test', password: 'x'.repeat(12) }),
		};

		it('drops jwt from the sign-in body and sets the cookie', async () => {
			const ctx = await setup();
			const { response } = await send(ctx, undefined, SIGN_IN_URL, SIGN_IN);
			expect(response.status).toBe(200);
			const text = await response.text();
			const body = JSON.parse(text) as Record<string, unknown>;
			expect(body).not.toHaveProperty('jwt');
			expect(text).not.toContain(ctx.tokens.fresh.jwt);
			expect((body.decoded_jwt as { uid: string }).uid).toBe('user_1');
			expect(response.headers.get('content-type')).toContain('application/json');
			const length = response.headers.get('content-length');
			if (length !== null)
				expect(Number(length)).toBe(new TextEncoder().encode(text).length);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});

		it('drops jwt from the refresh body', async () => {
			const ctx = await setup();
			const { response } = await send(ctx, ctx.tokens.live, REFRESH_URL, {
				method: 'POST',
			});
			const body = (await response.json()) as Record<string, unknown>;
			expect(body).not.toHaveProperty('jwt');
			expect(body).toHaveProperty('decoded_jwt');
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});

		it('keeps jwt in the body with session.return_token', async () => {
			const ctx = await setup({ return_token: true });
			const sign_in = await send(ctx, undefined, SIGN_IN_URL, SIGN_IN);
			expect(((await sign_in.response.json()) as { jwt?: string }).jwt).toBe(
				ctx.tokens.fresh.jwt,
			);
			expect(sessionCookie(sign_in.response)).toBe(ctx.tokens.fresh.jwt);
			const refresh = await send(ctx, ctx.tokens.live, REFRESH_URL, { method: 'POST' });
			expect(((await refresh.response.json()) as { jwt?: string }).jwt).toBe(
				ctx.tokens.fresh.jwt,
			);
		});
	});

	describe('responses the handler builds itself keep the rotated cookie', () => {
		it('a CSRF failure on an auth route neither rotates nor touches the cookie', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				'https://app.example.test/api/auth/signout',
				{ method: 'POST', headers: { origin: 'https://evil.example.test' } },
			);
			expect(response.status).toBe(403);
			expect(ctx.refreshSession).not.toHaveBeenCalled();
			expect(sessionCookie(response)).toBeUndefined();
		});

		it('an auth route that does not rotate answers an expired cookie from fresh claims, cookie untouched', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				'https://app.example.test/api/auth/session',
			);
			expect(response.status).toBe(200);
			expect(ctx.refreshSession).not.toHaveBeenCalled();
			expect(((await response.json()) as { session: unknown }).session).toEqual(
				ctx.tokens.now_claims,
			);
			expect(sessionCookie(response)).toBeUndefined();
		});

		it('on a 500 the handler normalizes', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				undefined,
				undefined,
				(_event, written) =>
					withSvelteKitCookies(
						new Response(JSON.stringify({ message: 'boom', status: 500 }), {
							status: 500,
							headers: { 'content-type': 'application/json' },
						}),
						written,
					),
			);
			expect(response.status).toBe(500);
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
			expect(await response.json()).toMatchObject({ status: 500 });
		});

		it('returns a 500 whose body is not JSON as it was, still readable', async () => {
			const ctx = await setup();
			const { response } = await send(
				ctx,
				ctx.tokens.expired,
				undefined,
				undefined,
				(_event, written) =>
					withSvelteKitCookies(
						new Response('not json', {
							status: 500,
							headers: { 'content-type': 'application/json' },
						}),
						written,
					),
			);
			expect(response.status).toBe(500);
			expect(await response.text()).toBe('not json');
			expect(sessionCookie(response)).toBe(ctx.tokens.fresh.jwt);
		});
	});

	it('leaves a WebSocket upgrade response alone', async () => {
		const ctx = await setup();
		// Immutable headers, like a response from a Durable Object's fetch
		const upgrade = Response.redirect('https://app.example.test/socket', 302);
		Object.defineProperty(upgrade, 'status', { value: 101 });
		Object.defineProperty(upgrade, 'webSocket', { value: {} });
		const { response } = await send(
			ctx,
			ctx.tokens.live,
			undefined,
			undefined,
			(event) => {
				(
					event.locals as unknown as {
						setPreferences: (updates: Record<string, unknown>) => void;
					}
				).setPreferences({ theme: 'dark' });
				return upgrade;
			},
		);
		expect(response).toBe(upgrade);
		expect(response.headers.getSetCookie()).toEqual([]);
	});
});

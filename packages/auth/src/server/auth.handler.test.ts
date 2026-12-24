import { afterEach, describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { DelightError, SERVER_ERROR_MESSAGE } from '@delightstack/utilities';
import { createAuthHandle, type AuthServer } from './auth.handler.js';
import { generateJwt } from './jwt.server.js';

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
		const event = makeEvent('https://app.example.test/page', {
			headers: { authorization: `Bearer ${jwt}` },
		});
		await handle({ event, resolve: () => new Response('ok') } as unknown as HandleInput);
		return refreshSession.mock.calls.length;
	}

	it('tries to refresh an expired auth token', async () => {
		expect(await refreshCalls('auth')).toBe(1);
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

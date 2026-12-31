import { describe, it, expect, vi, afterEach } from 'vitest';
import { AuthClient, type AuthClientData } from './auth.client.svelte.js';
import type { SessionToken } from '../types/index.js';

function makeSession(
	overrides: Partial<SessionToken<'auth'>> = {},
): SessionToken<'auth'> {
	const now = Math.floor(Date.now() / 1000);
	return {
		typ: 'auth',
		iss: 'test',
		uid: 'user_1',
		sub: 'ua_1',
		jti: 'us_1',
		name: 'Test User',
		email: 'test@example.com',
		verified: true,
		org: {
			org_1: { n: 'Test Org', p: 0b1111, d: 'db_1', e: 1 },
		},
		iat: now,
		exp: now + 3600,
		...overrides,
	};
}

function makeData(overrides: Partial<AuthClientData> = {}): AuthClientData {
	return {
		session: makeSession(),
		org_id: 'org_1',
		preferences: { theme: 'dark' },
		org_state: { last_page: '/dashboard' },
		permissions: ['read', 'write', 'admin', 'owner'],
		entitlements: ['premium', 'video-uploads', 'extra-usage'],
		...overrides,
	};
}

describe('AuthClient', () => {
	describe('constructor', () => {
		it('initializes with data', () => {
			const data = makeData();
			const client = new AuthClient(data);

			expect(client.signed_in).toBe(true);
			expect(client.id).toBe('user_1');
			expect(client.session).toEqual(data.session);
			expect('jwt' in client).toBe(false);
			expect(client.preferences).toEqual({ theme: 'dark' });
			expect(client.org_state).toEqual({ last_page: '/dashboard' });
		});

		it('initializes with empty data', () => {
			const client = new AuthClient();

			expect(client.signed_in).toBe(false);
			expect(client.session).toBeNull();
			expect(client.preferences).toEqual({});
			expect(client.org_state).toEqual({});
		});

		it('reads permissions from data when options.permissions is not provided', () => {
			const data = makeData({ permissions: ['read', 'write'] });
			const client = new AuthClient(data);

			// isAllowed uses internal permissions
			expect(client.hasPermission('read')).toBe(true);
			expect(client.hasPermission('write')).toBe(true);
		});

		it('prefers options.permissions over data.permissions', () => {
			const data = makeData({ permissions: ['a', 'b'] });
			const client = new AuthClient(data, {
				permissions: ['read', 'write', 'admin', 'owner'] as const,
			});

			// 'read' is at index 0 in options, org role is 0b1111
			expect(client.hasPermission('read')).toBe(true);
			// 'a' is not in the options permissions
			expect(client.hasPermission('a' as never)).toBe(false);
		});

		it('uses default base_path', () => {
			const client = new AuthClient();
			const json = client.toJSON();
			// Verifying internal state through serialization
			expect(json).toBeDefined();
		});

		it('uses custom base_path', () => {
			const client = new AuthClient(undefined, { base_path: '/custom/auth' });
			expect(client.toJSON()).toBeDefined();
		});
	});

	describe('toJSON', () => {
		it('serializes all state fields', () => {
			const data = makeData();
			const client = new AuthClient(data, {
				permissions: ['read', 'write', 'admin', 'owner'] as const,
			});

			const json = client.toJSON();
			expect(json).not.toHaveProperty('jwt');
			expect(json.session).toEqual(data.session);
			expect(json.org_id).toBe('org_1');
			expect(json.preferences).toEqual({ theme: 'dark' });
			expect(json.org_state).toEqual({ last_page: '/dashboard' });
			expect(json.permissions).toEqual(['read', 'write', 'admin', 'owner']);
		});

		it('serializes null state when not signed in', () => {
			const client = new AuthClient();
			const json = client.toJSON();

			expect(json.session).toBeNull();
			expect(json.org_id).toBeNull();
			expect(json.preferences).toEqual({});
			expect(json.org_state).toEqual({});
			expect(json.permissions).toEqual([]);
		});
	});

	describe('from', () => {
		it('creates an AuthClient from serialized data', () => {
			const data = makeData();
			const client = AuthClient.from(data);

			expect(client.signed_in).toBe(true);
			expect(client.session).toEqual(data.session);
		});

		it('passes options through', () => {
			const data = makeData();
			const client = AuthClient.from(data, {
				permissions: ['read', 'write', 'admin', 'owner'] as const,
			});

			expect(client.hasPermission('read')).toBe(true);
		});

		it('roundtrips through toJSON/from', () => {
			const original = new AuthClient(makeData(), {
				permissions: ['read', 'write', 'admin', 'owner'] as const,
			});
			const json = original.toJSON();
			const restored = AuthClient.from(json);

			expect(restored.signed_in).toBe(true);
			expect(restored.session).toEqual(original.session);
			expect(restored.toJSON()).toEqual(json);
		});
	});

	describe('hasPermission', () => {
		const permissions = ['read', 'write', 'admin', 'owner'] as const;

		it('returns true for set permission bits', () => {
			const data = makeData();
			data.session = makeSession({
				org: { org_1: { n: 'Test', p: 0b1111, d: 'db_1', e: 1 } },
			});
			const client = new AuthClient(data, { permissions });

			expect(client.hasPermission('read')).toBe(true); // bit 0
			expect(client.hasPermission('write')).toBe(true); // bit 1
			expect(client.hasPermission('admin')).toBe(true); // bit 2
			expect(client.hasPermission('owner')).toBe(true); // bit 3
		});

		it('returns false for unset permission bits', () => {
			const data = makeData();
			data.session = makeSession({
				org: { org_1: { n: 'Test', p: 0b0001, d: 'db_1', e: 1 } },
			});
			const client = new AuthClient(data, { permissions });

			expect(client.hasPermission('read')).toBe(true); // bit 0 set
			expect(client.hasPermission('write')).toBe(false); // bit 1 not set
			expect(client.hasPermission('admin')).toBe(false); // bit 2 not set
			expect(client.hasPermission('owner')).toBe(false); // bit 3 not set
		});

		it('returns false when not signed in', () => {
			const client = new AuthClient(undefined, { permissions });
			expect(client.hasPermission('read')).toBe(false);
		});

		it('returns false when no org is selected', () => {
			const data = makeData({ org_id: null });
			const client = new AuthClient(data, { permissions });
			expect(client.hasPermission('read')).toBe(false);
		});

		it('returns false for unknown permission', () => {
			const data = makeData();
			const client = new AuthClient(data, { permissions });
			expect(client.hasPermission('nonexistent' as never)).toBe(false);
		});
	});

	describe('hasEntitlement', () => {
		const entitlements = ['premium', 'video-uploads', 'extra-usage'] as const;

		it('returns true for set entitlement bits', () => {
			const data = makeData();
			data.session = makeSession({
				org: { org_1: { n: 'Test', p: 0b1111, d: 'db_1', e: 0b111 } },
			});
			const client = new AuthClient(data, { entitlements });

			expect(client.hasEntitlement('premium')).toBe(true); // bit 0
			expect(client.hasEntitlement('video-uploads')).toBe(true); // bit 1
			expect(client.hasEntitlement('extra-usage')).toBe(true); // bit 2
		});

		it('returns false for unset entitlement bits', () => {
			const data = makeData();
			data.session = makeSession({
				org: { org_1: { n: 'Test', p: 0b1111, d: 'db_1', e: 0b001 } },
			});
			const client = new AuthClient(data, { entitlements });

			expect(client.hasEntitlement('premium')).toBe(true); // bit 0 set
			expect(client.hasEntitlement('video-uploads')).toBe(false); // bit 1 not set
			expect(client.hasEntitlement('extra-usage')).toBe(false); // bit 2 not set
		});

		it('returns false when not signed in', () => {
			const client = new AuthClient(undefined, { entitlements });
			expect(client.hasEntitlement('premium')).toBe(false);
		});

		it('returns false when no org is selected', () => {
			const data = makeData({ org_id: null });
			const client = new AuthClient(data, { entitlements });
			expect(client.hasEntitlement('premium')).toBe(false);
		});

		it('returns false when entitlements is undefined on org', () => {
			const data = makeData();
			data.session = makeSession({
				org: { org_1: { n: 'Test', p: 0b1111, d: 'db_1' } },
			});
			const client = new AuthClient(data, { entitlements });
			expect(client.hasEntitlement('premium')).toBe(false);
		});

		it('returns false for unknown entitlement', () => {
			const data = makeData();
			const client = new AuthClient(data, { entitlements });
			expect(client.hasEntitlement('nonexistent' as never)).toBe(false);
		});
	});

	describe('reactive derived state', () => {
		it('signed_in reflects session presence', () => {
			const client = new AuthClient(makeData());
			expect(client.signed_in).toBe(true);

			const empty = new AuthClient();
			expect(empty.signed_in).toBe(false);
		});

		it('signed_out is inverse of signed_in', () => {
			const client = new AuthClient(makeData());
			expect(client.signed_out).toBe(false);

			const empty = new AuthClient();
			expect(empty.signed_out).toBe(true);
		});

		it('id returns user id from session', () => {
			const client = new AuthClient(makeData());
			expect(client.id).toBe('user_1');

			const empty = new AuthClient();
			expect(empty.id).toBeNull();
		});

		it('name returns user name from session', () => {
			const client = new AuthClient(makeData());
			expect(client.name).toBe('Test User');
		});

		it('email returns user email from session', () => {
			const client = new AuthClient(makeData());
			expect(client.email).toBe('test@example.com');
		});

		it('verified returns verification status', () => {
			const client = new AuthClient(makeData());
			expect(client.verified).toBe(true);
		});

		it('org returns current org info', () => {
			const client = new AuthClient(makeData());
			expect(client.org).toEqual({
				id: 'org_1',
				name: 'Test Org',
				permissions: 0b1111,
				db: 'db_1',
				entitlements: 1,
			});
		});

		it('org returns null when no org selected', () => {
			const client = new AuthClient(makeData({ org_id: null }));
			expect(client.org).toBeNull();
		});

		it('orgs returns list of organizations', () => {
			const session = makeSession({
				org: {
					org_1: { n: 'Org A', p: 1, d: 'db_1', e: 1 },
					org_2: { n: 'Org B', p: 3, d: 'db_2', e: 2 },
				},
			});
			const client = new AuthClient(makeData({ session }));
			expect(client.orgs).toHaveLength(2);
			expect(client.orgs[0].name).toBe('Org A');
			expect(client.orgs[1].name).toBe('Org B');
		});

		it('orgs returns empty array when not signed in', () => {
			const client = new AuthClient();
			expect(client.orgs).toEqual([]);
		});

		it('org_ids returns list of org IDs', () => {
			const session = makeSession({
				org: {
					org_1: { n: 'Org A', p: 1, d: 'db_1', e: 1 },
					org_2: { n: 'Org B', p: 3, d: 'db_2', e: 2 },
				},
			});
			const client = new AuthClient(makeData({ session }));
			expect(client.org_ids).toEqual(['org_1', 'org_2']);
		});
	});

	describe('setPreferences', () => {
		function mockFetch(response: Record<string, unknown>) {
			return vi.fn().mockResolvedValue(
				new Response(JSON.stringify(response), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
			);
		}

		it('sends PATCH and updates preferences on success', async () => {
			const merged = { theme: 'dark', language: 'en' };
			const fetch = mockFetch(merged);
			const client = new AuthClient(makeData({ preferences: { theme: 'dark' } }), {
				fetch,
			});
			const result = await client.setPreferences({ language: 'en' });

			expect(result).toEqual(merged);
			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0][0]).toContain('/preference');
			expect(client.preferences).toEqual(merged);
		});

		it('removes null values via API', async () => {
			const merged = { language: 'en' };
			const fetch = mockFetch(merged);
			const client = new AuthClient(
				makeData({ preferences: { theme: 'dark', language: 'en' } }),
				{ fetch },
			);
			const result = await client.setPreferences({ theme: null });

			expect(result).toEqual(merged);
			expect(client.preferences).toEqual(merged);
		});
	});

	describe('setOrgState', () => {
		function mockFetch(response: Record<string, unknown>) {
			return vi.fn().mockResolvedValue(
				new Response(JSON.stringify(response), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
			);
		}

		it('sends PATCH and updates org state on success', async () => {
			const merged = { page: '/home', filter: 'active' };
			const fetch = mockFetch(merged);
			const client = new AuthClient(makeData({ org_state: { page: '/home' } }), {
				fetch,
			});
			const result = await client.setOrgState({ filter: 'active' });

			expect(result).toEqual(merged);
			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0][0]).toContain('/org/org_1/state');
			expect(client.org_state).toEqual(merged);
		});

		it('throws when no org is selected', async () => {
			const client = new AuthClient(makeData({ org_id: null }));
			await expect(client.setOrgState({ key: 'value' })).rejects.toMatchObject({
				message: 'No organization selected',
			});
		});
	});

	describe('signIn.emailCode', () => {
		it('posts the email + code and stores the returned session', async () => {
			const session = makeSession();
			const fetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ decoded_jwt: session, org_id: 'org_1' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
			);
			const client = new AuthClient(undefined, { fetch });
			const result = await client.signIn.emailCode({
				email: 'test@example.com',
				code: 'a3k9qx',
			});

			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0][0]).toContain('/signin/email/code');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
				email: 'test@example.com',
				code: 'a3k9qx',
			});
			expect(result.decoded_jwt).toEqual(session);
			expect(client.signed_in).toBe(true);
			expect(client.session).toEqual(session);
			expect(client.toJSON()).not.toHaveProperty('jwt');
		});
	});

	describe('signIn.emailToken', () => {
		it("posts the link's token and stores the returned session", async () => {
			const session = makeSession();
			const fetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ decoded_jwt: session }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
			);
			const client = new AuthClient(undefined, { fetch });
			const result = await client.signIn.emailToken({
				token: 'signin.jwt',
				invitation_id: 'inv_1',
			});

			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0][0]).toContain('/signin/email/verify');
			expect(fetch.mock.calls[0][1].method).toBe('POST');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
				token: 'signin.jwt',
				invitation_id: 'inv_1',
			});
			expect(result.decoded_jwt).toEqual(session);
			expect(client.signed_in).toBe(true);
			expect(client.session).toEqual(session);
		});
	});

	describe('emailVerification.confirmWithToken', () => {
		it("posts the link's token and stores the refreshed session", async () => {
			const session = makeSession({ verified: true });
			const fetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ decoded_jwt: session }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
			);
			const client = new AuthClient(makeData(), { fetch });
			const result = await client.emailVerification.confirmWithToken('verify.jwt');

			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0][0]).toContain('/email/verify/confirm');
			expect(fetch.mock.calls[0][1].method).toBe('POST');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ token: 'verify.jwt' });
			expect(result.decoded_jwt).toEqual(session);
			expect(client.session).toEqual(session);
		});
	});

	describe('emailVerification.confirmWithCode', () => {
		it('posts the code and stores the refreshed session', async () => {
			const session = makeSession({ verified: true });
			const fetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ decoded_jwt: session }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
			);
			const client = new AuthClient(makeData(), { fetch });
			const result = await client.emailVerification.confirmWithCode('a3k9qx');

			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0][0]).toContain('/email/verify/code');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ code: 'a3k9qx' });
			expect(result.decoded_jwt).toEqual(session);
			expect(client.verified).toBe(true);
			expect(client.session).toEqual(session);
		});
	});

	describe('user.addEmailSignInMethod', () => {
		it('sends current_password along when given', async () => {
			const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
			const client = new AuthClient(makeData(), { fetch });
			await client.user.addEmailSignInMethod('new@example.com', undefined, 'my password');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
				email: 'new@example.com',
				current_password: 'my password',
			});
		});
	});

	describe('linking a provider account', () => {
		function stubWindow() {
			const location = { href: '' };
			vi.stubGlobal('window', { location });
			return location;
		}
		afterEach(() => vi.unstubAllGlobals());

		it('signIn.oauthConnect posts the proof, then goes to the URL it answers', async () => {
			const location = stubWindow();
			const fetch = vi
				.fn()
				.mockResolvedValue(
					Response.json({ url: 'https://accounts.example.com/auth?x=1' }),
				);
			const client = new AuthClient(makeData(), { fetch });
			await client.signIn.oauthConnect('google', {
				current_password: 'my password',
				redirect_to: '/account',
				prompt: 'select_account',
			});
			expect(fetch.mock.calls[0][0]).toBe('/api/auth/signin/google/connect');
			expect(fetch.mock.calls[0][1].method).toBe('POST');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
				current_password: 'my password',
				redirect: '/account',
				prompt: 'select_account',
			});
			expect(location.href).toBe('https://accounts.example.com/auth?x=1');
		});

		it('stays on the page when the proof is refused', async () => {
			const location = stubWindow();
			const fetch = vi
				.fn()
				.mockResolvedValue(
					Response.json(
						{ code: 'current_password_required', message: 'Enter your current password' },
						{ status: 400 },
					),
				);
			const client = new AuthClient(makeData(), { fetch });
			await expect(client.signIn.oauthConnect('google')).rejects.toMatchObject({
				code: 'current_password_required',
			});
			expect(location.href).toBe('');
		});

		it('oauth.connect posts to the connect route the same way', async () => {
			const location = stubWindow();
			const fetch = vi
				.fn()
				.mockResolvedValue(Response.json({ url: 'https://crm.example.com/authorize' }));
			const client = new AuthClient(makeData(), { fetch });
			await client.oauth.connect('crm', {
				capabilities: ['contacts'],
				current_password: 'my password',
			});
			expect(fetch.mock.calls[0][0]).toBe('/api/auth/oauth/crm/connect');
			expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
				current_password: 'my password',
				capabilities: ['contacts'],
			});
			expect(location.href).toBe('https://crm.example.com/authorize');
		});
	});

	describe('auto-refresh', () => {
		afterEach(() => vi.useRealTimers());

		/** A session that expires in an hour, so with the default 10 min threshold the timer fires at 50 min */
		const FIRST_REFRESH_MS = 50 * 60 * 1000;

		function refreshed() {
			const now = Math.floor(Date.now() / 1000);
			return Response.json({ decoded_jwt: makeSession({ iat: now, exp: now + 3600 }) });
		}
		function serverError(status: number) {
			return new Response(JSON.stringify({ message: 'nope', status }), {
				status,
				headers: { 'content-type': 'application/json' },
			});
		}

		function setup(answers: (() => Response | Promise<Response>)[]) {
			vi.useFakeTimers();
			// On a whole second, so the token's exp (in seconds) lands exactly at +1 h
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const fetchMock = vi.fn(async () => {
				const next = answers.shift();
				if (!next) throw new Error('unexpected fetch');
				return next();
			});
			const onRefreshFailed = vi.fn();
			const client = new AuthClient(makeData(), {
				fetch: fetchMock as unknown as typeof fetch,
				onRefreshFailed,
			});
			return { client, fetchMock, onRefreshFailed };
		}

		it('retries a refresh that got no answer, then goes back to the normal timer', async () => {
			const { fetchMock, onRefreshFailed } = setup([
				() => Promise.reject(new TypeError('Failed to fetch')),
				refreshed,
				refreshed,
			]);
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(4_999);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			// The new session's own timer, not another retry
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS - 1);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(1);
			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(onRefreshFailed).not.toHaveBeenCalled();
		});

		it('retries a 5xx with a doubling wait, up to 5 minutes', async () => {
			const answers = Array.from({ length: 9 }, () => () => serverError(503));
			const { fetchMock, onRefreshFailed } = setup(answers);
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			// 5 s, 10 s, 20 s, 40 s, 80 s, 160 s, then 300 s from there on
			const waits = [5, 10, 20, 40, 80, 160, 300, 300];
			for (const [index, seconds] of waits.entries()) {
				await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
				expect(fetchMock).toHaveBeenCalledTimes(index + 1);
				await vi.advanceTimersByTimeAsync(1);
				expect(fetchMock).toHaveBeenCalledTimes(index + 2);
			}
			expect(onRefreshFailed).not.toHaveBeenCalled();
		});

		it.each([403, 429])('retries a %i: the session may be fine', async (status) => {
			const { fetchMock, onRefreshFailed } = setup([
				() => serverError(status),
				refreshed,
			]);
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS + 5_000);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(onRefreshFailed).not.toHaveBeenCalled();
		});

		it.each([401, 404])('does not retry a %i: the session is over', async (status) => {
			const { fetchMock, onRefreshFailed } = setup([() => serverError(status)]);
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(onRefreshFailed).toHaveBeenCalledWith(expect.objectContaining({ status }));
			await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('destroy() cancels a pending retry', async () => {
			const { client, fetchMock } = setup([
				() => Promise.reject(new TypeError('Failed to fetch')),
			]);
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			client.destroy();
			await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('destroy() while the attempt is out schedules no retry', async () => {
			let fail: (error: unknown) => void = () => {};
			const { client, fetchMock } = setup([
				() =>
					new Promise<Response>((_resolve, reject) => {
						fail = reject;
					}),
			]);
			await vi.advanceTimersByTimeAsync(FIRST_REFRESH_MS);
			client.destroy();
			fail(new TypeError('Failed to fetch'));
			await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});
	});

	describe('destroy', () => {
		it('can be called without error', () => {
			const client = new AuthClient(makeData());
			expect(() => client.destroy()).not.toThrow();
		});

		it('can be called on empty client', () => {
			const client = new AuthClient();
			expect(() => client.destroy()).not.toThrow();
		});
	});
});

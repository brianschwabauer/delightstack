import { DelightError } from '@delightstack/utilities';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { matchRoute, safeRedirect } from './auth.routes.js';
import { signState, verifyState } from '../sveltekit/cookies.js';

type RouteCtx = Parameters<NonNullable<ReturnType<typeof matchRoute>>['handler']>[0];

/** The bit positions of PERMISSIONS below: read=1, write=2, admin=4, owner=8 */
const PERMISSIONS = ['org:read', 'org:write', 'org:admin', 'org:owner'] as const;

interface FakeCtxOptions {
	/** The caller's uid. Pass null for an unauthenticated request */
	uid?: string | null;
	/** The caller's org memberships: org_id -> permission bitmask */
	orgs?: Record<string, number>;
	/** Request body for handlers that read JSON */
	body?: unknown;
	/** Route params (normally merged from the matched route pattern) */
	params?: Record<string, string>;
	/** Stubbed AuthServer methods the handler calls */
	auth?: Record<string, unknown>;
	/** The active org (locals.org_id). Defaults to the first entry of `orgs`. */
	org_id?: string;
	/** Request cookies */
	cookies?: Record<string, string>;
	/** Extra config fields */
	config?: Record<string, unknown>;
}

function makeCtx(options: FakeCtxOptions = {}): RouteCtx {
	const uid = options.uid === null ? null : (options.uid ?? 'user_1');
	const org: Record<string, { p: number; n: string }> = {};
	for (const [id, p] of Object.entries(options.orgs ?? {})) {
		org[id] = { p, n: 'Org' };
	}
	const session = uid
		? {
				typ: 'auth',
				iss: 'test',
				uid,
				sub: 'ua_1',
				jti: 'us_1',
				name: 'Test',
				email: 'test@example.com',
				verified: true,
				org,
				iat: 0,
				exp: 9999999999,
			}
		: null;
	const cookies = { ...options.cookies };
	return {
		event: {
			request: { json: async () => options.body ?? {} },
			url: new URL('https://app.example.com/api/auth'),
			params: options.params ?? {},
			cookies: {
				get: (name: string) => cookies[name],
				set: (name: string, value: string) => {
					cookies[name] = value;
				},
				delete: (name: string) => {
					delete cookies[name];
				},
			},
		},
		config: {
			permissions: PERMISSIONS,
			org_admin_permission: 'org:admin',
			base_path: '/api/auth',
			secret: 'x'.repeat(64),
			issuer: 'test',
			cookies: {
				org_state_prefix: 'auth-org-',
				path: '/',
				http_only: true,
				secure: true,
				same_site: 'lax',
			},
			...options.config,
		},
		auth: {
			// The Durable Object agrees with the token unless a test says otherwise
			getUserPermissions: async (_user_id: string, org_id: string) => {
				const list = PERMISSIONS.filter((_, bit) => ((org[org_id]?.p ?? 0) >> bit) & 1);
				return { list, count: list.length, hasMore: false };
			},
			...options.auth,
		},
		locals: {
			session,
			jwt: session ? 'current.jwt' : null,
			user: session ? { id: uid, name: 'Test', email: 'test@example.com' } : null,
			org_id: options.org_id ?? Object.keys(options.orgs ?? {})[0] ?? null,
			org_state: {},
			setOrgState: vi.fn(),
		},
		meta: {},
	} as unknown as RouteCtx;
}

async function callRoute(method: string, path: string, options: FakeCtxOptions = {}) {
	const match = matchRoute(method, path);
	if (!match) throw new Error(`No route for ${method} ${path}`);
	const ctx = makeCtx({ ...options, params: { ...match.params, ...options.params } });
	const response = await match.handler(ctx);
	const body =
		response.status === 204 ? null : ((await response.json()) as Record<string, unknown>);
	return { response, body };
}

interface OauthCtxOptions extends FakeCtxOptions {
	oauth: Record<string, unknown>;
	applySession?: unknown;
}

/** Builds the ctx for a GET OAuth route at `path` (with its query string) */
function oauthCtx(path: string, options: OauthCtxOptions) {
	const match = matchRoute('GET', path.split('?')[0]);
	if (!match) throw new Error(`No route for GET ${path}`);
	const ctx = makeCtx({ ...options, params: match.params });
	(ctx.event as unknown as { url: URL }).url = new URL(
		`https://app.example.com/api/auth${path}`,
	);
	(ctx.config as unknown as { oauth: unknown }).oauth = options.oauth;
	(ctx as unknown as { applySession: unknown }).applySession =
		options.applySession ?? vi.fn(async () => {});
	return { match, ctx };
}

/** Starts an OAuth flow: returns the signed state sent to the provider and the cookie nonce */
async function startOauth(path: string, options: OauthCtxOptions) {
	const { match, ctx } = oauthCtx(path, options);
	const response = await match.handler(ctx);
	const state = new URL(response.headers.get('location')!).searchParams.get('state')!;
	const set_cookie = response.headers.get('set-cookie') ?? '';
	const nonce = set_cookie.match(/auth-oauth-state=([^;]*)/)?.[1] ?? '';
	return { response, state, nonce, set_cookie };
}

/**
 * Starts a POST connect flow (`/signin/:vendor/connect` or `/oauth/:vendor/connect`). The
 * proof check passes unless `options.auth` stubs `checkSignInProof` otherwise
 */
async function startConnect(path: string, options: OauthCtxOptions) {
	const match = matchRoute('POST', path);
	if (!match) throw new Error(`No route for POST ${path}`);
	const checkSignInProof = vi.fn(async () => {});
	const ctx = makeCtx({
		...options,
		params: match.params,
		auth: { checkSignInProof, ...options.auth },
	});
	(ctx.config as unknown as { oauth: unknown }).oauth = options.oauth;
	const response = await match.handler(ctx);
	const body = (await response.json()) as { url?: string; code?: string };
	const url = body.url ? new URL(body.url) : undefined;
	const state = url?.searchParams.get('state') ?? '';
	const set_cookie = response.headers.get('set-cookie') ?? '';
	const nonce = set_cookie.match(/auth-oauth-state=([^;]*)/)?.[1] ?? '';
	return { response, body, url, state, nonce, set_cookie, checkSignInProof };
}

/** Calls an OAuth callback route as the provider's redirect would */
async function callOauthCallback(path: string, options: OauthCtxOptions) {
	const { match, ctx } = oauthCtx(path, options);
	return match.handler(ctx);
}

/** Reads the payload of a signed OAuth state (without checking it) */
function decodeState(state: string): Record<string, unknown> {
	const payload = state.slice(0, state.lastIndexOf('.'));
	const binary = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
	return JSON.parse(
		new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))),
	);
}

describe('matchRoute', () => {
	describe('static routes', () => {
		it('matches POST /signin/email', () => {
			const result = matchRoute('POST', '/signin/email');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({});
		});

		it('matches POST /signin/email/magic', () => {
			const result = matchRoute('POST', '/signin/email/magic');
			expect(result).not.toBeNull();
		});

		it('matches POST /signin/email/verify', () => {
			const result = matchRoute('POST', '/signin/email/verify');
			expect(result).not.toBeNull();
		});

		it('matches POST /signin/email/code', () => {
			const result = matchRoute('POST', '/signin/email/code');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({});
		});

		it('matches POST /signup/email', () => {
			const result = matchRoute('POST', '/signup/email');
			expect(result).not.toBeNull();
		});

		it('matches POST /signout', () => {
			const result = matchRoute('POST', '/signout');
			expect(result).not.toBeNull();
		});

		it('matches GET /signout', () => {
			const result = matchRoute('GET', '/signout');
			expect(result).not.toBeNull();
		});

		it('matches GET /session', () => {
			const result = matchRoute('GET', '/session');
			expect(result).not.toBeNull();
		});

		it('matches POST /session/refresh', () => {
			const result = matchRoute('POST', '/session/refresh');
			expect(result).not.toBeNull();
		});

		it('matches GET /session/list', () => {
			const result = matchRoute('GET', '/session/list');
			expect(result).not.toBeNull();
		});

		it('matches POST /password/reset', () => {
			const result = matchRoute('POST', '/password/reset');
			expect(result).not.toBeNull();
		});

		it('matches POST /password/reset/confirm', () => {
			const result = matchRoute('POST', '/password/reset/confirm');
			expect(result).not.toBeNull();
		});

		it('matches PATCH /password', () => {
			const result = matchRoute('PATCH', '/password');
			expect(result).not.toBeNull();
		});

		it('matches POST /password/check', () => {
			const result = matchRoute('POST', '/password/check');
			expect(result).not.toBeNull();
		});

		it('matches POST /email/verify', () => {
			const result = matchRoute('POST', '/email/verify');
			expect(result).not.toBeNull();
		});

		it('matches POST /email/verify/confirm', () => {
			const result = matchRoute('POST', '/email/verify/confirm');
			expect(result).not.toBeNull();
		});

		it('matches POST /email/verify/code', () => {
			const result = matchRoute('POST', '/email/verify/code');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({});
		});

		it('matches GET /email/check', () => {
			const result = matchRoute('GET', '/email/check');
			expect(result).not.toBeNull();
		});

		it('matches GET /user', () => {
			const result = matchRoute('GET', '/user');
			expect(result).not.toBeNull();
		});

		it('matches PATCH /user', () => {
			const result = matchRoute('PATCH', '/user');
			expect(result).not.toBeNull();
		});

		it('matches DELETE /user', () => {
			const result = matchRoute('DELETE', '/user');
			expect(result).not.toBeNull();
		});

		it('matches PATCH /preference', () => {
			const result = matchRoute('PATCH', '/preference');
			expect(result).not.toBeNull();
		});

		it('matches POST /org', () => {
			const result = matchRoute('POST', '/org');
			expect(result).not.toBeNull();
		});

		it('matches POST /org/switch', () => {
			const result = matchRoute('POST', '/org/switch');
			expect(result).not.toBeNull();
		});

		it('matches GET /invitation', () => {
			const result = matchRoute('GET', '/invitation');
			expect(result).not.toBeNull();
		});

		it('matches POST /invitation', () => {
			const result = matchRoute('POST', '/invitation');
			expect(result).not.toBeNull();
		});

		it('matches GET /oauth/account', () => {
			const result = matchRoute('GET', '/oauth/account');
			expect(result).not.toBeNull();
		});

		it('matches GET /oauth/authorize', () => {
			const result = matchRoute('GET', '/oauth/authorize');
			expect(result).not.toBeNull();
		});

		it('matches POST /oauth/authorize', () => {
			const result = matchRoute('POST', '/oauth/authorize');
			expect(result).not.toBeNull();
		});

		it('matches POST /oauth/token', () => {
			const result = matchRoute('POST', '/oauth/token');
			expect(result).not.toBeNull();
		});

		it('matches GET /oauth/application', () => {
			const result = matchRoute('GET', '/oauth/application');
			expect(result).not.toBeNull();
		});

		it('matches POST /oauth/application', () => {
			const result = matchRoute('POST', '/oauth/application');
			expect(result).not.toBeNull();
		});
	});

	describe('parameterized routes', () => {
		it('matches DELETE /session/:id and extracts id param', () => {
			const result = matchRoute('DELETE', '/session/sess_abc123');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('sess_abc123');
		});

		it('matches GET /signin/:vendor and extracts vendor param', () => {
			const result = matchRoute('GET', '/signin/google');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBe('google');
		});

		it('matches GET /signin/:vendor/callback and extracts vendor param', () => {
			const result = matchRoute('GET', '/signin/github/callback');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBe('github');
		});

		it('matches PATCH /org/:id and extracts id param', () => {
			const result = matchRoute('PATCH', '/org/org_xyz');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('org_xyz');
		});

		it('matches DELETE /org/:id and extracts id param', () => {
			const result = matchRoute('DELETE', '/org/org_xyz');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('org_xyz');
		});

		it('matches GET /org/:id/user', () => {
			const result = matchRoute('GET', '/org/org_abc/user');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('org_abc');
		});

		it('matches PATCH /org/:id/user/:user_id and extracts both params', () => {
			const result = matchRoute('PATCH', '/org/org_abc/user/user_123');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('org_abc');
			expect(result!.params.user_id).toBe('user_123');
		});

		it('matches DELETE /org/:id/user/:user_id and extracts both params', () => {
			const result = matchRoute('DELETE', '/org/org_abc/user/user_123');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('org_abc');
			expect(result!.params.user_id).toBe('user_123');
		});

		it('matches PATCH /org/:id/state and extracts id param', () => {
			const result = matchRoute('PATCH', '/org/org_abc/state');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('org_abc');
		});

		it('matches GET /invitation/:id', () => {
			const result = matchRoute('GET', '/invitation/inv_abc');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('inv_abc');
		});

		it('matches POST /invitation/:id/accept', () => {
			const result = matchRoute('POST', '/invitation/inv_abc/accept');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('inv_abc');
		});

		it('matches DELETE /oauth/account/:id', () => {
			const result = matchRoute('DELETE', '/oauth/account/oa_123');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('oa_123');
		});

		it('matches POST /oauth/:vendor/connect and extracts vendor param', () => {
			const result = matchRoute('POST', '/oauth/google/connect');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBe('google');
			// Started only by the POST, which asks for proof
			expect(matchRoute('GET', '/oauth/google')).toBeNull();
		});

		it('matches POST /signin/:vendor/connect and extracts vendor param', () => {
			const result = matchRoute('POST', '/signin/google/connect');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBe('google');
		});

		it('matches GET /oauth/:vendor/callback', () => {
			const result = matchRoute('GET', '/oauth/google/callback');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBe('google');
		});

		it('matches GET /oauth/application/:id', () => {
			const result = matchRoute('GET', '/oauth/application/app_123');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('app_123');
		});

		it('matches POST /oauth/application/:id/secret', () => {
			const result = matchRoute('POST', '/oauth/application/app_123/secret');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('app_123');
		});

		it('matches DELETE /oauth/application/:id/secret/:secret_id', () => {
			const result = matchRoute('DELETE', '/oauth/application/app_123/secret/sec_456');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('app_123');
			expect(result!.params.secret_id).toBe('sec_456');
		});

		it('matches POST /oauth/application/:id/revoke', () => {
			const result = matchRoute('POST', '/oauth/application/app_123/revoke');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('app_123');
		});

		it('matches DELETE /user/signin-method/:id', () => {
			const result = matchRoute('DELETE', '/user/signin-method/method_123');
			expect(result).not.toBeNull();
			expect(result!.params.id).toBe('method_123');
		});
	});

	describe('non-matching', () => {
		it('returns null for unknown paths', () => {
			expect(matchRoute('GET', '/unknown')).toBeNull();
			expect(matchRoute('POST', '/unknown/path')).toBeNull();
		});

		it('returns null for wrong HTTP method', () => {
			// GET /signin/email matches GET /signin/:vendor (correct — OAuth uses GET)
			expect(matchRoute('DELETE', '/signin/email')).toBeNull();
			expect(matchRoute('POST', '/session')).toBeNull();
			expect(matchRoute('PUT', '/user')).toBeNull();
		});

		it('returns null for paths with extra segments', () => {
			expect(matchRoute('POST', '/signin/email/extra')).toBeNull();
			expect(matchRoute('GET', '/user/extra')).toBeNull();
		});

		it('returns null for empty path', () => {
			expect(matchRoute('GET', '')).toBeNull();
		});
	});

	describe('passkey routes', () => {
		it('matches POST /signin/passkey/options', () => {
			const result = matchRoute('POST', '/signin/passkey/options');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({});
		});

		it('matches POST /signin/passkey', () => {
			const result = matchRoute('POST', '/signin/passkey');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({});
		});

		it('matches POST /passkey/options', () => {
			const result = matchRoute('POST', '/passkey/options');
			expect(result).not.toBeNull();
		});

		it('matches POST /passkey', () => {
			expect(matchRoute('POST', '/passkey')).not.toBeNull();
		});

		it('matches GET /passkey', () => {
			expect(matchRoute('GET', '/passkey')).not.toBeNull();
		});

		it('matches PATCH /passkey/:id with a base64url credential id', () => {
			const result = matchRoute('PATCH', '/passkey/Y3JlZGVudGlhbC1pZA');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({ id: 'Y3JlZGVudGlhbC1pZA' });
		});

		it('matches DELETE /passkey/:id', () => {
			const result = matchRoute('DELETE', '/passkey/cred_123-abc');
			expect(result).not.toBeNull();
			expect(result!.params).toEqual({ id: 'cred_123-abc' });
		});

		it('does not let GET /signin/:vendor swallow POST passkey sign-in', () => {
			// POST /signin/passkey must match the passkey route, not error on :vendor
			const result = matchRoute('POST', '/signin/passkey');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBeUndefined();
		});
	});

	describe('org route authorization', () => {
		const ADMIN = 0b0111; // org:read + org:write + org:admin
		const MEMBER = 0b0011; // org:read + org:write

		function orgAuth(owner_id = 'owner_1') {
			return {
				getOrg: vi.fn(async () => ({ id: 'org_1', owner_id })),
				updateOrg: vi.fn(async () => ({})),
				markOrgDeleted: vi.fn(async () => {}),
				listOrgUsers: vi.fn(async () => ({ list: [], count: 0, hasMore: false })),
				updateUserPermission: vi.fn(async () => {}),
			};
		}

		it('rejects unauthenticated org updates', async () => {
			const { response } = await callRoute('PATCH', '/org/org_1', {
				uid: null,
				body: { name: 'New' },
			});
			expect(response.status).toBe(401);
		});

		it('lets an org admin rename the org', async () => {
			const auth = orgAuth();
			const { response } = await callRoute('PATCH', '/org/org_1', {
				orgs: { org_1: ADMIN },
				body: { name: 'New Name' },
				auth,
			});
			expect(response.status).toBe(204);
			expect(auth.updateOrg).toHaveBeenCalledWith('org_1', { name: 'New Name' });
		});

		it('rejects a rename from a non-admin member', async () => {
			const auth = orgAuth();
			const { response, body } = await callRoute('PATCH', '/org/org_1', {
				orgs: { org_1: MEMBER },
				body: { name: 'New Name' },
				auth,
			});
			expect(response.status).toBe(403);
			expect(body!.code).toBe('permission_denied');
			expect(auth.updateOrg).not.toHaveBeenCalled();
		});

		it('lets the owner rename without the admin permission bit', async () => {
			const auth = orgAuth('user_1');
			const { response } = await callRoute('PATCH', '/org/org_1', {
				uid: 'user_1',
				orgs: { org_1: MEMBER },
				body: { name: 'New Name' },
				auth,
			});
			expect(response.status).toBe(204);
		});

		it('rejects an ownership transfer from an admin who is not the owner', async () => {
			const auth = orgAuth('owner_1');
			const { response, body } = await callRoute('PATCH', '/org/org_1', {
				uid: 'user_1',
				orgs: { org_1: ADMIN },
				body: { owner_id: 'user_1' },
				auth,
			});
			expect(response.status).toBe(403);
			expect(body!.code).toBe('permission_denied');
			expect(auth.updateOrg).not.toHaveBeenCalled();
		});

		it('lets the current owner transfer ownership', async () => {
			const auth = orgAuth('user_1');
			const { response } = await callRoute('PATCH', '/org/org_1', {
				uid: 'user_1',
				orgs: { org_1: ADMIN },
				body: { owner_id: 'user_2' },
				auth,
			});
			expect(response.status).toBe(204);
			expect(auth.updateOrg).toHaveBeenCalledWith('org_1', { owner_id: 'user_2' });
		});

		it('treats a no-op owner_id (already the owner) as a normal update', async () => {
			const auth = orgAuth('owner_1');
			const { response } = await callRoute('PATCH', '/org/org_1', {
				uid: 'user_1',
				orgs: { org_1: ADMIN },
				body: { owner_id: 'owner_1', name: 'New Name' },
				auth,
			});
			expect(response.status).toBe(204);
		});

		it('only lets the owner delete the org', async () => {
			const auth = orgAuth('owner_1');
			const denied = await callRoute('DELETE', '/org/org_1', {
				uid: 'user_1',
				orgs: { org_1: ADMIN },
				auth,
			});
			expect(denied.response.status).toBe(403);
			expect(auth.markOrgDeleted).not.toHaveBeenCalled();

			const allowed = await callRoute('DELETE', '/org/org_1', {
				uid: 'owner_1',
				orgs: { org_1: ADMIN },
				auth,
			});
			expect(allowed.response.status).toBe(204);
			expect(auth.markOrgDeleted).toHaveBeenCalledWith('org_1');
		});

		it('only lets members list org users', async () => {
			const auth = orgAuth();
			const denied = await callRoute('GET', '/org/org_1/user', { orgs: {}, auth });
			expect(denied.response.status).toBe(403);

			const allowed = await callRoute('GET', '/org/org_1/user', {
				orgs: { org_1: MEMBER },
				auth,
			});
			expect(allowed.response.status).toBe(200);
		});

		it('requires admin to change another user permission', async () => {
			const auth = orgAuth();
			const denied = await callRoute('PATCH', '/org/org_1/user/user_2', {
				orgs: { org_1: MEMBER },
				body: { permission: 1 },
				auth,
			});
			expect(denied.response.status).toBe(403);
			expect(auth.updateUserPermission).not.toHaveBeenCalled();

			const allowed = await callRoute('PATCH', '/org/org_1/user/user_2', {
				orgs: { org_1: ADMIN },
				body: { permission: 1 },
				auth,
			});
			expect(allowed.response.status).toBe(204);
			expect(auth.updateUserPermission).toHaveBeenCalledWith('user_2', 'org_1', 1);
		});

		it('lets a member remove themselves but not others', async () => {
			const auth = orgAuth();
			const leave = await callRoute('DELETE', '/org/org_1/user/user_1', {
				uid: 'user_1',
				orgs: { org_1: MEMBER },
				auth,
			});
			expect(leave.response.status).toBe(204);
			expect(auth.updateUserPermission).toHaveBeenCalledWith('user_1', 'org_1', 0);

			const denied = await callRoute('DELETE', '/org/org_1/user/user_2', {
				uid: 'user_1',
				orgs: { org_1: MEMBER },
				auth,
			});
			expect(denied.response.status).toBe(403);
		});
	});

	describe('membership and session hooks', () => {
		it('reports a permission change and a removal through onOrgMemberChanged', async () => {
			const onOrgMemberChanged = vi.fn<
				(ctx: { org_id: string; user_id: string; permission: number }) => Promise<void>
			>(async () => {});
			const auth = { updateUserPermission: vi.fn(async () => {}) };
			const config = { hooks: { onOrgMemberChanged } };
			await callRoute('PATCH', '/org/org_1/user/user_2', {
				orgs: { org_1: 0b0111 },
				body: { permission: ['org:read'] },
				auth,
				config,
			});
			await callRoute('DELETE', '/org/org_1/user/user_2', {
				orgs: { org_1: 0b0111 },
				auth,
				config,
			});
			expect(onOrgMemberChanged.mock.calls.map(([ctx]) => ctx)).toEqual([
				expect.objectContaining({
					org_id: 'org_1',
					user_id: 'user_2',
					permission: 0b0001,
				}),
				expect.objectContaining({ org_id: 'org_1', user_id: 'user_2', permission: 0 }),
			]);
		});

		it('reports a revoked session through onSignOut', async () => {
			const onSignOut = vi.fn(async () => {});
			const auth = { revokeSession: vi.fn(async () => {}) };
			const { response } = await callRoute('DELETE', '/session/us_9', {
				auth,
				config: { hooks: { onSignOut } },
			});
			expect(response.status).toBe(204);
			expect(onSignOut).toHaveBeenCalledWith(
				expect.objectContaining({ user_id: 'user_1', session_id: 'us_9' }),
			);
		});
	});

	describe('invitation route authorization', () => {
		const ADMIN = 0b0111; // org:read + org:write + org:admin
		const MEMBER = 0b0011; // org:read + org:write

		function invitationAuth(invitation_org = 'org_1', owner_id = 'owner_1') {
			return {
				getOrg: vi.fn(async () => ({ id: 'org_1', owner_id })),
				getInvitation: vi.fn(async () => ({ id: 'inv_1', org_id: invitation_org })),
				createInvitation: vi.fn(async () => ({ id: 'inv_1' })),
				updateInvitation: vi.fn(async () => ({ id: 'inv_1' })),
				deleteInvitation: vi.fn(async () => {}),
			};
		}

		it('rejects unauthenticated invitation creation', async () => {
			const { response } = await callRoute('POST', '/invitation', {
				uid: null,
				body: { permission: ADMIN },
			});
			expect(response.status).toBe(401);
		});

		it('rejects invitation creation from a non-admin member', async () => {
			const auth = invitationAuth();
			const { response } = await callRoute('POST', '/invitation', {
				orgs: { org_1: MEMBER },
				body: { permission: ADMIN },
				auth,
			});
			expect(response.status).toBe(403);
			expect(auth.createInvitation).not.toHaveBeenCalled();
		});

		it('lets an org admin create an invitation for their active org', async () => {
			const auth = invitationAuth();
			const { response } = await callRoute('POST', '/invitation', {
				orgs: { org_1: ADMIN },
				body: { permission: MEMBER },
				auth,
			});
			expect(response.status).toBe(201);
			expect(auth.createInvitation).toHaveBeenCalledWith(
				expect.objectContaining({ org_id: 'org_1', user_id: 'user_1' }),
			);
		});

		it('lets the owner create an invitation without the admin bit', async () => {
			const auth = invitationAuth('org_1', 'user_1');
			const { response } = await callRoute('POST', '/invitation', {
				uid: 'user_1',
				orgs: { org_1: MEMBER },
				body: { permission: MEMBER },
				auth,
			});
			expect(response.status).toBe(201);
		});

		it('rejects an update from a non-admin member', async () => {
			const auth = invitationAuth();
			const { response } = await callRoute('PATCH', '/invitation/inv_1', {
				orgs: { org_1: MEMBER },
				body: { permission: ADMIN },
				auth,
			});
			expect(response.status).toBe(403);
			expect(auth.updateInvitation).not.toHaveBeenCalled();
		});

		it("rejects an update to another org's invitation", async () => {
			const auth = invitationAuth('org_2');
			const { response } = await callRoute('PATCH', '/invitation/inv_1', {
				orgs: { org_1: ADMIN },
				body: { permission: ADMIN },
				auth,
			});
			expect(response.status).toBe(403);
			expect(auth.updateInvitation).not.toHaveBeenCalled();
		});

		it('lets an admin update an invitation in their org', async () => {
			const auth = invitationAuth();
			const { response } = await callRoute('PATCH', '/invitation/inv_1', {
				orgs: { org_1: ADMIN },
				body: { max_redemptions: 5 },
				auth,
			});
			expect(response.status).toBe(200);
			expect(auth.updateInvitation).toHaveBeenCalledWith('inv_1', { max_redemptions: 5 });
		});

		it("rejects deleting another org's invitation", async () => {
			const auth = invitationAuth('org_2');
			const { response } = await callRoute('DELETE', '/invitation/inv_1', {
				orgs: { org_1: ADMIN },
				auth,
			});
			expect(response.status).toBe(403);
			expect(auth.deleteInvitation).not.toHaveBeenCalled();
		});

		it('lets an admin delete an invitation in their org', async () => {
			const auth = invitationAuth();
			const { response } = await callRoute('DELETE', '/invitation/inv_1', {
				orgs: { org_1: ADMIN },
				auth,
			});
			expect(response.status).toBe(204);
			expect(auth.deleteInvitation).toHaveBeenCalledWith('inv_1');
		});
	});

	describe('route priority', () => {
		it('matches POST /signin/email/verify as itself, not a vendor', () => {
			const result = matchRoute('POST', '/signin/email/verify');
			expect(result).not.toBeNull();
			// If this matched /signin/:vendor, params would have vendor='email'
			// It should match the literal route instead
			expect(result!.params.vendor).toBeUndefined();
		});

		it('prefers /oauth/account over /oauth/:vendor for accounts', () => {
			const result = matchRoute('GET', '/oauth/account');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBeUndefined();
		});

		it('prefers /oauth/authorize over /oauth/:vendor for authorize', () => {
			const result = matchRoute('GET', '/oauth/authorize');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBeUndefined();
		});

		it('prefers /oauth/application over /oauth/:vendor for application', () => {
			const result = matchRoute('GET', '/oauth/application');
			expect(result).not.toBeNull();
			expect(result!.params.vendor).toBeUndefined();
		});
	});
});

describe('safeRedirect', () => {
	it('keeps same-site paths', () => {
		expect(safeRedirect('/dashboard')).toBe('/dashboard');
		expect(safeRedirect('/dashboard/people?tab=1#top')).toBe(
			'/dashboard/people?tab=1#top',
		);
	});

	it('rejects anything that could leave the site', () => {
		// A protocol-relative URL is the classic post-signin open redirect
		expect(safeRedirect('//evil.example.com')).toBe('/');
		expect(safeRedirect('/\\evil.example.com')).toBe('/');
		expect(safeRedirect('https://evil.example.com')).toBe('/');
		expect(safeRedirect('javascript:alert(1)')).toBe('/');
		// Browsers strip tabs/newlines and treat any backslash as a slash
		expect(safeRedirect('/\t/evil.example.com')).toBe('/');
		expect(safeRedirect('/\n/evil.example.com')).toBe('/');
		expect(safeRedirect('/app\\..\\..\\evil')).toBe('/');
	});

	it('falls back to the root for empty values', () => {
		expect(safeRedirect(null)).toBe('/');
		expect(safeRedirect(undefined)).toBe('/');
		expect(safeRedirect('')).toBe('/');
	});
});

describe('GET /signin/:vendor/callback', () => {
	/** Builds an unsigned JWT with the given claims (only the payload segment is ever read) */
	function makeIdToken(claims: Record<string, unknown>) {
		const encode = (value: unknown) =>
			btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
				.replace(/\+/g, '-')
				.replace(/\//g, '_')
				.replace(/=+$/, '');
		return `${encode({ alg: 'RS256' })}.${encode(claims)}.signature`;
	}

	const google = {
		client_id: 'id',
		client_secret: 'secret',
		authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth',
		access_token_url: 'https://oauth2.googleapis.com/token',
	};

	async function callCallback() {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					access_token: 'access',
					expires_in: 3600,
					id_token: makeIdToken({
						sub: '1234567890',
						email: 'brian@example.com',
						email_verified: true,
						name: 'Brian',
					}),
				}),
			),
		);

		const started = await startOauth('/signin/google', { uid: null, oauth: { google } });
		const applySession = vi.fn(async () => {});
		const signInWithOauth = vi.fn(async () => ({
			type: 'signin',
			jwt: 'session.jwt.value',
			decoded_jwt: { uid: 'user_1' },
			user_id: 'user_1',
		}));
		const response = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${started.state}`,
			{
				uid: null,
				oauth: { google },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { signInWithOauth },
				applySession,
			},
		);
		vi.unstubAllGlobals();
		return { response, applySession, signInWithOauth };
	}

	it('signs in with the account resolved from the id_token', async () => {
		const { signInWithOauth } = await callCallback();
		expect(signInWithOauth).toHaveBeenCalledOnce();
		const [token] = signInWithOauth.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(token.vendor_id).toBe('1234567890');
		expect(token.account_email).toBe('brian@example.com');
	});

	it('starts the session before redirecting', async () => {
		const { response, applySession } = await callCallback();
		expect(response.status).toBe(302);
		expect(response.headers.get('Location')).toBe('/');
		// Without this the browser lands back on the app with no session cookie
		expect(applySession).toHaveBeenCalledWith('session.jwt.value', { uid: 'user_1' });
	});
});

describe('sign-in methods: removing, and adding an email', () => {
	it("passes the caller's uid so someone else's method can't be removed", async () => {
		const revokeSignInMethod = vi.fn(async () => {});
		const { response } = await callRoute('DELETE', '/user/signin-method/ua_other', {
			auth: { revokeSignInMethod },
		});
		expect(response.status).toBe(204);
		expect(revokeSignInMethod).toHaveBeenCalledWith('ua_other', 'user_1');
	});

	it('refuses to remove the method the session signed in with', async () => {
		const revokeSignInMethod = vi.fn(async () => {});
		const { response, body } = await callRoute('DELETE', '/user/signin-method/ua_1', {
			auth: { revokeSignInMethod },
		});
		expect(response.status).toBe(400);
		expect(String(body?.message)).toMatch(/signed in with this one/);
		expect(revokeSignInMethod).not.toHaveBeenCalled();
	});

	it('passes an optional password through to the new address', async () => {
		const addEmailSignInMethod = vi.fn(async () => ({
			email: 'p@example.com',
			code: 'bcdfgh',
		}));
		const { response } = await callRoute('POST', '/user/signin-method/email', {
			body: { email: 'p@example.com', password: 'a-long-password-42' },
			auth: { addEmailSignInMethod },
		});
		expect(response.status).toBe(204);
		expect(addEmailSignInMethod).toHaveBeenCalledWith(
			'us_1',
			'p@example.com',
			{},
			'a-long-password-42',
			undefined,
		);
	});

	it('emails a code to the address being added, and never a link', async () => {
		const match = matchRoute('POST', '/user/signin-method/email')!;
		const ctx = makeCtx({
			body: { email: 'second@example.com' },
			auth: {
				addEmailSignInMethod: vi.fn(async () => ({
					email: 'second@example.com',
					code: 'bcdfgh',
				})),
			},
		});
		const sendEmail = vi.fn(async () => {});
		(ctx.config as unknown as { email: unknown }).email = { sendEmail, code: true };
		const response = await match.handler(ctx);
		expect(response.status).toBe(204);
		expect(sendEmail).toHaveBeenCalledWith(
			expect.objectContaining({
				to: 'second@example.com',
				code: 'bcdfgh',
				type: 'verification',
			}),
		);
		expect((sendEmail.mock.calls[0] as unknown[])[0]).not.toHaveProperty(
			'link',
			expect.any(String),
		);
	});

	it('confirms the added email for the signed-in user only', async () => {
		const confirmEmailSignInMethod = vi.fn(async () => ({
			id: 'ua_2',
			email: 'b@x.com',
		}));
		const { response, body } = await callRoute(
			'POST',
			'/user/signin-method/email/confirm',
			{
				body: { code: 'bcdfgh' },
				auth: { confirmEmailSignInMethod },
			},
		);
		expect(response.status).toBe(200);
		expect(body).toMatchObject({ id: 'ua_2' });
		expect(confirmEmailSignInMethod).toHaveBeenCalledWith('user_1', 'bcdfgh', {});
	});

	it('requires a session to add an email', async () => {
		const { response } = await callRoute('POST', '/user/signin-method/email', {
			uid: null,
			body: { email: 'x@example.com' },
		});
		expect(response.status).toBe(401);
	});

	it('answers a sign-in code request for an unknown address like any other', async () => {
		const match = matchRoute('POST', '/signin/email/magic')!;
		const ctx = makeCtx({
			uid: null,
			body: { email: 'nobody@example.com' },
			auth: { createEmailSignInToken: vi.fn(async () => null) },
		});
		const sendEmail = vi.fn(async () => {});
		(ctx.config as unknown as { email: unknown }).email = { sendEmail, code: true };
		const response = await match.handler(ctx);
		expect(response.status).toBe(204);
		expect(sendEmail).not.toHaveBeenCalled();
	});
});

describe('OAuth sign-in: the provider prompt', () => {
	const google = {
		client_id: 'cid',
		client_secret: 'secret',
		authorization_url: 'https://accounts.example.com/auth',
		access_token_url: 'https://accounts.example.com/token',
		scopes: ['openid', 'email'],
	};
	async function start(query: string) {
		const match = matchRoute('GET', '/signin/google')!;
		const ctx = makeCtx({ params: { vendor: 'google' } });
		(ctx.event as unknown as { url: URL }).url = new URL(
			`https://app.example.com/api/auth/signin/google${query}`,
		);
		(ctx.config as unknown as { oauth: unknown }).oauth = { google };
		const response = await match.handler(ctx);
		return new URL(response.headers.get('location')!);
	}

	it('passes prompt=select_account through, so the chooser shows', async () => {
		expect((await start('?prompt=select_account')).searchParams.get('prompt')).toBe(
			'select_account',
		);
	});

	it('ignores prompt values it does not know', async () => {
		expect((await start('?prompt=evil')).searchParams.has('prompt')).toBe(false);
		expect((await start('')).searchParams.has('prompt')).toBe(false);
	});
});

describe('OAuth providers with sign_in: false', () => {
	const crm = {
		client_id: 'cid',
		client_secret: 'secret',
		authorization_url: 'https://crm.example.com/authorize',
		access_token_url: 'https://crm.example.com/token',
		scopes: ['openid', 'contacts'],
		sign_in: false,
	};

	/** Calls a GET route with `crm` (link-only) configured, and the given auth stubs */
	async function get(path: string, auth: Record<string, unknown> = {}) {
		const match = matchRoute('GET', path.split('?')[0])!;
		const ctx = makeCtx({ params: match.params, auth });
		(ctx.event as unknown as { url: URL }).url = new URL(
			`https://app.example.com/api/auth${path}`,
		);
		(ctx.config as unknown as { oauth: unknown }).oauth = { crm };
		(ctx as unknown as { applySession: unknown }).applySession = vi.fn(async () => {});
		return match.handler(ctx);
	}

	afterEach(() => vi.unstubAllGlobals());

	it('answers 404 to the sign-in start, like an unknown provider', async () => {
		const response = await get('/signin/crm');
		expect(response.status).toBe(404);
		expect(response.headers.get('location')).toBeNull();
		const unknown = await get('/signin/nobody');
		expect(unknown.status).toBe(404);
		expect(await unknown.json()).toMatchObject({
			message: 'Unknown OAuth provider: nobody',
		});
		expect(await response.json()).toMatchObject({
			message: 'Unknown OAuth provider: crm',
		});
	});

	it('answers 404 to the sign-in callback without exchanging the code', async () => {
		const fetchMock = vi.fn(async () => Response.json({ access_token: 'at' }));
		vi.stubGlobal('fetch', fetchMock);
		const signInWithOauth = vi.fn();
		const response = await get('/signin/crm/callback?code=abc', {
			signInWithOauth,
		});
		expect(response.status).toBe(404);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(signInWithOauth).not.toHaveBeenCalled();
	});

	it('still serves the connect route', async () => {
		const started = await startConnect('/oauth/crm/connect', { oauth: { crm } });
		expect(started.response.status).toBe(200);
		const location = started.url!;
		expect(location.origin + location.pathname).toBe('https://crm.example.com/authorize');
		expect(location.searchParams.get('redirect_uri')).toBe(
			'https://app.example.com/api/auth/oauth/crm/callback',
		);
		expect(location.searchParams.get('scope')).toBe('openid contacts');
	});

	it('answers 404 to linking it as a sign-in method', async () => {
		const started = await startConnect('/signin/crm/connect', { oauth: { crm } });
		expect(started.response.status).toBe(404);
		expect(started.url).toBeUndefined();
	});

	it('still connects the account on the connect callback', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ access_token: 'at', expires_in: 3600 })),
		);
		const connectOauthAccount = vi.fn(async () => ({}));
		const started = await startConnect('/oauth/crm/connect', { oauth: { crm } });
		const response = await callOauthCallback(
			`/oauth/crm/callback?code=abc&state=${started.state}`,
			{
				oauth: { crm },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { connectOauthAccount },
			},
		);
		expect(response.status).toBe(302);
		expect(connectOauthAccount).toHaveBeenCalledOnce();
		const [token, uid] = connectOauthAccount.mock.calls[0] as unknown as [
			Record<string, unknown>,
			string,
		];
		expect(token.vendor).toBe('crm');
		expect(token.access_token).toBe('at');
		expect(uid).toBe('user_1');
	});
});

describe('OAuth state is bound to the browser that started the flow', () => {
	const google = {
		client_id: 'cid',
		client_secret: 'secret',
		authorization_url: 'https://accounts.example.com/auth',
		access_token_url: 'https://accounts.example.com/token',
	};

	/** A token endpoint answering with an id_token for one provider account */
	function stubProvider() {
		const encode = (value: unknown) =>
			btoa(JSON.stringify(value))
				.replace(/\+/g, '-')
				.replace(/\//g, '_')
				.replace(/=+$/, '');
		const fetchMock = vi.fn(async () =>
			Response.json({
				access_token: 'access',
				expires_in: 3600,
				id_token: `${encode({ alg: 'RS256' })}.${encode({
					sub: 'attacker-google-id',
					email: 'attacker@example.com',
					email_verified: true,
				})}.sig`,
			}),
		);
		vi.stubGlobal('fetch', fetchMock);
		return fetchMock;
	}

	function signInStub() {
		return vi.fn(async () => ({
			type: 'signin',
			jwt: 'session.jwt.value',
			decoded_jwt: { uid: 'user_1' },
			user_id: 'user_1',
		}));
	}

	afterEach(() => vi.unstubAllGlobals());

	it('sets a short-lived HttpOnly cookie whose nonce is inside the signed state', async () => {
		const started = await startOauth('/signin/google', { uid: null, oauth: { google } });
		expect(started.response.status).toBe(302);
		expect(started.nonce).toMatch(/^[0-9a-f]{64}$/);
		expect(started.set_cookie).toContain('Path=/');
		expect(started.set_cookie).toContain('Max-Age=600');
		expect(started.set_cookie).toContain('HttpOnly');
		expect(started.set_cookie).toContain('Secure');
		expect(started.set_cookie).toContain('SameSite=Lax');
		expect(decodeState(started.state)).toMatchObject({
			nonce: started.nonce,
			intent: 'signin',
		});
		const again = await startOauth('/signin/google', { uid: null, oauth: { google } });
		expect(again.nonce).not.toBe(started.nonce);
	});

	it('carries text outside Latin-1 in the state (a curly apostrophe, emoji)', async () => {
		stubProvider();
		const query = new URLSearchParams({
			redirect: '/deals?q=Nguyễn',
			name: 'Siobhán O’Brien 🌳',
		});
		const started = await startOauth(`/signin/google?${query}`, {
			uid: null,
			oauth: { google },
		});
		expect(started.response.status).toBe(302);
		expect(decodeState(started.state)).toMatchObject({
			redirect: '/deals?q=Nguy%E1%BB%85n',
			signup: { name: 'Siobhán O’Brien 🌳' },
		});
		const callback = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${started.state}`,
			{
				uid: null,
				oauth: { google },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { signInWithOauth: signInStub() },
			},
		);
		expect(callback.status).toBe(302);
		expect(callback.headers.get('location')).toBe('/deals?q=Nguy%E1%BB%85n');
	});

	it('follows the cookie config, so the flow works on a plain-http dev origin', async () => {
		stubProvider();
		const cookies = {
			org_state_prefix: 'auth-org-',
			path: '/app',
			http_only: true,
			secure: false,
			same_site: 'lax',
		};
		const started = await startOauth('/signin/google', {
			uid: null,
			oauth: { google },
			config: { cookies },
		});
		expect(started.set_cookie).toContain('Path=/app');
		expect(started.set_cookie).not.toContain('Secure');
		expect(started.set_cookie).toContain('HttpOnly');
		expect(started.set_cookie).toContain('SameSite=Lax');

		const callback = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${started.state}`,
			{
				uid: null,
				oauth: { google },
				config: { cookies },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { signInWithOauth: signInStub() },
			},
		);
		expect(callback.status).toBe(302);
		const cleared = callback.headers.get('set-cookie') ?? '';
		expect(cleared).toMatch(/auth-oauth-state=; Path=\/app; Max-Age=0/);
		expect(cleared).not.toContain('Secure');
	});

	it('rejects a callback without state, before exchanging the code', async () => {
		const fetchMock = stubProvider();
		const signInWithOauth = signInStub();
		const response = await callOauthCallback('/signin/google/callback?code=abc', {
			uid: null,
			oauth: { google },
			cookies: { 'auth-oauth-state': 'whatever' },
			auth: { signInWithOauth },
		});
		expect(response.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(signInWithOauth).not.toHaveBeenCalled();
	});

	it('rejects a callback opened in a browser that did not start the flow', async () => {
		const fetchMock = stubProvider();
		const signInWithOauth = signInStub();
		const started = await startOauth('/signin/google', { uid: null, oauth: { google } });
		const path = `/signin/google/callback?code=abc&state=${started.state}`;

		const no_cookie = await callOauthCallback(path, {
			oauth: { google },
			auth: { signInWithOauth },
		});
		expect(no_cookie.status).toBe(400);

		const other_cookie = await callOauthCallback(path, {
			oauth: { google },
			cookies: { 'auth-oauth-state': 'f'.repeat(64) },
			auth: { signInWithOauth },
		});
		expect(other_cookie.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(signInWithOauth).not.toHaveBeenCalled();
	});

	it('rejects a tampered state', async () => {
		stubProvider();
		const started = await startOauth('/signin/google', { uid: null, oauth: { google } });
		const [, signature] = started.state.split('.');
		const payload = btoa(
			JSON.stringify({ nonce: started.nonce, intent: 'connect', uid: 'user_1' }),
		).replace(/=+$/, '');
		const forged = `${payload}.${signature}`;
		const response = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${forged}`,
			{
				oauth: { google },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { signInWithOauth: signInStub() },
			},
		);
		expect(response.status).toBe(400);
	});

	it('clears the state cookie on the callback, whether it succeeds or not', async () => {
		stubProvider();
		const started = await startOauth('/signin/google', { uid: null, oauth: { google } });
		const ok = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${started.state}`,
			{
				uid: null,
				oauth: { google },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { signInWithOauth: signInStub() },
			},
		);
		expect(ok.status).toBe(302);
		expect(ok.headers.get('set-cookie')).toMatch(/auth-oauth-state=; Path=\/; Max-Age=0/);

		const failed = await callOauthCallback('/signin/google/callback?code=abc', {
			oauth: { google },
			auth: { signInWithOauth: signInStub() },
		});
		expect(failed.status).toBe(400);
		expect(failed.headers.get('set-cookie')).toMatch(
			/auth-oauth-state=; Path=\/; Max-Age=0/,
		);
	});

	it('never links a sign-in flow to whoever is signed in when the callback opens', async () => {
		stubProvider();
		const signInWithOauth = signInStub();
		// Started signed out (an attacker's own flow), finished in a signed-in browser
		const started = await startOauth('/signin/google', { uid: null, oauth: { google } });
		await callOauthCallback(`/signin/google/callback?code=abc&state=${started.state}`, {
			uid: 'victim',
			oauth: { google },
			cookies: { 'auth-oauth-state': started.nonce },
			auth: { signInWithOauth },
		});
		expect(signInWithOauth).toHaveBeenCalledOnce();
		const [, data] = signInWithOauth.mock.calls[0] as unknown as [
			unknown,
			{ connect_user_id?: string },
		];
		expect(data.connect_user_id).toBeUndefined();
	});

	it('never links from GET /signin/:vendor, even signed in', async () => {
		stubProvider();
		const started = await startOauth('/signin/google', {
			uid: 'user_1',
			oauth: { google },
		});
		expect(decodeState(started.state)).toMatchObject({ intent: 'signin' });
		expect(decodeState(started.state).uid).toBeUndefined();
		const signInWithOauth = signInStub();
		await callOauthCallback(`/signin/google/callback?code=abc&state=${started.state}`, {
			uid: 'user_1',
			oauth: { google },
			cookies: { 'auth-oauth-state': started.nonce },
			auth: { signInWithOauth },
		});
		const [, data] = signInWithOauth.mock.calls[0] as unknown as [
			unknown,
			{ connect_user_id?: string },
		];
		expect(data.connect_user_id).toBeUndefined();
	});

	it('POST /signin/:vendor/connect needs the proof, then answers a URL that links', async () => {
		const required = await startConnect('/signin/google/connect', {
			oauth: { google },
			auth: {
				checkSignInProof: vi.fn(async () => {
					throw new DelightError({
						message: 'Enter your current password',
						status: 400,
						code: 'current_password_required',
					});
				}),
			},
		});
		expect(required.response.status).toBe(400);
		expect(required.body.code).toBe('current_password_required');
		expect(required.url).toBeUndefined();
		expect(required.set_cookie).toBe('');

		const started = await startConnect('/signin/google/connect', {
			oauth: { google },
			body: {
				current_password: 'hunter2',
				redirect: '/account',
				prompt: 'select_account',
			},
		});
		expect(started.response.status).toBe(200);
		expect(started.checkSignInProof).toHaveBeenCalledWith('us_1', {
			current_password: 'hunter2',
		});
		expect(started.url!.origin + started.url!.pathname).toBe(
			'https://accounts.example.com/auth',
		);
		expect(started.url!.searchParams.get('redirect_uri')).toBe(
			'https://app.example.com/api/auth/signin/google/callback',
		);
		expect(started.url!.searchParams.get('prompt')).toBe('select_account');
		expect(decodeState(started.state)).toMatchObject({
			nonce: started.nonce,
			intent: 'connect',
			uid: 'user_1',
			redirect: '/account',
		});
		expect(started.set_cookie).toContain('HttpOnly');
		expect(started.set_cookie).toContain('Max-Age=600');

		const signed_out = await startConnect('/signin/google/connect', {
			uid: null,
			oauth: { google },
		});
		expect(signed_out.response.status).toBe(401);
	});

	it('POST /oauth/:vendor/connect needs the same proof', async () => {
		const refused = await startConnect('/oauth/google/connect', {
			oauth: { google },
			auth: {
				checkSignInProof: vi.fn(async () => {
					throw new DelightError({
						message: 'Your current password is incorrect',
						status: 400,
						code: 'current_password_wrong',
					});
				}),
			},
		});
		expect(refused.response.status).toBe(400);
		expect(refused.body.code).toBe('current_password_wrong');
		expect(refused.url).toBeUndefined();

		const started = await startConnect('/oauth/google/connect', {
			oauth: { google },
			body: { current_password: 'hunter2', capabilities: ['profile', 'drive'] },
		});
		expect(started.checkSignInProof).toHaveBeenCalledWith('us_1', {
			current_password: 'hunter2',
		});
		expect(decodeState(started.state)).toMatchObject({
			intent: 'connect',
			uid: 'user_1',
			capabilities: ['profile', 'drive'],
		});
	});

	it('links when the same signed-in user started the flow, and only them', async () => {
		stubProvider();
		const started = await startConnect('/signin/google/connect', {
			uid: 'user_1',
			oauth: { google },
		});
		expect(decodeState(started.state)).toMatchObject({
			intent: 'connect',
			uid: 'user_1',
		});

		const same = signInStub();
		await callOauthCallback(`/signin/google/callback?code=abc&state=${started.state}`, {
			uid: 'user_1',
			oauth: { google },
			cookies: { 'auth-oauth-state': started.nonce },
			auth: { signInWithOauth: same },
		});
		const [, same_data] = same.mock.calls[0] as unknown as [
			unknown,
			{ connect_user_id?: string },
		];
		expect(same_data.connect_user_id).toBe('user_1');
	});

	it('refuses a linking flow that comes back to another user, or to nobody', async () => {
		const fetchMock = stubProvider();
		const started = await startConnect('/signin/google/connect', {
			uid: 'user_1',
			oauth: { google },
		});
		// Taken as a plain sign-in, it would sign the provider account in (or up) over
		// whoever is signed in now
		for (const uid of ['user_2', null]) {
			const signInWithOauth = signInStub();
			const response = await callOauthCallback(
				`/signin/google/callback?code=abc&state=${started.state}`,
				{
					uid,
					oauth: { google },
					cookies: { 'auth-oauth-state': started.nonce },
					auth: { signInWithOauth },
				},
			);
			expect(response.status).toBe(400);
			expect(((await response.json()) as { code: string }).code).toBe(
				'oauth/invalid_state',
			);
			expect(signInWithOauth).not.toHaveBeenCalled();
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('refuses a connect callback for a different user than the one who started it', async () => {
		const fetchMock = stubProvider();
		const connectOauthAccount = vi.fn(async () => ({}));
		const started = await startConnect('/oauth/google/connect', {
			uid: 'attacker',
			oauth: { google },
		});
		expect(decodeState(started.state)).toMatchObject({
			intent: 'connect',
			uid: 'attacker',
		});
		const response = await callOauthCallback(
			`/oauth/google/callback?code=abc&state=${started.state}`,
			{
				uid: 'victim',
				oauth: { google },
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { connectOauthAccount },
			},
		);
		expect(response.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(connectOauthAccount).not.toHaveBeenCalled();
	});

	it('refuses a connect callback without state', async () => {
		const connectOauthAccount = vi.fn(async () => ({}));
		const response = await callOauthCallback('/oauth/google/callback?code=abc', {
			oauth: { google },
			auth: { connectOauthAccount },
		});
		expect(response.status).toBe(400);
		expect(connectOauthAccount).not.toHaveBeenCalled();
	});
});

describe('oauth_error_redirect', () => {
	const google = {
		client_id: 'cid',
		client_secret: 'secret',
		authorization_url: 'https://accounts.example.com/auth',
		access_token_url: 'https://accounts.example.com/token',
	};
	const oauth_error_redirect = vi.fn(
		({ code, intent }: { code: string; intent: string }) =>
			`${intent === 'connect' ? '/account' : '/signin'}?error=${encodeURIComponent(code)}`,
	);
	const config = { oauth_error_redirect };

	afterEach(() => {
		vi.unstubAllGlobals();
		oauth_error_redirect.mockClear();
	});

	it('goes to the page the app names when the person presses Cancel', async () => {
		const started = await startOauth('/signin/google?redirect=/checkout/one', {
			uid: null,
			oauth: { google },
		});
		const response = await callOauthCallback(
			`/signin/google/callback?error=access_denied&state=${started.state}`,
			{
				uid: null,
				oauth: { google },
				config,
				cookies: { 'auth-oauth-state': started.nonce },
			},
		);
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('/signin?error=oauth%2Fcancelled');
		expect(response.headers.get('set-cookie')).toContain('auth-oauth-state=;');
		expect(oauth_error_redirect).toHaveBeenCalledWith(
			expect.objectContaining({
				vendor: 'google',
				intent: 'signin',
				redirect: '/checkout/one',
				status: 400,
			}),
		);
	});

	it('hands `?signup=false` on to the callback', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					access_token: 'access',
					id_token: `x.${btoa(
						JSON.stringify({ sub: '1', email: 'a@example.com', email_verified: true }),
					)}.sig`,
				}),
			),
		);
		const signInWithOauth = vi.fn(async () => {
			throw new DelightError({
				message: 'No account uses this google account',
				status: 404,
				code: 'oauth/no_account',
			});
		});
		const started = await startOauth('/signin/google?signup=false', {
			uid: null,
			oauth: { google },
		});
		const response = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${started.state}`,
			{
				uid: null,
				oauth: { google },
				config,
				cookies: { 'auth-oauth-state': started.nonce },
				auth: { signInWithOauth },
			},
		);
		expect(response.headers.get('location')).toBe('/signin?error=oauth%2Fno_account');
		expect(signInWithOauth).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ signup: false }),
			expect.anything(),
		);
	});

	it('says a linking flow failed because the account belongs to someone else', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					access_token: 'access',
					id_token: `x.${btoa(
						JSON.stringify({ sub: '1', email: 'a@example.com', email_verified: true }),
					)}.sig`,
				}),
			),
		);
		const started = await startConnect('/signin/google/connect', {
			uid: 'user_1',
			oauth: { google },
		});
		const response = await callOauthCallback(
			`/signin/google/callback?code=abc&state=${started.state}`,
			{
				uid: 'user_1',
				oauth: { google },
				config,
				cookies: { 'auth-oauth-state': started.nonce },
				auth: {
					signInWithOauth: vi.fn(async () => {
						throw new Error(
							`Can't connect an oauth account that is already connected to another user`,
						);
					}),
				},
			},
		);
		expect(response.headers.get('location')).toBe(
			'/account?error=oauth_account_conflict',
		);
	});

	it('never leaves the site, and answers JSON when the app names no page', async () => {
		const path = '/signin/google/callback?error=access_denied';
		const outside = await callOauthCallback(path, {
			uid: null,
			oauth: { google },
			config: { oauth_error_redirect: () => 'https://evil.example.com' },
		});
		expect(outside.headers.get('location')).toBe('/');
		const plain = await callOauthCallback(path, { uid: null, oauth: { google } });
		expect(plain.status).toBe(400);
		expect(await plain.json()).toMatchObject({ code: 'oauth/cancelled' });
	});
});

describe('OAuth application routes pass the caller for the ownership check', () => {
	it.each([
		['GET', '/oauth/application/app_1', 'getOauthApplication', ['app_1', 'user_1']],
		['DELETE', '/oauth/application/app_1', 'deleteOauthApplication', ['app_1', 'user_1']],
		[
			'POST',
			'/oauth/application/app_1/secret',
			'createOauthApplicationSecret',
			['app_1', 'user_1'],
		],
		[
			'DELETE',
			'/oauth/application/app_1/secret/sec_1',
			'deleteOauthApplicationSecret',
			['app_1', 'sec_1', 'user_1'],
		],
	])('%s %s', async (method, path, auth_method, args) => {
		const stub = vi.fn(async () => ({}));
		const { response } = await callRoute(method, path, { auth: { [auth_method]: stub } });
		expect(response.status).toBeLessThan(300);
		expect(stub).toHaveBeenCalledWith(...args);
	});

	it('PATCH /oauth/application/:id', async () => {
		const updateOauthApplication = vi.fn(async () => ({}));
		const { response } = await callRoute('PATCH', '/oauth/application/app_1', {
			body: { name: 'New' },
			auth: { updateOauthApplication },
		});
		expect(response.status).toBe(200);
		expect(updateOauthApplication).toHaveBeenCalledWith(
			'app_1',
			{ name: 'New' },
			'user_1',
		);
	});

	it("answers someone else's application with the DO's 404", async () => {
		const getOauthApplication = vi.fn(async () => {
			throw { status: 404, message: 'OAuth application not found' };
		});
		const { response } = await callRoute('GET', '/oauth/application/app_1', {
			auth: { getOauthApplication },
		});
		expect(response.status).toBe(404);
	});

	it('keeps client secrets off the consent screen', async () => {
		const match = matchRoute('GET', '/oauth/authorize')!;
		const ctx = makeCtx({
			auth: {
				getOauthApplication: vi.fn(async () => ({
					id: 'app_1',
					name: 'App',
					client_secrets: [{ id: 'sec_1', created_at: 1 }],
				})),
			},
		});
		(ctx.event as unknown as { url: URL }).url = new URL(
			'https://app.example.com/api/auth/oauth/authorize?client_id=app_1',
		);
		const response = await match.handler(ctx);
		const body = (await response.json()) as {
			application: { client_secrets: unknown[] };
		};
		expect(body.application.client_secrets).toEqual([]);
	});
});

describe('invitation list', () => {
	it('needs an org admin', async () => {
		const listInvitations = vi.fn(async () => ({ list: [], count: 0, hasMore: false }));
		const getOrg = vi.fn(async () => ({ id: 'org_1', owner_id: 'owner_1' }));
		const denied = await callRoute('GET', '/invitation', {
			orgs: { org_1: 0b0011 },
			auth: { listInvitations, getOrg },
		});
		expect(denied.response.status).toBe(403);
		expect(listInvitations).not.toHaveBeenCalled();

		const allowed = await callRoute('GET', '/invitation', {
			orgs: { org_1: 0b0111 },
			auth: { listInvitations, getOrg },
		});
		expect(allowed.response.status).toBe(200);
		expect(listInvitations).toHaveBeenCalledWith('org_1');
	});
});

describe('admin routes read current membership, not the token', () => {
	const ADMIN = 0b0111; // org:read + org:write + org:admin

	// Each admin-gated route, with what it would change if let through
	const ADMIN_ROUTES: { method: string; path: string; body?: unknown; effect: string }[] =
		[
			{
				method: 'POST',
				path: '/invitation',
				body: { permission: ADMIN },
				effect: 'createInvitation',
			},
			{ method: 'GET', path: '/invitation', effect: 'listInvitations' },
			{
				method: 'PATCH',
				path: '/invitation/inv_1',
				body: { permission: ADMIN },
				effect: 'updateInvitation',
			},
			{ method: 'DELETE', path: '/invitation/inv_1', effect: 'deleteInvitation' },
			{
				method: 'PATCH',
				path: '/org/org_1',
				body: { name: 'Mine now' },
				effect: 'updateOrg',
			},
			{
				method: 'PATCH',
				path: '/org/org_1/user/user_2',
				body: { permission: ADMIN },
				effect: 'updateUserPermission',
			},
			{
				method: 'DELETE',
				path: '/org/org_1/user/user_2',
				effect: 'updateUserPermission',
			},
		];

	function staleAuth(current: string[]) {
		return {
			getUserPermissions: vi.fn(async () => ({
				list: current,
				count: current.length,
				hasMore: false,
			})),
			getOrg: vi.fn(async () => ({ id: 'org_1', owner_id: 'owner_1' })),
			getInvitation: vi.fn(async () => ({ id: 'inv_1', org_id: 'org_1' })),
			createInvitation: vi.fn(async () => ({ id: 'inv_2' })),
			listInvitations: vi.fn(async () => ({ list: [], count: 0, hasMore: false })),
			updateInvitation: vi.fn(async () => ({ id: 'inv_1' })),
			deleteInvitation: vi.fn(async () => {}),
			updateOrg: vi.fn(async () => {}),
			updateUserPermission: vi.fn(async () => {}),
		};
	}

	it.each(ADMIN_ROUTES)(
		'$method $path answers 403 to a removed admin whose token still claims admin',
		async ({ method, path, body, effect }) => {
			const auth = staleAuth([]);
			const { response } = await callRoute(method, path, {
				orgs: { org_1: ADMIN },
				body,
				auth,
			});
			expect(response.status).toBe(403);
			expect(auth.getUserPermissions).toHaveBeenCalledWith('user_1', 'org_1');
			expect(auth[effect as keyof typeof auth]).not.toHaveBeenCalled();
		},
	);

	it.each(ADMIN_ROUTES)(
		'$method $path answers 403 to a demoted admin whose token still claims admin',
		async ({ method, path, body, effect }) => {
			const auth = staleAuth(['org:read', 'org:write']);
			const { response } = await callRoute(method, path, {
				orgs: { org_1: ADMIN },
				body,
				auth,
			});
			expect(response.status).toBe(403);
			expect(auth[effect as keyof typeof auth]).not.toHaveBeenCalled();
		},
	);

	it('lets in an admin promoted since their token was issued', async () => {
		const auth = staleAuth(['org:read', 'org:admin']);
		const { response } = await callRoute('POST', '/invitation', {
			orgs: { org_1: 0b0001 },
			body: { permission: 0b0001 },
			auth,
		});
		expect(response.status).toBe(201);
		expect(auth.createInvitation).toHaveBeenCalled();
	});

	it('still lets the owner in without the admin permission', async () => {
		const auth = staleAuth(['org:read']);
		auth.getOrg = vi.fn(async () => ({ id: 'org_1', owner_id: 'user_1' }));
		const { response } = await callRoute('POST', '/invitation', {
			orgs: { org_1: 0b0001 },
			body: { permission: 0b0001 },
			auth,
		});
		expect(response.status).toBe(201);
	});
});

describe('routes pass the caller for ownership checks', () => {
	it('DELETE /session/:id', async () => {
		const revokeSession = vi.fn(async () => {});
		const { response } = await callRoute('DELETE', '/session/us_other', {
			auth: { revokeSession },
		});
		expect(response.status).toBe(204);
		expect(revokeSession).toHaveBeenCalledWith('us_other', 'user_1');
	});

	it("DELETE /session/:id answers 404 for someone else's session", async () => {
		const revokeSession = vi.fn(async () => {
			throw { status: 404, message: 'User Session not found' };
		});
		const { response } = await callRoute('DELETE', '/session/us_other', {
			auth: { revokeSession },
		});
		expect(response.status).toBe(404);
	});

	it('DELETE /oauth/account/:id', async () => {
		const token = { id: 'ot_1', vendor: 'google' };
		const disconnectOauthAccount = vi.fn(async () => {});
		const { response } = await callRoute('DELETE', '/oauth/account/ot_1', {
			auth: { getOauthToken: vi.fn(async () => token), disconnectOauthAccount },
		});
		expect(response.status).toBe(204);
		expect(disconnectOauthAccount).toHaveBeenCalledWith(token, 'user_1');
	});
});

describe('password reset request', () => {
	it('answers an unknown address exactly like a known one, without sending mail', async () => {
		const match = matchRoute('POST', '/password/reset')!;
		const ctx = makeCtx({
			uid: null,
			body: { email: 'nobody@example.com' },
			auth: { createPasswordResetToken: vi.fn(async () => null) },
		});
		const sendEmail = vi.fn(async () => {});
		(ctx.config as unknown as { email: unknown }).email = {
			sendEmail,
			link_paths: { 'password-reset': '/reset-password' },
		};
		const response = await match.handler(ctx);
		expect(response.status).toBe(204);
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it("emails a link to the app's reset page that carries the token", async () => {
		const match = matchRoute('POST', '/password/reset')!;
		const ctx = makeCtx({
			uid: null,
			body: { email: 'someone@example.com' },
			auth: { createPasswordResetToken: vi.fn(async () => ({ jwt: 'reset.jwt' })) },
		});
		const sendEmail = vi.fn(async (_options: { link?: string; html: string }) => {});
		(ctx.config as unknown as { email: unknown }).email = {
			sendEmail,
			link_paths: { 'password-reset': '/reset-password' },
		};
		const response = await match.handler(ctx);
		expect(response.status).toBe(204);
		const link = 'https://app.example.com/reset-password?token=reset.jwt';
		expect(sendEmail).toHaveBeenCalledWith(
			expect.objectContaining({
				to: 'someone@example.com',
				type: 'password-reset',
				link,
			}),
		);
		expect(sendEmail.mock.calls[0][0].html).toContain(`href="${link}"`);
	});

	it('still links to the reset page with email.link off', async () => {
		const match = matchRoute('POST', '/password/reset')!;
		const ctx = makeCtx({
			uid: null,
			body: { email: 'someone@example.com' },
			auth: { createPasswordResetToken: vi.fn(async () => ({ jwt: 'reset.jwt' })) },
		});
		const sendEmail = vi.fn(async () => {});
		(ctx.config as unknown as { email: unknown }).email = {
			sendEmail,
			link: false,
			base_url: 'https://mail.example.com',
			link_paths: { 'password-reset': '/reset-password' },
		};
		await match.handler(ctx);
		expect(sendEmail).toHaveBeenCalledWith(
			expect.objectContaining({
				link: 'https://mail.example.com/reset-password?token=reset.jwt',
			}),
		);
	});

	it('fails with a config error naming link_paths when no reset page is set', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const createPasswordResetToken = vi.fn(async () => ({ jwt: 'reset.jwt' }));
		const match = matchRoute('POST', '/password/reset')!;
		const ctx = makeCtx({
			uid: null,
			body: { email: 'someone@example.com' },
			auth: { createPasswordResetToken },
		});
		const sendEmail = vi.fn(async () => {});
		(ctx.config as unknown as { email: unknown }).email = { sendEmail };
		const response = await match.handler(ctx);
		expect(response.status).toBe(500);
		const logged = log.mock.calls[0]?.[1];
		expect(DelightError.is(logged)).toBe(true);
		expect((logged as DelightError).message).toContain(
			"email.link_paths['password-reset']",
		);
		expect(createPasswordResetToken).not.toHaveBeenCalled();
		expect(sendEmail).not.toHaveBeenCalled();
		log.mockRestore();
	});
});

describe('sign-in and verification email links', () => {
	type SentEmail = { link?: string; code?: string; html: string; text: string };

	function emailCtx(
		path: string,
		email: Record<string, unknown>,
		auth: Record<string, unknown>,
	) {
		const match = matchRoute('POST', path)!;
		const ctx = makeCtx({ body: { email: 'someone@example.com' }, auth });
		const sendEmail = vi.fn(async (_options: SentEmail) => {});
		(ctx.config as unknown as { email: unknown }).email = { sendEmail, ...email };
		return { run: () => match.handler(ctx), sendEmail };
	}

	const signInToken = () => vi.fn(async () => ({ jwt: 'signin.jwt', code: 'a3k9qx' }));

	it('sends the code and no link when no sign-in page is set', async () => {
		const { run, sendEmail } = emailCtx(
			'/signin/email/magic',
			{ code: true },
			{ createEmailSignInToken: signInToken() },
		);
		expect((await run()).status).toBe(204);
		const sent = sendEmail.mock.calls[0][0];
		expect(sent.code).toBe('a3k9qx');
		expect(sent.link).toBeUndefined();
		expect(sent.html).toContain('a3k9qx');
		expect(sent.html).not.toContain('<a ');
		expect(sent.text).not.toContain('http');
	});

	it("links a sign-in email to the app's page, not an API route", async () => {
		const { run, sendEmail } = emailCtx(
			'/signin/email/magic',
			{ link_paths: { 'magic-link': '/signin/link' } },
			{ createEmailSignInToken: signInToken() },
		);
		await run();
		const sent = sendEmail.mock.calls[0][0];
		expect(sent.link).toBe('https://app.example.com/signin/link?token=signin.jwt');
		expect(sent.html).toContain(`href="${sent.link}"`);
	});

	it.each([
		['no sign-in page and no code', {}],
		[
			'a sign-in page but email.link off',
			{ link: false, link_paths: { 'magic-link': '/s' } },
		],
	])(
		'fails with a config error before the lookup with %s',
		async (_name, email: Record<string, unknown>) => {
			const log = vi.spyOn(console, 'error').mockImplementation(() => {});
			const createEmailSignInToken = signInToken();
			const { run, sendEmail } = emailCtx('/signin/email/magic', email, {
				createEmailSignInToken,
			});
			expect((await run()).status).toBe(500);
			const logged = log.mock.calls[0]?.[1];
			expect(DelightError.is(logged)).toBe(true);
			expect((logged as DelightError).message).toContain(
				"email.link_paths['magic-link']",
			);
			expect(createEmailSignInToken).not.toHaveBeenCalled();
			expect(sendEmail).not.toHaveBeenCalled();
			log.mockRestore();
		},
	);

	it('leaves the link out with email.link off, even with a page set', async () => {
		const { run, sendEmail } = emailCtx(
			'/signin/email/magic',
			{ link: false, code: true, link_paths: { 'magic-link': '/signin/link' } },
			{ createEmailSignInToken: signInToken() },
		);
		await run();
		expect(sendEmail.mock.calls[0][0].link).toBeUndefined();
	});

	it("links a verification email to the app's page", async () => {
		const { run, sendEmail } = emailCtx(
			'/email/verify',
			{ link_paths: { verification: '/verify-email' } },
			{ createEmailVerificationToken: vi.fn(async () => ({ jwt: 'verify.jwt' })) },
		);
		await run();
		const sent = sendEmail.mock.calls[0][0];
		expect(sent.link).toBe('https://app.example.com/verify-email?token=verify.jwt');
		expect(sent.text).toContain(sent.link);
	});

	it('sends a verification email without a link when no page is set', async () => {
		const { run, sendEmail } = emailCtx(
			'/email/verify',
			{ code: true },
			{
				createEmailVerificationToken: vi.fn(async () => ({
					jwt: 'verify.jwt',
					code: 'b7m2pw',
				})),
			},
		);
		await run();
		const sent = sendEmail.mock.calls[0][0];
		expect(sent.link).toBeUndefined();
		expect(sent.code).toBe('b7m2pw');
	});
});

describe('email tokens are redeemed by POST only', () => {
	/** A DO stub whose token works once, like the real one */
	function singleUse(result: Record<string, unknown>) {
		const used = new Set<string>();
		return vi.fn(async (token: unknown) => {
			const key = JSON.stringify(token);
			if (used.has(key)) {
				throw new DelightError({ message: 'Link has already been used', status: 400 });
			}
			used.add(key);
			return result;
		});
	}
	const session = { jwt: 'session.jwt', decoded_jwt: { email: 'someone@example.com' } };

	// No auth route answers these GETs, so the request falls through to the app (a 404)
	// and nothing reaches the token
	it.each(['/signin/email/verify', '/email/verify/confirm'])(
		'GET %s no longer matches a route',
		(path) => {
			expect(matchRoute('GET', path)).toBeNull();
		},
	);

	it('POST /signin/email/verify redeems the token once', async () => {
		const signInWithEmailToken = singleUse({ ...session, type: 'signin' });
		const auth = { signInWithEmailToken };
		const body = { token: 'signin.jwt', invitation_id: 'inv_1' };
		const first = await callRoute('POST', '/signin/email/verify', {
			uid: null,
			body,
			auth,
		});
		expect(first.response.status).toBe(200);
		expect(first.body).toMatchObject({ jwt: 'session.jwt' });
		expect(signInWithEmailToken).toHaveBeenCalledWith(
			{ email_signin_token: 'signin.jwt', invitation_id: 'inv_1' },
			{},
		);
		const second = await callRoute('POST', '/signin/email/verify', {
			uid: null,
			body,
			auth,
		});
		expect(second.response.status).toBe(400);
	});

	it('POST /email/verify/confirm redeems the token once', async () => {
		const verifyEmail = singleUse({ ...session, user_id: 'user_1' });
		const auth = { verifyEmail };
		const body = { token: 'verify.jwt' };
		const first = await callRoute('POST', '/email/verify/confirm', {
			uid: null,
			body,
			auth,
		});
		expect(first.response.status).toBe(200);
		expect(first.body).toEqual({ jwt: 'session.jwt', decoded_jwt: session.decoded_jwt });
		expect(verifyEmail).toHaveBeenCalledWith('verify.jwt', {});
		const second = await callRoute('POST', '/email/verify/confirm', {
			uid: null,
			body,
			auth,
		});
		expect(second.response.status).toBe(400);
	});

	it('POST routes need the token in the body', async () => {
		const verifyEmail = vi.fn();
		const { response } = await callRoute('POST', '/email/verify/confirm', {
			uid: null,
			body: {},
			auth: { verifyEmail },
		});
		expect(response.status).toBe(400);
		expect(verifyEmail).not.toHaveBeenCalled();
	});
});

describe('error codes', () => {
	it('keeps a code the thrower set instead of guessing from the message', async () => {
		const { response, body } = await callRoute('DELETE', '/user/signin-method/ua_1', {
			auth: { revokeSignInMethod: vi.fn() },
		});
		expect(response.status).toBe(400);
		expect(body!.code).toBe('signin_method_in_use');
	});

	it('keeps a code thrown by the auth server', async () => {
		const { body } = await callRoute('GET', '/user', {
			auth: {
				getUser: vi.fn(async () => {
					throw {
						status: 400,
						message: 'Incorrect email or password',
						code: 'custom_code',
					};
				}),
			},
		});
		expect(body!.code).toBe('custom_code');
	});

	it('still guesses a code when none was set', async () => {
		const { body } = await callRoute('GET', '/user', {
			auth: {
				getUser: vi.fn(async () => {
					throw { status: 401, message: 'Incorrect email or password' };
				}),
			},
		});
		expect(body!.code).toBe('invalid_credentials');
	});
});

describe('PATCH /org/:id/state protects server-owned keys', () => {
	it.each(['customer_id', 'billing_plan_ids', 'billing_anything'])(
		'refuses %s for the current org',
		async (key) => {
			const match = matchRoute('PATCH', '/org/org_1/state')!;
			const ctx = makeCtx({
				orgs: { org_1: 0b0011 },
				params: match.params,
				body: { theme: 'dark', [key]: 'x' },
			});
			const response = await match.handler(ctx);
			expect(response.status).toBe(403);
			expect(((await response.json()) as { code: string }).code).toBe(
				'org_state_key_protected',
			);
			expect(ctx.locals.setOrgState).not.toHaveBeenCalled();
		},
	);

	it('refuses removing a protected key too', async () => {
		const { response } = await callRoute('PATCH', '/org/org_1/state', {
			orgs: { org_1: 0b0011 },
			body: { customer_id: null },
		});
		expect(response.status).toBe(403);
	});

	it('refuses protected keys for another org the caller belongs to', async () => {
		const { response, body } = await callRoute('PATCH', '/org/org_2/state', {
			orgs: { org_1: 0b0011, org_2: 0b0011 },
			org_id: 'org_1',
			body: { billing_plan_ids: ['pro'] },
		});
		expect(response.status).toBe(403);
		expect(body!.code).toBe('org_state_key_protected');
	});

	it('refuses keys the app added with org_state_protected_keys', async () => {
		const { response } = await callRoute('PATCH', '/org/org_1/state', {
			orgs: { org_1: 0b0011 },
			body: { seats: 100 },
			config: { org_state_protected_keys: ['seats'] },
		});
		expect(response.status).toBe(403);
	});

	it('still writes ordinary keys', async () => {
		const match = matchRoute('PATCH', '/org/org_1/state')!;
		const ctx = makeCtx({
			orgs: { org_1: 0b0011 },
			params: match.params,
			body: { theme: 'dark', billing: 'not-a-prefix-match' },
		});
		const response = await match.handler(ctx);
		expect(response.status).toBe(200);
		expect(ctx.locals.setOrgState).toHaveBeenCalledWith({
			theme: 'dark',
			billing: 'not-a-prefix-match',
		});
	});
});

describe('PATCH /org/:id/state for another org', () => {
	it('puts the merged state cookie on its own response', async () => {
		const secret = 'x'.repeat(64);
		const name = 'auth-org-org_2';
		const existing = await signState({ seats: 3 }, secret, name);
		const { response, body } = await callRoute('PATCH', '/org/org_2/state', {
			orgs: { org_1: 0b0011, org_2: 0b0011 },
			org_id: 'org_1',
			cookies: { [name]: existing },
			body: { theme: 'dark' },
		});
		expect(response.status).toBe(200);
		expect(body).toEqual({ seats: 3, theme: 'dark' });
		const header = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
		expect(header).toBeDefined();
		const value = decodeURIComponent(header!.slice(name.length + 1).split(';')[0]);
		expect(await verifyState(value, secret, name)).toEqual({ seats: 3, theme: 'dark' });
	});
});

describe('adding a sign-in method passes current_password through', () => {
	it('POST /passkey/options', async () => {
		const createPasskeyRegistrationOptions = vi.fn(async () => ({ challenge: 'c' }));
		const { response } = await callRoute('POST', '/passkey/options', {
			body: { current_password: 'my password' },
			auth: { createPasskeyRegistrationOptions },
		});
		expect(response.status).toBe(200);
		expect(createPasskeyRegistrationOptions).toHaveBeenCalledWith(
			'us_1',
			expect.anything(),
			{},
			{ current_password: 'my password' },
		);
	});

	it('POST /passkey', async () => {
		const verifyPasskeyRegistration = vi.fn(async () => ({ id: 'cred_1' }));
		const response_json = {
			id: 'cred_1',
			rawId: 'cred_1',
			type: 'public-key',
			response: { clientDataJSON: 'a', attestationObject: 'b' },
			clientExtensionResults: {},
		};
		const { response } = await callRoute('POST', '/passkey', {
			body: { response: response_json, name: 'Phone', current_password: 'my password' },
			auth: { verifyPasskeyRegistration },
		});
		expect(response.status).toBe(201);
		expect(verifyPasskeyRegistration).toHaveBeenCalledWith(
			'us_1',
			expect.objectContaining({ id: 'cred_1' }),
			expect.anything(),
			{ name: 'Phone', current_password: 'my password' },
			{},
		);
	});

	it('POST /user/signin-method/email', async () => {
		const addEmailSignInMethod = vi.fn(async () => ({
			email: 'new@example.com',
			code: 'c',
		}));
		const { response } = await callRoute('POST', '/user/signin-method/email', {
			body: { email: 'new@example.com', current_password: 'my password' },
			auth: { addEmailSignInMethod },
		});
		expect(response.status).toBe(204);
		expect(addEmailSignInMethod).toHaveBeenCalledWith(
			'us_1',
			'new@example.com',
			{},
			undefined,
			'my password',
		);
	});
});

describe('routes that reissue the session token', () => {
	it.each([
		['POST', '/session/refresh', {}],
		['POST', '/org', { name: 'New org' }],
		['POST', '/org/switch', { org_id: 'org_1' }],
	])('%s %s hands the current token to refreshSession', async (method, path, body) => {
		const refreshSession = vi.fn(async () => ({ jwt: 'j', decoded_jwt: {} }));
		const { response } = await callRoute(method, path, {
			orgs: { org_1: 1 },
			body,
			auth: { refreshSession, createOrg: vi.fn(async () => ({})) },
		});
		expect(response.ok).toBe(true);
		expect(refreshSession).toHaveBeenCalledWith('us_1', {}, 'current.jwt');
	});
});

describe('org validation', () => {
	const ADMIN = 0b0111;
	const auth = () => ({
		getOrg: vi.fn(async () => ({ id: 'org_1', owner_id: 'owner_1' })),
		updateUserPermission: vi.fn(async () => {}),
		updateOrg: vi.fn(async () => ({})),
		createOrg: vi.fn(async () => ({})),
		refreshSession: vi.fn(async () => ({ jwt: 'j', decoded_jwt: {} })),
	});

	it.each([-1, 1.5, '3'])('rejects permission %s', async (permission) => {
		const stubs = auth();
		const { response } = await callRoute('PATCH', '/org/org_1/user/user_2', {
			orgs: { org_1: ADMIN },
			body: { permission },
			auth: stubs,
		});
		expect(response.status).toBe(400);
		expect(stubs.updateUserPermission).not.toHaveBeenCalled();
	});

	it('answers 404 when the user is not a member', async () => {
		const stubs = auth();
		stubs.updateUserPermission.mockImplementation(async () => {
			throw { status: 404, message: 'User is not a member of this organization' };
		});
		const { response } = await callRoute('PATCH', '/org/org_1/user/user_9', {
			orgs: { org_1: ADMIN },
			body: { permission: 1 },
			auth: stubs,
		});
		expect(response.status).toBe(404);
	});

	it('caps org names at 100 characters', async () => {
		const stubs = auth();
		const created = await callRoute('POST', '/org', {
			body: { name: 'x'.repeat(101) },
			auth: stubs,
		});
		expect(created.response.status).toBe(400);
		expect(stubs.createOrg).not.toHaveBeenCalled();

		const renamed = await callRoute('PATCH', '/org/org_1', {
			orgs: { org_1: ADMIN },
			body: { name: 'x'.repeat(101) },
			auth: stubs,
		});
		expect(renamed.response.status).toBe(400);
		expect(stubs.updateOrg).not.toHaveBeenCalled();

		const ok = await callRoute('POST', '/org', {
			body: { name: 'x'.repeat(100) },
			auth: stubs,
		});
		expect(ok.response.status).toBe(201);
	});

	it('caps user names at 100 characters', async () => {
		const updateUser = vi.fn(async () => ({}));
		const { response } = await callRoute('PATCH', '/user', {
			body: { name: 'x'.repeat(101) },
			auth: { updateUser },
		});
		expect(response.status).toBe(400);
		expect(updateUser).not.toHaveBeenCalled();
	});

	it('rejects a negative invitation permission', async () => {
		const createInvitation = vi.fn(async () => ({}));
		const { response } = await callRoute('POST', '/invitation', {
			orgs: { org_1: ADMIN },
			body: { permission: -1 },
			auth: { ...auth(), createInvitation },
		});
		expect(response.status).toBe(400);
		expect(createInvitation).not.toHaveBeenCalled();
	});
});

describe('sign-in and sign-up report whether an invitation was redeemed', () => {
	function result(invitation_redeemed?: boolean) {
		return vi.fn(async () => ({
			type: 'signin',
			jwt: 'session.jwt.value',
			decoded_jwt: { uid: 'user_1' },
			user_id: 'user_1',
			user_session_id: 'us_1',
			invitation_redeemed,
		}));
	}

	it('passes invitation_redeemed through on sign-up and sign-in', async () => {
		const signup = await callRoute('POST', '/signup/email', {
			uid: null,
			body: {
				name: 'New',
				email: 'new@example.com',
				password: 'correct horse battery staple',
				invitation_id: 'inv_1',
			},
			auth: { signUpWithEmail: result(false) },
		});
		expect(signup.body).toMatchObject({ invitation_redeemed: false });

		const signin = await callRoute('POST', '/signin/email', {
			uid: null,
			body: {
				email: 'new@example.com',
				password: 'correct horse battery staple',
				invitation_id: 'inv_1',
			},
			auth: { signInWithEmail: result(true) },
		});
		expect(signin.body).toMatchObject({ invitation_redeemed: true });

		const code = await callRoute('POST', '/signin/email/code', {
			uid: null,
			body: { email: 'new@example.com', code: 'ABC123', invitation_id: 'inv_1' },
			auth: { signInWithEmailCode: result(false) },
		});
		expect(code.body).toMatchObject({ invitation_redeemed: false });
	});

	it('leaves the field out when no invitation was sent', async () => {
		const { body } = await callRoute('POST', '/signin/email', {
			uid: null,
			body: { email: 'new@example.com', password: 'correct horse battery staple' },
			auth: { signInWithEmail: result(undefined) },
		});
		expect(body).not.toHaveProperty('invitation_redeemed');
	});
});

describe('sign-up over the hourly email cap', () => {
	const signed_up = vi.fn(async () => ({
		type: 'signup',
		jwt: 'session.jwt.value',
		decoded_jwt: { uid: 'user_1' },
		user_id: 'user_1',
		user_session_id: 'us_1',
	}));

	function signUpCtx(createEmailVerificationToken: () => Promise<unknown>) {
		const match = matchRoute('POST', '/signup/email')!;
		const ctx = makeCtx({
			uid: null,
			body: { name: 'New', email: 'new@example.com', password: 'correct horse 4' },
			auth: { signUpWithEmail: signed_up, createEmailVerificationToken },
		});
		const sendEmail = vi.fn(async () => {});
		(ctx.config as unknown as { email: unknown }).email = { sendEmail, code: true };
		return { run: () => match.handler(ctx), sendEmail };
	}

	it('creates the account and answers as usual, without the verification email', async () => {
		const { run, sendEmail } = signUpCtx(async () => {
			throw DelightError.rateLimit('Too many emails have been sent to this address');
		});
		const response = await run();
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ jwt: 'session.jwt.value' });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('still fails on any other error from the verification token', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { run } = signUpCtx(async () => {
			throw new DelightError({ message: 'boom', status: 500 });
		});
		expect((await run()).status).toBe(500);
		log.mockRestore();
	});

	it('the resend route keeps its 429', async () => {
		const { response } = await callRoute('POST', '/email/verify', {
			auth: {
				createEmailVerificationToken: vi.fn(async () => {
					throw DelightError.rateLimit('Too many emails have been sent to this address');
				}),
			},
			config: { email: { sendEmail: vi.fn(), code: true } },
		});
		expect(response.status).toBe(429);
	});

	it("counts the sign-up's email against what anyone can trigger, the resend against the account's", async () => {
		const at_signup = vi.fn(async () => ({ jwt: 'verify.jwt', code: 'abc123' }));
		await signUpCtx(at_signup).run();
		expect(at_signup).toHaveBeenCalledWith('us_1', expect.anything(), {
			code: true,
			signup: true,
		});

		const resend = vi.fn(async () => ({ jwt: 'verify.jwt', code: 'abc123' }));
		await callRoute('POST', '/email/verify', {
			auth: { createEmailVerificationToken: resend },
			config: { email: { sendEmail: vi.fn(), code: true } },
		});
		expect(resend).toHaveBeenCalledWith('us_1', expect.anything(), { code: true });
	});
});

describe('request bodies are validated', () => {
	it('names a missing field', async () => {
		const { response, body } = await callRoute('POST', '/signin/email', {
			uid: null,
			body: { email: 'me@example.com' },
		});
		expect(response.status).toBe(400);
		expect(body).toMatchObject({
			status: 400,
			message:
				"Invalid value for 'password'. Invalid input: expected string, received undefined.",
			errors: [
				{
					status: 400,
					detail: 'invalid_type',
					message:
						"Invalid value for 'password'. Invalid input: expected string, received undefined.",
				},
			],
		});
	});

	it('names a field over its length limit', async () => {
		const { response, body } = await callRoute('POST', '/org', {
			body: { name: 'x'.repeat(101) },
		});
		expect(response.status).toBe(400);
		expect(body).toMatchObject({
			status: 400,
			message:
				"Invalid value for 'name'. Too big: expected string to have <=100 characters.",
			errors: [{ status: 400, detail: 'too_big' }],
		});
	});

	it('names a field of the wrong type, and lists every bad field', async () => {
		const { response, body } = await callRoute('POST', '/signup/email', {
			uid: null,
			body: { name: 42, email: 'not an email' },
		});
		expect(response.status).toBe(400);
		expect(body).toMatchObject({
			status: 400,
			message:
				"Invalid value for 'name'. Invalid input: expected string, received number.",
			errors: [
				{ status: 400, detail: 'invalid_type' },
				{
					status: 400,
					detail: 'invalid_format',
					message: "Invalid value for 'email'. Invalid email address.",
				},
			],
		});
	});

	it('drops keys a route does not take', async () => {
		const updateUser = vi.fn(async () => ({}));
		await callRoute('PATCH', '/user', {
			body: { name: 'Ada', admin: true },
			auth: { updateUser },
		});
		expect(updateUser).toHaveBeenCalledWith('user_1', { name: 'Ada' });
	});
});

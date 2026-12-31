// @vitest-environment node
/**
 * `AuthDatabaseServer` over real SQLite (`node:sqlite`, behind a small
 * `DurableObjectState` façade), so the security rules that live in the Durable
 * Object are exercised against the same queries a deployed DO runs.
 *
 * Argon2 is swapped for a fast fake (its wasm modules only load in workerd), and
 * `fetch` is stubbed so the breached-password check never leaves the process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers';

vi.mock('cloudflare:workers', () => {
	class DurableObject {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	}
	return { DurableObject };
});
vi.mock('argon2-wasm-edge/wasm/argon2.wasm', () => ({ default: {} }));
vi.mock('argon2-wasm-edge/wasm/blake2b.wasm', () => ({ default: {} }));
vi.mock('argon2-wasm-edge', () => ({
	setWASMModules: () => {},
	argon2id: async ({ password, salt }: { password: string; salt: Uint8Array }) =>
		`fake$${Array.from(salt, (b) => b.toString(16).padStart(2, '0')).join('')}$${password}`,
	argon2Verify: async ({ hash, password }: { hash: string; password: string }) =>
		hash.slice(hash.indexOf('$', 5) + 1) === password,
}));

const { AuthDatabaseServer } = await import('./auth.db.server.js');

const SECRET = 'ab'.repeat(32);
const PERMISSIONS = ['org:read', 'org:write', 'org:admin'] as const;
const READ = 0b001;
const ADMIN = 0b100;

interface Cursor {
	toArray(): Record<string, unknown>[];
	one(): Record<string, unknown>;
	next(): { done: boolean; value: Record<string, unknown> | undefined };
	[Symbol.iterator](): Iterator<Record<string, unknown>>;
}

function cursor(rows: Record<string, unknown>[]): Cursor {
	let index = 0;
	return {
		toArray: () => rows,
		one: () => {
			if (rows.length !== 1) throw new Error(`Expected one row, got ${rows.length}`);
			return rows[0];
		},
		next: () =>
			index < rows.length
				? { done: false, value: rows[index++] }
				: { done: true, value: undefined },
		[Symbol.iterator]: function* () {
			for (; index < rows.length; index++) yield rows[index];
		},
	};
}

/** A `DurableObjectState` with just what `AuthDatabaseServer` touches, over node:sqlite */
function createState() {
	const db = new DatabaseSync(':memory:');
	let depth = 0;
	const ctx = {
		id: { toString: () => 'auth-test' },
		storage: {
			sql: {
				exec(query: string, ...bindings: unknown[]) {
					const statements = query.split(';').filter((part) => part.trim());
					if (bindings.length === 0 && statements.length > 1) {
						db.exec(query);
						return cursor([]);
					}
					const rows = db.prepare(query).all(...(bindings as never[])) as Record<
						string,
						unknown
					>[];
					return cursor(rows.map((row) => ({ ...row })));
				},
			},
			transactionSync<T>(callback: () => T): T {
				const name = `sp_${depth++}`;
				db.exec(`SAVEPOINT ${name};`);
				try {
					const result = callback();
					db.exec(`RELEASE ${name};`);
					return result;
				} catch (error) {
					db.exec(`ROLLBACK TO ${name};`);
					db.exec(`RELEASE ${name};`);
					throw error;
				} finally {
					depth--;
				}
			},
		},
	};
	return { db, ctx };
}

type Server = InstanceType<typeof AuthDatabaseServer>;

function createServer(env: Record<string, unknown> = {}, state = createState()) {
	const server = new AuthDatabaseServer(state.ctx as never, env as never, {
		secret: SECRET,
		issuer: 'test',
		permissions: PERMISSIONS,
		oauth_scopes: ['profile'],
		orgAdminPermission: 'org:admin',
	});
	return { server, db: state.db, state };
}

let ip_counter = 0;
/** Request meta from a fresh address, so per-address rate limits never get in the way */
function meta() {
	ip_counter++;
	return { ip_address: `198.51.${Math.floor(ip_counter / 250)}.${ip_counter % 250}` };
}

const PASSWORD = 'correct horse battery staple';

let server: Server;
let db: DatabaseSync;

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	// The breached-password lookup answers "unavailable", which the check treats as a pass
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('', { status: 503 })),
	);
	({ server, db } = createServer());
});
afterEach(() => {
	db.close();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function signUp(email: string, password: string | undefined = PASSWORD) {
	return server.signUpWithEmail({ name: email.split('@')[0], email, password }, meta());
}

async function signInWithCode(email: string, invitation_id?: string) {
	const pending = await server.createEmailSignInToken(email, meta(), { code: true });
	if (!pending?.code) throw new Error(`No email sign-in for ${email}`);
	return server.signInWithEmailCode({ email, code: pending.code, invitation_id }, meta());
}

function createOrg(owner_id: string, id = 'org_1') {
	server.createOrg({
		id,
		name: 'Org',
		owner_id,
		db_id: '',
		plan: 0,
		json: '{}',
	} as Parameters<Server['createOrg']>[0]);
	return id;
}

function invite(
	org_id: string,
	inviter_id: string,
	options: {
		email?: string;
		permission?: number;
		max_redemptions?: number;
		expires_at?: number;
	} = {},
) {
	return server.createInvitation({
		org_id,
		user_id: inviter_id,
		email: options.email,
		permission: options.permission ?? READ,
		max_redemptions: options.max_redemptions ?? -1,
		expires_at: options.expires_at ?? 0,
	}).id;
}

function membership(user_id: string, org_id: string) {
	return db
		.prepare('SELECT permission FROM org_user WHERE user_id = ? AND org_id = ?')
		.all(user_id, org_id)
		.map((row) => (row as { permission: number }).permission);
}

function redemptions(invitation_id: string) {
	return db
		.prepare('SELECT invitee_id, email FROM org_invitation_log WHERE invitation_id = ?')
		.all(invitation_id) as { invitee_id: string; email: string }[];
}

function sessions(user_id: string) {
	return db
		.prepare('SELECT id, type, user_auth_id FROM user_session WHERE user_id = ?')
		.all(user_id) as { id: string; type: string; user_auth_id: string }[];
}

async function passwordWorks(email: string, password: string) {
	try {
		await server.signInWithEmail({ email, password }, meta());
		return true;
	} catch {
		return false;
	}
}

describe('OAuth applications answer 404 to anyone but their admins', () => {
	it('gates get, update, delete and both secret routes', async () => {
		const owner = await signUp('owner@example.com');
		const other = await signUp('other@example.com');
		const app = server.createOauthApplication({ name: 'App', user_id: owner.user_id });
		const notFound = expect.objectContaining({ status: 404 });

		expect(() => server.getOauthApplication(app.id, other.user_id)).toThrow(notFound);
		expect(() =>
			server.updateOauthApplication(app.id, { name: 'Stolen' }, other.user_id),
		).toThrow(notFound);
		await expect(
			server.createOauthApplicationSecret(app.id, other.user_id),
		).rejects.toThrow(notFound);
		const secret = await server.createOauthApplicationSecret(app.id, owner.user_id);
		expect(() =>
			server.deleteOauthApplicationSecret(app.id, secret.id, other.user_id),
		).toThrow(notFound);
		expect(() => server.deleteOauthApplication(app.id, other.user_id)).toThrow(notFound);
		// An id that doesn't exist answers the same
		expect(() => server.getOauthApplication('nope', other.user_id)).toThrow(notFound);

		expect(server.getOauthApplication(app.id, owner.user_id).client_secrets).toHaveLength(
			1,
		);
		expect(
			server.updateOauthApplication(app.id, { name: 'Renamed' }, owner.user_id).name,
		).toBe('Renamed');
		server.deleteOauthApplicationSecret(app.id, secret.id, owner.user_id);
		server.deleteOauthApplication(app.id, owner.user_id);
		expect(() => server.getOauthApplication(app.id)).toThrow(notFound);
	});
});

describe("an OAuth application's authorization", () => {
	const REDIRECT = 'https://app.example.com/callback';

	it("gets the member's current permission, and refuses someone no longer a member", async () => {
		const owner = await signUp('owner@example.com');
		const member = await signUp('member@example.com');
		const org_id = createOrg(owner.user_id);
		server.addOrgUser(org_id, member.user_id, ADMIN | READ);
		const app = server.createOauthApplication({
			name: 'App',
			user_id: member.user_id,
			redirect_urls: [REDIRECT],
		});
		const authorize = () =>
			server.createOauthApplicationAuthorizationCode(app.id, {
				user_id: member.user_id,
				org_id,
				redirect_uri: REDIRECT,
			});
		expect(authorize().permission).toBe(ADMIN | READ);

		// Demoted: the code carries the new permission, whatever the session token still says
		server.updateUserPermission(member.user_id, org_id, READ);
		expect(authorize().permission).toBe(READ);

		server.updateUserPermission(member.user_id, org_id, 0);
		expect(() => authorize()).toThrow(expect.objectContaining({ status: 403 }));
	});
});

describe('invitations on sign-in and sign-up', () => {
	let owner_id: string;
	let org_id: string;
	beforeEach(async () => {
		owner_id = (await signUp('owner@example.com')).user_id;
		org_id = createOrg(owner_id);
	});

	it('joins through a valid link invitation on sign-up, with the org in the token', async () => {
		const invitation_id = invite(org_id, owner_id, { permission: READ });
		const result = await server.signUpWithEmail(
			{ name: 'New', email: 'new@example.com', password: PASSWORD, invitation_id },
			meta(),
		);
		expect(membership(result.user_id, org_id)).toEqual([READ]);
		expect(result.decoded_jwt.org[org_id]?.p).toBe(READ);
		expect(result.invitation_redeemed).toBe(true);
		expect(redemptions(invitation_id)).toEqual([
			{ invitee_id: result.user_id, email: 'new@example.com' },
		]);
	});

	it('signs in but skips an expired invitation', async () => {
		const { user_id } = await signUp('member@example.com');
		const invitation_id = invite(org_id, owner_id, { expires_at: Date.now() - 1000 });
		const result = await server.signInWithEmail(
			{ email: 'member@example.com', password: PASSWORD, invitation_id },
			meta(),
		);
		expect(result.jwt).toBeTruthy();
		expect(result.invitation_redeemed).toBe(false);
		expect(membership(user_id, org_id)).toEqual([]);
		expect(redemptions(invitation_id)).toEqual([]);
	});

	it('signs in but skips an invitation that does not exist', async () => {
		await signUp('member@example.com');
		const result = await server.signInWithEmail(
			{ email: 'member@example.com', password: PASSWORD, invitation_id: 'missing' },
			meta(),
		);
		expect(result.jwt).toBeTruthy();
	});

	it('stops at max_redemptions', async () => {
		const invitation_id = invite(org_id, owner_id, { max_redemptions: 1 });
		const first = await server.signUpWithEmail(
			{ name: 'A', email: 'a@example.com', password: PASSWORD, invitation_id },
			meta(),
		);
		const second = await server.signUpWithEmail(
			{ name: 'B', email: 'b@example.com', password: PASSWORD, invitation_id },
			meta(),
		);
		expect(membership(first.user_id, org_id)).toEqual([READ]);
		expect(membership(second.user_id, org_id)).toEqual([]);
		expect(second.jwt).toBeTruthy();
	});

	it('only honours an email-bound invitation once that address is proven', async () => {
		const { user_id } = await signUp('invited@example.com');
		const invitation_id = invite(org_id, owner_id, { email: 'invited@example.com' });

		// A password proves nothing about the address, and it isn't verified yet
		const skipped = await server.signInWithEmail(
			{ email: 'invited@example.com', password: PASSWORD, invitation_id },
			meta(),
		);
		expect(skipped.invitation_redeemed).toBe(false);
		expect(membership(user_id, org_id)).toEqual([]);

		// Redeeming an emailed code proves it
		const result = await signInWithCode('invited@example.com', invitation_id);
		expect(result.invitation_redeemed).toBe(true);
		expect(membership(user_id, org_id)).toEqual([READ]);
		expect(result.decoded_jwt.org[org_id]?.p).toBe(READ);
		expect(redemptions(invitation_id)).toEqual([
			{ invitee_id: user_id, email: 'invited@example.com' },
		]);
	});

	it("won't let a sign-up for someone else's address claim their invitation", async () => {
		const invitation_id = invite(org_id, owner_id, { email: 'invited@example.com' });
		const result = await server.signUpWithEmail(
			{
				name: 'Squatter',
				email: 'invited@example.com',
				password: PASSWORD,
				invitation_id,
			},
			meta(),
		);
		expect(membership(result.user_id, org_id)).toEqual([]);
		expect(result.invitation_redeemed).toBe(false);
		expect(redemptions(invitation_id)).toEqual([]);
		// Without an invitation_id the field is left out
		expect((await signUp('plain@example.com')).invitation_redeemed).toBeUndefined();
	});

	it('leaves an existing member alone: no redemption used, no permission lowered', async () => {
		const { user_id } = await signUp('admin@example.com');
		await signInWithCode('admin@example.com');
		db.prepare(
			'INSERT INTO org_user (org_id, user_id, permission, created_at, updated_at) VALUES (?, ?, ?, 0, 0)',
		).run(org_id, user_id, ADMIN);
		const invitation_id = invite(org_id, owner_id, {
			permission: READ,
			max_redemptions: 1,
		});
		await signInWithCode('admin@example.com', invitation_id);
		expect(membership(user_id, org_id)).toEqual([ADMIN]);
		expect(redemptions(invitation_id)).toEqual([]);
	});

	it('acceptInvitation only matches verified addresses', async () => {
		const { user_id } = await signUp('invited@example.com');
		const invitation_id = invite(org_id, owner_id, { email: 'invited@example.com' });
		expect(() => server.acceptInvitation(invitation_id, user_id)).toThrow(
			expect.objectContaining({ status: 400 }),
		);
		expect(membership(user_id, org_id)).toEqual([]);

		await signInWithCode('invited@example.com');
		server.acceptInvitation(invitation_id, user_id);
		expect(membership(user_id, org_id)).toEqual([READ]);
		expect(redemptions(invitation_id)).toHaveLength(1);
		expect(() => server.acceptInvitation(invitation_id, user_id)).toThrow(
			/already belongs/,
		);
	});
});

describe('sign-up is all or nothing', () => {
	it('leaves no account behind when the session cannot be created', async () => {
		const owner = await signUp('owner@example.com');
		const org_id = createOrg(owner.user_id);
		const invitation_id = invite(org_id, owner.user_id);
		vi.spyOn(server, 'createSessionToken').mockRejectedValueOnce(
			new Error('signing failed'),
		);

		await expect(
			server.signUpWithEmail(
				{ name: 'New', email: 'new@example.com', password: PASSWORD, invitation_id },
				meta(),
			),
		).rejects.toThrow('signing failed');

		const count = (query: string, ...values: string[]) =>
			(db.prepare(query).get(...values) as { n: number }).n;
		expect(
			count("SELECT COUNT(*) AS n FROM user_auth WHERE email = 'new@example.com'"),
		).toBe(0);
		expect(count("SELECT COUNT(*) AS n FROM user WHERE name = 'New'")).toBe(0);
		expect(
			count('SELECT COUNT(*) AS n FROM org_user WHERE user_id != ?', owner.user_id),
		).toBe(0);
		expect(redemptions(invitation_id)).toEqual([]);

		// The address is free again
		const retry = await server.signUpWithEmail(
			{ name: 'New', email: 'new@example.com', password: PASSWORD, invitation_id },
			meta(),
		);
		expect(membership(retry.user_id, org_id)).toEqual([READ]);
	});
});

describe('the first proof of an address wipes what was set up before it', () => {
	/** An unconfirmed passkey sign-in method, as one registered before verification would be */
	function addUnprovenPasskey(user_id: string, email: string) {
		db.prepare(
			'INSERT INTO user_auth (id, user_id, email, created_at, updated_at) VALUES (?, ?, ?, 0, 0)',
		).run('ua_passkey', user_id, email);
		db.prepare(
			'INSERT INTO user_passkey (id, user_id, user_auth_id, public_key, counter, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0)',
		).run('cred_attacker', user_id, 'ua_passkey', 'pk');
	}
	function passkeys(user_id: string) {
		return db.prepare('SELECT id FROM user_passkey WHERE user_id = ?').all(user_id);
	}

	it("signing in by email code drops a squatter's password, passkey and sessions", async () => {
		const squatter = await signUp('victim@example.com', 'squatters password 1');
		addUnprovenPasskey(squatter.user_id, 'victim@example.com');

		const owner = await signInWithCode('victim@example.com');
		expect(owner.user_id).toBe(squatter.user_id);
		expect(await passwordWorks('victim@example.com', 'squatters password 1')).toBe(false);
		expect(passkeys(squatter.user_id)).toEqual([]);
		expect(sessions(squatter.user_id).map((s) => s.id)).toEqual([owner.user_session_id]);
		await expect(
			server.refreshSession(squatter.user_session_id, meta(), squatter.jwt),
		).rejects.toThrow(expect.objectContaining({ status: 404 }));
	});

	it("a password reset drops a squatter's password, passkey and sessions", async () => {
		const squatter = await signUp('victim@example.com', 'squatters password 1');
		addUnprovenPasskey(squatter.user_id, 'victim@example.com');

		const reset = await server.createPasswordResetToken('victim@example.com', meta());
		const owner = await server.resetPassword(reset!.jwt, 'owners new password 2', meta());
		expect(await passwordWorks('victim@example.com', 'squatters password 1')).toBe(false);
		expect(await passwordWorks('victim@example.com', 'owners new password 2')).toBe(true);
		expect(passkeys(squatter.user_id)).toEqual([]);
		expect(
			sessions(squatter.user_id).some((s) => s.id === squatter.user_session_id),
		).toBe(false);
		expect(owner.user_id).toBe(squatter.user_id);
	});

	it('leaves an account that was already proven alone', async () => {
		const { user_id } = await signUp('me@example.com');
		await signInWithCode('me@example.com');
		const reset = await server.createPasswordResetToken('me@example.com', meta());
		await server.resetPassword(reset!.jwt, 'my chosen password 3', meta());
		const other_device = await server.signInWithEmail(
			{ email: 'me@example.com', password: 'my chosen password 3' },
			meta(),
		);
		await signInWithCode('me@example.com');
		expect(await passwordWorks('me@example.com', 'my chosen password 3')).toBe(true);
		expect(sessions(user_id).some((s) => s.id === other_device.user_session_id)).toBe(
			true,
		);
	});
});

describe('sessions', () => {
	/** A signed-in session from another sign-in method of the same user */
	function addOtherMethodSession(user_id: string) {
		db.prepare(
			"INSERT INTO user_auth (id, user_id, email, verified_at, created_at, updated_at) VALUES ('ua_other', ?, 'second@example.com', 1, 0, 0)",
		).run(user_id);
		db.prepare(
			"INSERT INTO user_session (id, type, user_id, user_auth_id, jwt, expires_at, created_at, updated_at) VALUES ('us_other_method', 'auth', ?, 'ua_other', '', 0, 0, 0)",
		).run(user_id);
	}

	it('refreshes only sign-in sessions', async () => {
		const { user_session_id, jwt } = await signUp('me@example.com');
		const pending = await server.createEmailSignInToken('me@example.com', meta());
		await expect(
			server.refreshSession(pending!.user_session_id, meta(), pending!.jwt),
		).rejects.toThrow(expect.objectContaining({ status: 404 }));
		const reset = await server.createPasswordResetToken('me@example.com', meta());
		await expect(
			server.refreshSession(reset!.user_session_id, meta(), reset!.jwt),
		).rejects.toThrow(expect.objectContaining({ status: 404 }));
		expect((await server.refreshSession(user_session_id, meta(), jwt)).jwt).toBeTruthy();
	});

	describe('refresh rotates the token', () => {
		const revoked = expect.objectContaining({
			status: 404,
			message: `Can't refresh a revoked session`,
		});

		/** Tokens are issued per second, so step past it to get a distinct one */
		function nextSecond() {
			vi.setSystemTime(Date.now() + 1000);
		}
		beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
		afterEach(() => vi.useRealTimers());

		it('rotates the current token, and the new one rotates again', async () => {
			const { user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const second = await server.refreshSession(user_session_id, meta(), first);
			expect(second.jwt).not.toBe(first);
			nextSecond();
			const third = await server.refreshSession(user_session_id, meta(), second.jwt);
			expect(third.jwt).not.toBe(second.jwt);
			expect(third.decoded_jwt.jti).toBe(user_session_id);
		});

		it('gives the previous token the current one within 60 seconds, without rotating', async () => {
			const { user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const second = await server.refreshSession(user_session_id, meta(), first);
			vi.setSystemTime(Date.now() + 59 * 1000);
			const again = await server.refreshSession(user_session_id, meta(), first);
			expect(again.jwt).toBe(second.jwt);
			expect(again.decoded_jwt).toEqual(second.decoded_jwt);
			// Still the same current token: it rotates normally
			nextSecond();
			const third = await server.refreshSession(user_session_id, meta(), second.jwt);
			expect(third.jwt).not.toBe(second.jwt);
		});

		it('ends the session when the previous token comes back after 60 seconds', async () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { user_id, user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const second = await server.refreshSession(user_session_id, meta(), first);
			vi.setSystemTime(Date.now() + 61 * 1000);
			await expect(server.refreshSession(user_session_id, meta(), first)).rejects.toThrow(
				revoked,
			);
			expect(sessions(user_id)).toEqual([]);
			// The owner's current token is gone with it
			await expect(
				server.refreshSession(user_session_id, meta(), second.jwt),
			).rejects.toThrow(revoked);
			expect(warn).toHaveBeenCalledOnce();
			expect(String(warn.mock.calls[0][0])).toContain(user_session_id);
			expect(String(warn.mock.calls[0][0])).not.toContain(first);
		});

		it('a password change rotates the same way: the replaced token gets the new one', async () => {
			const { user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const changed = await server.updateSignInMethodPassword(
				user_session_id,
				'a brand new password 4',
				{ current_password: PASSWORD },
			);
			expect(changed.jwt).not.toBe(first);
			// A request already in flight with the old token refreshes to the new one
			vi.setSystemTime(Date.now() + 59 * 1000);
			const again = await server.refreshSession(user_session_id, meta(), first);
			expect(again.jwt).toBe(changed.jwt);
			nextSecond();
			const next = await server.refreshSession(user_session_id, meta(), changed.jwt);
			expect(next.jwt).not.toBe(changed.jwt);
		});

		/** The session row's replaced-token list, as stored */
		function replacedHashes(user_session_id: string) {
			const row = db
				.prepare('SELECT previous_jwt_hashes, rotated_at FROM user_session WHERE id = ?')
				.get(user_session_id) as { previous_jwt_hashes: string | null };
			return JSON.parse(row.previous_jwt_hashes ?? '[]') as {
				hash: string;
				at: number;
			}[];
		}

		async function sha256(text: string) {
			const digest = await crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(text),
			);
			return Array.from(new Uint8Array(digest), (b) =>
				b.toString(16).padStart(2, '0'),
			).join('');
		}

		it('a token replaced twice inside 60 seconds still gets the current one', async () => {
			// The handle rotates an expired cookie, then a route (org switch) rotates again,
			// while another tab's request is still in flight with the first token
			const { user_id, user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const second = await server.refreshSession(user_session_id, meta(), first);
			nextSecond();
			const third = await server.refreshSession(user_session_id, meta(), second.jwt);
			const late = await server.refreshSession(user_session_id, meta(), first);
			expect(late.jwt).toBe(third.jwt);
			expect((await server.refreshSession(user_session_id, meta(), second.jwt)).jwt).toBe(
				third.jwt,
			);
			expect(sessions(user_id).map((s) => s.id)).toEqual([user_session_id]);
			nextSecond();
			const fourth = await server.refreshSession(user_session_id, meta(), third.jwt);
			expect(fourth.jwt).not.toBe(third.jwt);
		});

		it('ends the session when a token replaced more than 60 seconds ago comes back', async () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { user_id, user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const second = await server.refreshSession(user_session_id, meta(), first);
			nextSecond();
			await server.refreshSession(user_session_id, meta(), second.jwt);
			vi.setSystemTime(Date.now() + 60 * 1000);
			await expect(server.refreshSession(user_session_id, meta(), first)).rejects.toThrow(
				revoked,
			);
			expect(sessions(user_id)).toEqual([]);
		});

		it('drops a replaced token from the stored list once it is past 60 seconds', async () => {
			const { user_session_id, jwt: first } = await signUp('me@example.com');
			nextSecond();
			const second = await server.refreshSession(user_session_id, meta(), first);
			expect(replacedHashes(user_session_id).map((entry) => entry.hash)).toEqual([
				await sha256(`${user_session_id}:${first}`),
			]);
			vi.setSystemTime(Date.now() + 61 * 1000);
			await server.refreshSession(user_session_id, meta(), second.jwt);
			// The token is hashed exactly as given, with the session id mixed in
			expect(replacedHashes(user_session_id)).toEqual([
				{ hash: await sha256(`${user_session_id}:${second.jwt}`), at: Date.now() },
			]);
		});

		it('a session that never rotated refreshes from a different token once', async () => {
			// Before rotation existed, two parallel refreshes could each mint a token, so a
			// browser can hold a validly signed token that is not the row's
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { user_id, user_session_id, jwt: orphan } = await signUp('me@example.com');
			nextSecond();
			const { jwt: stored } = await server.refreshSession(
				user_session_id,
				meta(),
				orphan,
			);
			db.prepare(
				'UPDATE user_session SET jwt = ?, rotated_at = NULL, previous_jwt_hashes = NULL WHERE id = ?',
			).run(stored, user_session_id);

			nextSecond();
			const refreshed = await server.refreshSession(user_session_id, meta(), orphan);
			expect(refreshed.jwt).not.toBe(stored);
			expect(refreshed.jwt).not.toBe(orphan);
			expect(sessions(user_id).map((s) => s.id)).toEqual([user_session_id]);
			// The row's own token was replaced, so it gets the new one back
			expect((await server.refreshSession(user_session_id, meta(), stored)).jwt).toBe(
				refreshed.jwt,
			);
			// So was the token the browser held: its other requests in flight get the new one
			expect((await server.refreshSession(user_session_id, meta(), orphan)).jwt).toBe(
				refreshed.jwt,
			);
			// Now rotated, so the strict rule holds once the 60 seconds are up
			vi.setSystemTime(Date.now() + 61 * 1000);
			await expect(
				server.refreshSession(user_session_id, meta(), orphan),
			).rejects.toThrow(revoked);
			expect(sessions(user_id)).toEqual([]);
		});

		it('a password change rotates from the token a refresh handed out meanwhile', async () => {
			const { user_session_id, jwt: first } = await signUp('me@example.com');
			let refreshed: string | undefined;
			// The breached-password check is the password change's network wait; a refresh
			// from another tab lands during it
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => {
					nextSecond();
					refreshed = (await server.refreshSession(user_session_id, meta(), first)).jwt;
					nextSecond();
					return new Response('', { status: 503 });
				}),
			);
			const changed = await server.updateSignInMethodPassword(
				user_session_id,
				'a brand new password 4',
				{ current_password: PASSWORD },
			);
			expect(refreshed).toBeTruthy();
			expect(changed.jwt).not.toBe(refreshed);
			// The tab that got the refreshed token, and one still on the first, both get the
			// password change's token instead of ending the session
			expect((await server.refreshSession(user_session_id, meta(), refreshed!)).jwt).toBe(
				changed.jwt,
			);
			expect((await server.refreshSession(user_session_id, meta(), first)).jwt).toBe(
				changed.jwt,
			);
		});

		it('keeps only the newest 20 replaced tokens', async () => {
			const { user_session_id, jwt } = await signUp('me@example.com');
			let current = jwt;
			const replaced: string[] = [];
			for (let i = 0; i < 25; i++) {
				nextSecond();
				replaced.push(current);
				current = (await server.refreshSession(user_session_id, meta(), current)).jwt;
			}
			const kept = replacedHashes(user_session_id).map((entry) => entry.hash);
			expect(kept).toHaveLength(20);
			expect(kept).toEqual(
				await Promise.all(
					replaced.slice(-20).map((token) => sha256(`${user_session_id}:${token}`)),
				),
			);
		});

		it('refuses a missing token with a 400 before comparing anything', async () => {
			const { user_id, user_session_id, jwt } = await signUp('me@example.com');
			const bad_request = expect.objectContaining({ status: 400 });
			for (const token of [undefined, '', 42]) {
				await expect(
					server.refreshSession(user_session_id, meta(), token as unknown as string),
				).rejects.toThrow(bad_request);
				await expect(
					server.readSessionClaims(user_session_id, token as unknown as string),
				).rejects.toThrow(bad_request);
			}
			expect(sessions(user_id).map((s) => s.id)).toEqual([user_session_id]);
			const row = db
				.prepare('SELECT jwt FROM user_session WHERE id = ?')
				.get(user_session_id) as { jwt: string };
			expect(row.jwt).toBe(jwt);
		});

		describe('readSessionClaims', () => {
			function row(user_session_id: string) {
				return db
					.prepare(
						'SELECT jwt, previous_jwt_hashes, rotated_at, updated_at FROM user_session WHERE id = ?',
					)
					.get(user_session_id);
			}

			it('gives the current token fresh claims and writes nothing', async () => {
				const { user_session_id, jwt } = await signUp('me@example.com');
				const before = row(user_session_id);
				nextSecond();
				const claims = await server.readSessionClaims(user_session_id, jwt);
				expect(claims.jti).toBe(user_session_id);
				expect(claims.uid).toBeTruthy();
				expect(claims.iat).toBe(Math.floor(Date.now() / 1000));
				expect(row(user_session_id)).toEqual(before);
			});

			it('reads permissions as they are now', async () => {
				const { user_id, user_session_id, jwt } = await signUp('me@example.com');
				await server.createOrg({
					id: 'org_new',
					name: 'New',
					owner_id: user_id,
					db_id: '',
					plan: 0,
					json: '{}',
				} as Parameters<typeof server.createOrg>[0]);
				const claims = await server.readSessionClaims(user_session_id, jwt);
				expect(claims.org.org_new?.n).toBe('New');
			});

			it('accepts a token replaced in the last 60 seconds', async () => {
				const { user_session_id, jwt: first } = await signUp('me@example.com');
				nextSecond();
				await server.refreshSession(user_session_id, meta(), first);
				const before = row(user_session_id);
				vi.setSystemTime(Date.now() + 59 * 1000);
				await expect(
					server.readSessionClaims(user_session_id, first),
				).resolves.toMatchObject({ jti: user_session_id });
				expect(row(user_session_id)).toEqual(before);
			});

			it('accepts any token of a session that never rotated', async () => {
				const { user_session_id, jwt: orphan } = await signUp('me@example.com');
				nextSecond();
				const { jwt: stored } = await server.refreshSession(
					user_session_id,
					meta(),
					orphan,
				);
				db.prepare(
					'UPDATE user_session SET jwt = ?, rotated_at = NULL, previous_jwt_hashes = NULL WHERE id = ?',
				).run(stored, user_session_id);
				vi.setSystemTime(Date.now() + 120 * 1000);
				await expect(
					server.readSessionClaims(user_session_id, orphan),
				).resolves.toMatchObject({ jti: user_session_id });
			});

			it('refuses any other token with a 404, leaving the session in place', async () => {
				const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
				const { user_id, user_session_id, jwt: first } = await signUp('me@example.com');
				nextSecond();
				const second = await server.refreshSession(user_session_id, meta(), first);
				vi.setSystemTime(Date.now() + 61 * 1000);
				await expect(server.readSessionClaims(user_session_id, first)).rejects.toThrow(
					revoked,
				);
				expect(sessions(user_id).map((s) => s.id)).toEqual([user_session_id]);
				expect(warn).not.toHaveBeenCalled();
				// The owner's current token still works
				nextSecond();
				await expect(
					server.refreshSession(user_session_id, meta(), second.jwt),
				).resolves.toBeTruthy();
			});

			it('refuses a one-time session', async () => {
				await signUp('me@example.com');
				const pending = await server.createEmailSignInToken('me@example.com', meta());
				await expect(
					server.readSessionClaims(pending!.user_session_id, pending!.jwt),
				).rejects.toThrow(expect.objectContaining({ status: 404 }));
			});

			it('refuses a session past its maximum age that the sweep has not deleted yet', async () => {
				const { user_session_id, jwt } = await signUp('me@example.com');
				const day_ms = 24 * 60 * 60 * 1000;
				db.prepare('UPDATE user_session SET expires_at = ? WHERE id = ?').run(
					Date.now() - 401 * day_ms,
					user_session_id,
				);
				await expect(server.readSessionClaims(user_session_id, jwt)).rejects.toThrow(
					expect.objectContaining({ status: 404 }),
				);
				// A day inside the limit still reads
				db.prepare('UPDATE user_session SET expires_at = ? WHERE id = ?').run(
					Date.now() - 399 * day_ms,
					user_session_id,
				);
				await expect(
					server.readSessionClaims(user_session_id, jwt),
				).resolves.toBeTruthy();
			});
		});
	});

	it("revokeSession with an owner refuses someone else's session", async () => {
		const me = await signUp('me@example.com');
		const other = await signUp('other@example.com');
		expect(() => server.revokeSession(other.user_session_id, me.user_id)).toThrow(
			expect.objectContaining({ status: 404 }),
		);
		expect(sessions(other.user_id).map((s) => s.id)).toContain(other.user_session_id);
		server.revokeSession(me.user_session_id, me.user_id);
		expect(sessions(me.user_id)).toEqual([]);
		// Without an owner (sign-out) a missing row is still fine
		server.revokeSession('gone');
	});

	it('a password change signs out every other sign-in session of the user', async () => {
		const first = await signUp('me@example.com');
		const second = await server.signInWithEmail(
			{ email: 'me@example.com', password: PASSWORD },
			meta(),
		);
		// A session from another sign-in method of the same user
		addOtherMethodSession(first.user_id);

		await server.updateSignInMethodPassword(
			second.user_session_id,
			'a brand new password 4',
			{ current_password: PASSWORD },
		);
		expect(sessions(first.user_id).map((s) => s.id)).toEqual([second.user_session_id]);
	});

	it('a password change needs the current password', async () => {
		const me = await signUp('me@example.com');
		const change = (current_password?: string) =>
			server.updateSignInMethodPassword(me.user_session_id, 'a brand new password 4', {
				current_password,
			});
		await expect(change()).rejects.toMatchObject({
			status: 400,
			code: 'current_password_required',
		});
		await expect(change('not it')).rejects.toMatchObject({
			status: 400,
			code: 'current_password_wrong',
		});
		// Neither attempt changed anything: the old password still signs in
		const again = { email: 'me@example.com', password: PASSWORD };
		await expect(server.signInWithEmail(again, meta())).resolves.toBeTruthy();
		await expect(change(PASSWORD)).resolves.toMatchObject({ type: 'password-change' });
		await expect(server.signInWithEmail(again, meta())).rejects.toMatchObject({
			status: 401,
		});
	});

	it('guesses at the current password are rate limited', async () => {
		const me = await signUp('me@example.com');
		const guess = () =>
			server.updateSignInMethodPassword(me.user_session_id, 'a brand new password 4', {
				current_password: 'not it',
			});
		for (let i = 0; i < 5; i++)
			await expect(guess()).rejects.toMatchObject({ status: 400 });
		await expect(guess()).rejects.toMatchObject({ status: 429 });
	});

	it('a sign-in without a password sets its first one from a recent session only', async () => {
		const me = await signUp('me@example.com');
		addOtherMethodSession(me.user_id);
		const set = () =>
			server.updateSignInMethodPassword('us_other_method', 'a brand new password 4');
		// Its session was created at 0
		await expect(set()).rejects.toMatchObject({ status: 400 });
		db.prepare("UPDATE user_session SET created_at = ? WHERE id = 'us_other_method'").run(
			Date.now(),
		);
		await expect(set()).resolves.toMatchObject({ type: 'password-change' });
	});

	it('a password reset signs out every sign-in session of the user', async () => {
		const first = await signUp('me@example.com');
		await signInWithCode('me@example.com');
		addOtherMethodSession(first.user_id);
		const reset = await server.createPasswordResetToken('me@example.com', meta());
		const result = await server.resetPassword(
			reset!.jwt,
			'a brand new password 4',
			meta(),
		);
		expect(sessions(first.user_id).map((s) => s.id)).toEqual([result.user_session_id]);
	});

	it('deleting an account revokes all of its sessions', async () => {
		const me = await signUp('me@example.com');
		await server.createEmailSignInToken('me@example.com', meta());
		expect(sessions(me.user_id).length).toBe(2);
		server.markUserDeleted(me.user_id);
		expect(sessions(me.user_id)).toEqual([]);
	});
});

describe('ownership and validation', () => {
	it('only disconnects an oauth account the user was granted', async () => {
		const me = await signUp('me@example.com');
		const other = await signUp('other@example.com');
		const token = server.connectOauthAccount(
			{ vendor: 'crm', vendor_id: 'crm_1', access_token: 'at', capabilities: [] },
			me.user_id,
		);
		expect(() => server.disconnectOauthAccount(token, other.user_id)).toThrow(
			expect.objectContaining({ status: 404 }),
		);
		server.disconnectOauthAccount(token, me.user_id);
		expect(() => server.getOauthToken(token.id)).toThrow(
			expect.objectContaining({ status: 404 }),
		);
	});

	it('answers null to a reset request for an unknown address', async () => {
		expect(
			await server.createPasswordResetToken('nobody@example.com', meta()),
		).toBeNull();
	});

	it('updateUserPermission never adds a member', async () => {
		const owner = await signUp('owner@example.com');
		const outsider = await signUp('outsider@example.com');
		const org_id = createOrg(owner.user_id);
		expect(() => server.updateUserPermission(outsider.user_id, org_id, ADMIN)).toThrow(
			expect.objectContaining({ status: 404 }),
		);
		expect(membership(outsider.user_id, org_id)).toEqual([]);
		expect(() => server.updateUserPermission(owner.user_id, org_id, -1)).toThrow(
			expect.objectContaining({ status: 400 }),
		);
	});

	it('updateUserPermission never removes the owner or takes away their admin', async () => {
		const owner = await signUp('owner@example.com');
		const admin = await signUp('admin@example.com');
		const org_id = createOrg(owner.user_id);
		server.addOrgUser(org_id, admin.user_id, ADMIN);
		// A second admin exists, so the only-admin rule doesn't stop it.
		expect(() => server.updateUserPermission(owner.user_id, org_id, 0)).toThrow(
			expect.objectContaining({ status: 400 }),
		);
		expect(() => server.updateUserPermission(owner.user_id, org_id, READ)).toThrow(
			expect.objectContaining({ status: 400 }),
		);
		expect(membership(owner.user_id, org_id)).toEqual([ADMIN]);
		// Adding permissions on top of admin is fine.
		server.updateUserPermission(owner.user_id, org_id, ADMIN | READ);
		expect(membership(owner.user_id, org_id)).toEqual([ADMIN | READ]);
		// After a transfer, the former owner is an ordinary member.
		server.updateOrg(org_id, { owner_id: admin.user_id });
		server.updateUserPermission(owner.user_id, org_id, 0);
		expect(membership(owner.user_id, org_id)).toEqual([]);
	});

	it('addOrgUser adds a member once, with a validated permission', async () => {
		const owner = await signUp('owner@example.com');
		const newcomer = await signUp('newcomer@example.com');
		const org_id = createOrg(owner.user_id);

		for (const bad of [0, -1, 1.5, []]) {
			expect(() => server.addOrgUser(org_id, newcomer.user_id, bad)).toThrow(
				expect.objectContaining({ status: 400 }),
			);
		}
		expect(() => server.addOrgUser('missing', newcomer.user_id, READ)).toThrow(
			expect.objectContaining({ status: 404 }),
		);
		expect(() => server.addOrgUser(org_id, 'missing', READ)).toThrow(
			expect.objectContaining({ status: 404 }),
		);
		expect(membership(newcomer.user_id, org_id)).toEqual([]);

		server.addOrgUser(org_id, newcomer.user_id, ['org:read', 'org:write']);
		expect(membership(newcomer.user_id, org_id)).toEqual([0b011]);
		expect(() => server.addOrgUser(org_id, newcomer.user_id, ADMIN)).toThrow(
			expect.objectContaining({ status: 409 }),
		);
		expect(membership(newcomer.user_id, org_id)).toEqual([0b011]);
		// Once a member, updateUserPermission takes over
		server.updateUserPermission(newcomer.user_id, org_id, READ);
		expect(membership(newcomer.user_id, org_id)).toEqual([READ]);
	});
});

describe('indexes', () => {
	it('answers the hot lookups from an index, not a table scan', () => {
		const plan = (query: string) =>
			(db.prepare(`EXPLAIN QUERY PLAN ${query}`).all() as { detail: string }[])
				.map((row) => row.detail)
				.join(' | ');
		expect(plan(`SELECT * FROM user_auth WHERE email = 'a@example.com'`)).toMatch(
			/USING INDEX user_auth_by_email/,
		);
		expect(plan(`SELECT * FROM org_user WHERE org_id = 'o' AND user_id = 'u'`)).toMatch(
			/USING (COVERING )?INDEX org_user_by_/,
		);
		expect(
			plan(`SELECT * FROM oauth_token WHERE vendor = 'google' AND vendor_id = '1'`),
		).toMatch(/USING INDEX oauth_token_by_vendor/);
		expect(
			plan(`SELECT * FROM user_session WHERE user_id = 'u' AND type = 'auth'`),
		).toMatch(/USING INDEX user_session_by_user/);
	});
});

describe('the schema version', () => {
	const versions = (db: DatabaseSync) =>
		db
			.prepare('SELECT version FROM schema ORDER BY version')
			.all()
			.map((row) => (row as { version: number }).version);

	it('starts on a database a newer release upgraded, and leaves its version alone', async () => {
		const { server, db, state } = createServer();
		const { user_id } = await server.signUpWithEmail(
			{ name: 'Ada', email: 'ada@example.com', password: PASSWORD },
			meta(),
		);
		const [current] = versions(db);
		db.exec(`INSERT INTO schema (version, updated_at) VALUES (${current + 1}, 0)`);

		const rolled_back = createServer({}, state).server;
		const session = await rolled_back.signInWithEmail(
			{ email: 'ada@example.com', password: PASSWORD },
			meta(),
		);
		expect(session.decoded_jwt.uid).toBe(user_id);
		expect(versions(db)).toEqual([current, current + 1]);
		db.close();
	});
});

describe('the dev /rpc bridge', () => {
	async function rpc(env: Record<string, unknown>) {
		const { server, db } = createServer(env);
		try {
			const response = await server.fetch(
				new Request('http://do/rpc', {
					method: 'POST',
					body: JSON.stringify({ method: 'listOrgs', args: [] }),
				}),
			);
			return response.status;
		} finally {
			db.close();
		}
	}

	it('is closed unless DEV is explicitly on', async () => {
		expect(await rpc({})).toBe(404);
		expect(await rpc({ DEV: false })).toBe(404);
		expect(await rpc({ DEV: 'false' })).toBe(404);
		expect(await rpc({ DEV: '1' })).toBe(404);
	});

	it('answers in dev', async () => {
		expect(await rpc({ DEV: true })).toBe(200);
		expect(await rpc({ DEV: 'true' })).toBe(200);
	});
});

describe('one account for a provider and an inbox with the same address', () => {
	/** Signs in with a Google account, creating the user the first time unless told not to */
	const google = (email: string, connect_user_id?: string, signup?: boolean) =>
		server.signInWithOauth(
			{
				vendor: 'google',
				vendor_id: `sub-${email}`,
				account_email: email,
				account_name: 'Ada',
				access_token: 'access',
				capabilities: [],
			},
			{ connect_user_id, signup },
			meta(),
		);
	/** A confirmed passkey on the account, as one added by a signed-in user is */
	function addPasskey(user_id: string, email: string) {
		db.prepare(
			'INSERT INTO user_auth (id, user_id, email, verified_at, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)',
		).run('ua_passkey', user_id, email);
		db.prepare(
			'INSERT INTO user_passkey (id, user_id, user_auth_id, public_key, counter, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0)',
		).run('cred_1', user_id, 'ua_passkey', 'pk');
	}

	it('makes no account for a provider account nobody has, when told not to', async () => {
		await expect(google('ada@example.com', undefined, false)).rejects.toMatchObject({
			code: 'oauth/no_account',
		});
		expect(db.prepare('SELECT id FROM user').all()).toEqual([]);
		const { user_id } = await google('ada@example.com');
		expect((await google('ada@example.com', undefined, false)).user_id).toBe(user_id);
	});

	it('lets go of an address its account removed, passkeys included', async () => {
		const { user_id } = await google('old@example.com');
		await google('new@example.com', user_id);
		addPasskey(user_id, 'old@example.com');
		const methods = server.listSignInMethods(user_id).list;
		const old = methods.find((m) => m.vendor === 'google' && m.email.startsWith('old'));
		server.revokeSignInMethod(old!.id);

		const passkey = server
			.listSignInMethods(user_id)
			.list.find((m) => m.vendor === 'passkey');
		expect(passkey?.email).toBe('new@example.com');
		// Whoever has the address now gets an account of their own
		expect((await google('old@example.com')).user_id).not.toBe(user_id);
	});

	it('never opens an account by the address on its passkey', async () => {
		const { user_id } = await google('ada@example.com');
		addPasskey(user_id, 'gone@example.com');
		expect((await google('gone@example.com')).user_id).not.toBe(user_id);
	});

	it('opens the Google account with a code sent to its address', async () => {
		const { user_id } = await google('ada@example.com');
		const token = await server.createEmailSignInToken('Ada@example.com', meta(), {
			code: true,
		});
		expect(token?.user_id).toBe(user_id);
		const signin = await server.signInWithEmailCode(
			{ email: 'ada@example.com', code: token!.code! },
			meta(),
		);
		expect(signin.user_id).toBe(user_id);
		expect(signin.decoded_jwt.email).toBe('ada@example.com');
	});

	it('takes the address for sign-up, and for anyone else adding it', async () => {
		await google('ada@example.com');
		await expect(
			server.signUpWithEmail({ email: 'ada@example.com', name: 'Eve' }, meta()),
		).rejects.toMatchObject({ message: 'Email is already in use' });
		const other = await server.signUpWithEmail(
			{ email: 'eve@example.com', name: 'Eve' },
			meta(),
		);
		await expect(
			server.addEmailSignInMethod(other.user_session_id, 'ada@example.com', meta()),
		).rejects.toMatchObject({ message: 'Email is already in use' });
	});

	it('lets its own account add the address, to give it a password', async () => {
		const { user_id, user_session_id } = await google('ada@example.com');
		const { code } = await server.addEmailSignInMethod(
			user_session_id,
			'ada@example.com',
			meta(),
			PASSWORD,
		);
		const method = await server.confirmEmailSignInMethod(user_id, code, meta());
		expect(method).toMatchObject({ email: 'ada@example.com', has_password: true });
		// The email sign-in is the one a code opens from now on
		const token = await server.createEmailSignInToken('ada@example.com', meta());
		expect(token?.user_auth_id).toBe(method.id);
	});

	it('does not count a linked Google address as unknown', async () => {
		const { user_id } = await server.signUpWithEmail(
			{ email: 'ada@example.com', name: 'Ada' },
			meta(),
		);
		await google('ada.work@example.com', user_id);
		const token = await server.createEmailSignInToken('ada.work@example.com', meta());
		expect(token?.user_id).toBe(user_id);
	});
});

describe('rate limit buckets', () => {
	/** How many availability checks pass from an address before it is limited (budget 10) */
	function allowedFrom(ip: string | undefined, attempts = 12) {
		let allowed = 0;
		for (let i = 0; i < attempts; i++) {
			try {
				server.checkEmailAvailability({
					email: `free${i}-${Math.random()}@example.com`,
					ip_address: ip,
				});
				allowed++;
			} catch (error) {
				expect(error).toMatchObject({ status: 429 });
			}
		}
		return allowed;
	}

	it('keys IPv6 clients by their /64', () => {
		expect(allowedFrom('2001:db8:1:2::1')).toBe(10);
		// Same /64, written differently
		expect(allowedFrom('2001:db8:1:2:ffff:ffff:ffff:9')).toBe(0);
		expect(allowedFrom('2001:0db8:0001:0002:0000:0000:0000:0001')).toBe(0);
		// Next /64 over
		expect(allowedFrom('2001:db8:1:3::1')).toBe(10);
	});

	it('keeps IPv4 addresses (and IPv4-mapped IPv6) per address', () => {
		expect(allowedFrom('203.0.113.1')).toBe(10);
		expect(allowedFrom('::ffff:203.0.113.1')).toBe(0);
		expect(allowedFrom('203.0.113.2')).toBe(10);
	});

	it('gives requests without an address their own bucket, with the normal budget', () => {
		expect(allowedFrom(undefined)).toBe(10);
		expect(allowedFrom('')).toBe(0);
		expect(allowedFrom('203.0.113.3')).toBe(10);
	});
});

const RP = {
	rp_id: 'app.example.com',
	rp_name: 'App',
	origins: ['https://app.example.com'],
};

/**
 * A 'none' attestation for a fresh P-256 key, as a browser sends it. `user_verified` sets
 * the authenticator's UV flag (the PIN or biometric was checked).
 */
async function passkeyAttestation(
	challenge: string,
	user_verified: boolean,
	authenticator?: { keys: CryptoKeyPair; credential_id: Uint8Array<ArrayBuffer> },
) {
	const keys =
		authenticator?.keys ??
		(await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
			'sign',
			'verify',
		]));
	const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
	const cose_key = isoCBOR.encode(
		new Map<number, number | Uint8Array>([
			[1, 2], // kty: EC2
			[3, -7], // alg: ES256
			[-1, 1], // crv: P-256
			[-2, isoBase64URL.toBuffer(jwk.x!)],
			[-3, isoBase64URL.toBuffer(jwk.y!)],
		]) as never,
	);
	const credential_id =
		authenticator?.credential_id ?? crypto.getRandomValues(new Uint8Array(16));
	const rp_id_hash = new Uint8Array(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(RP.rp_id)),
	);
	// UP (0x01) and AT (0x40), plus UV (0x04) when the user was verified
	const flags = 0x41 | (user_verified ? 0x04 : 0);
	const auth_data = new Uint8Array([
		...rp_id_hash,
		flags,
		0,
		0,
		0,
		0,
		...new Uint8Array(16),
		0,
		credential_id.length,
		...credential_id,
		...cose_key,
	]);
	const attestation = isoCBOR.encode(
		new Map<string, unknown>([
			['fmt', 'none'],
			['attStmt', new Map()],
			['authData', auth_data],
		]) as never,
	);
	const client_data = new TextEncoder().encode(
		JSON.stringify({ type: 'webauthn.create', challenge, origin: RP.origins[0] }),
	);
	const id = isoBase64URL.fromBuffer(credential_id);
	return {
		id,
		rawId: id,
		type: 'public-key' as const,
		response: {
			clientDataJSON: isoBase64URL.fromBuffer(client_data),
			attestationObject: isoBase64URL.fromBuffer(attestation),
			transports: ['internal'],
		},
		clientExtensionResults: {},
	};
}

/** A sign-in assertion from the authenticator `passkeyAttestation` registered */
async function passkeyAssertion(
	authenticator: { keys: CryptoKeyPair; credential_id: Uint8Array<ArrayBuffer> },
	challenge: string,
	user_verified: boolean,
	user_id: string,
) {
	const rp_id_hash = new Uint8Array(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(RP.rp_id)),
	);
	// UP (0x01), plus UV (0x04) when the user was verified; sign count 1
	const auth_data = new Uint8Array([
		...rp_id_hash,
		0x01 | (user_verified ? 0x04 : 0),
		0,
		0,
		0,
		1,
	]);
	const client_data = new TextEncoder().encode(
		JSON.stringify({ type: 'webauthn.get', challenge, origin: RP.origins[0] }),
	);
	const client_data_hash = new Uint8Array(
		await crypto.subtle.digest('SHA-256', client_data),
	);
	const raw = new Uint8Array(
		await crypto.subtle.sign(
			{ name: 'ECDSA', hash: 'SHA-256' },
			authenticator.keys.privateKey,
			new Uint8Array([...auth_data, ...client_data_hash]),
		),
	);
	// WebCrypto signs as r||s; WebAuthn carries an ASN.1 DER sequence of two integers
	const integer = (bytes: Uint8Array) => {
		let start = 0;
		while (start < bytes.length - 1 && bytes[start] === 0) start++;
		const trimmed = bytes.slice(start);
		const value = trimmed[0] & 0x80 ? [0, ...trimmed] : [...trimmed];
		return [0x02, value.length, ...value];
	};
	const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
	const signature = new Uint8Array([0x30, body.length, ...body]);
	const id = isoBase64URL.fromBuffer(authenticator.credential_id);
	return {
		id,
		rawId: id,
		type: 'public-key' as const,
		response: {
			clientDataJSON: isoBase64URL.fromBuffer(client_data),
			authenticatorData: isoBase64URL.fromBuffer(auth_data),
			signature: isoBase64URL.fromBuffer(signature),
			userHandle: isoBase64URL.fromUTF8String(user_id),
		},
		clientExtensionResults: {},
	};
}

describe('passkeys without user verification', () => {
	it('registers and signs in with a key that has no PIN or biometric', async () => {
		const me = await signUp('me@example.com');
		const authenticator = {
			keys: await crypto.subtle.generateKey(
				{ name: 'ECDSA', namedCurve: 'P-256' },
				true,
				['sign', 'verify'],
			),
			credential_id: crypto.getRandomValues(new Uint8Array(16)),
		};
		const registration = await server.createPasskeyRegistrationOptions(
			me.user_session_id,
			RP,
			meta(),
			{ current_password: PASSWORD },
		);
		expect(registration.authenticatorSelection?.userVerification).toBe('preferred');
		await server.verifyPasskeyRegistration(
			me.user_session_id,
			await passkeyAttestation(registration.challenge, false, authenticator),
			RP,
			{ current_password: PASSWORD },
			meta(),
		);
		const authentication = await server.createPasskeyAuthenticationOptions(RP, meta());
		expect(authentication.userVerification).toBe('preferred');
		await expect(
			server.signInWithPasskey(
				await passkeyAssertion(
					authenticator,
					authentication.challenge,
					false,
					me.user_id,
				),
				{},
				RP,
				meta(),
			),
		).resolves.toMatchObject({ user_id: me.user_id });
	});
});

describe('adding a sign-in method needs the same proof as a password change', () => {
	/** Registers a passkey from the session, with or without `current_password` */
	async function addPasskey(user_session_id: string, current_password?: string) {
		const options = await server.createPasskeyRegistrationOptions(
			user_session_id,
			RP,
			meta(),
			{ current_password },
		);
		return server.verifyPasskeyRegistration(
			user_session_id,
			await passkeyAttestation(options.challenge, true),
			RP,
			{ current_password },
			meta(),
		);
	}
	const addEmail = (user_session_id: string, current_password?: string) =>
		server.addEmailSignInMethod(
			user_session_id,
			`added-${Math.random()}@example.com`,
			meta(),
			undefined,
			current_password,
		);

	it('with a password set, needs the right current_password', async () => {
		const me = await signUp('me@example.com');
		for (const add of [addPasskey, addEmail]) {
			await expect(add(me.user_session_id)).rejects.toMatchObject({
				status: 400,
				code: 'current_password_required',
			});
			await expect(add(me.user_session_id, 'not it')).rejects.toMatchObject({
				status: 400,
				code: 'current_password_wrong',
			});
			await expect(add(me.user_session_id, PASSWORD)).resolves.toBeTruthy();
		}
	});

	it('checks the proof again when the passkey comes back', async () => {
		const me = await signUp('me@example.com');
		const options = await server.createPasskeyRegistrationOptions(
			me.user_session_id,
			RP,
			meta(),
			{ current_password: PASSWORD },
		);
		await expect(
			server.verifyPasskeyRegistration(
				me.user_session_id,
				await passkeyAttestation(options.challenge, true),
				RP,
				{},
				meta(),
			),
		).rejects.toMatchObject({ code: 'current_password_required' });
	});

	it('without a password, needs a session from the last 24 hours', async () => {
		// Signs in by code: no password on the sign-in
		const me = await server.signUpWithEmail(
			{ name: 'me', email: 'me@example.com' },
			meta(),
		);
		db.prepare('UPDATE user_session SET created_at = ? WHERE id = ?').run(
			Date.now() - 1000 * 60 * 60 * 25,
			me.user_session_id,
		);
		await expect(addPasskey(me.user_session_id)).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining('sign in again to add a passkey'),
		});
		await expect(addEmail(me.user_session_id)).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining('sign in again to add an email address'),
		});

		db.prepare('UPDATE user_session SET created_at = ? WHERE id = ?').run(
			Date.now(),
			me.user_session_id,
		);
		await expect(addPasskey(me.user_session_id)).resolves.toBeTruthy();
		await expect(addEmail(me.user_session_id)).resolves.toBeTruthy();
	});

	it('linking a provider account asks for the same proof', async () => {
		const me = await signUp('me@example.com');
		const check = (current_password?: string) =>
			server.checkSignInProof(me.user_session_id, { current_password });
		await expect(check()).rejects.toMatchObject({
			status: 400,
			code: 'current_password_required',
		});
		await expect(check('not it')).rejects.toMatchObject({
			status: 400,
			code: 'current_password_wrong',
		});
		await expect(check(PASSWORD)).resolves.toBeUndefined();

		// Without a password on the sign-in: a session from the last 24 hours
		const coded = await server.signUpWithEmail(
			{ name: 'coded', email: 'coded@example.com' },
			meta(),
		);
		await expect(
			server.checkSignInProof(coded.user_session_id, {}),
		).resolves.toBeUndefined();
		db.prepare('UPDATE user_session SET created_at = ? WHERE id = ?').run(
			Date.now() - 1000 * 60 * 60 * 25,
			coded.user_session_id,
		);
		await expect(
			server.checkSignInProof(coded.user_session_id, {}),
		).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining('sign in again to link an account'),
		});
		// A revoked session has nothing to prove with
		server.revokeSession(me.user_session_id);
		await expect(check(PASSWORD)).rejects.toMatchObject({ status: 404 });
	});

	it('wrong current_passwords lock the check on their own count, not the sign-in', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const me = await signUp('me@example.com');
		for (let i = 0; i < 5; i++) {
			await expect(addEmail(me.user_session_id, 'not it')).rejects.toMatchObject({
				code: 'current_password_wrong',
			});
		}
		// Locked for 30 s, even with the right password
		await expect(addEmail(me.user_session_id, PASSWORD)).rejects.toMatchObject({
			status: 429,
		});
		// The address's sign-in is a separate count
		await expect(
			server.signInWithEmail({ email: 'me@example.com', password: PASSWORD }, meta()),
		).resolves.toBeTruthy();
		vi.setSystemTime(Date.now() + 31 * 1000);
		await expect(addEmail(me.user_session_id, PASSWORD)).resolves.toBeTruthy();
		vi.useRealTimers();
	});

	it("a stranger failing the sign-in form doesn't stop the owner proving it's them", async () => {
		const me = await signUp('me@example.com');
		for (let i = 0; i < 5; i++) {
			await expect(
				server.signInWithEmail({ email: 'me@example.com', password: 'wrong' }, meta()),
			).rejects.toMatchObject({ status: 401 });
		}
		await expect(
			server.signInWithEmail({ email: 'me@example.com', password: PASSWORD }, meta()),
		).rejects.toMatchObject({ status: 429 });
		await expect(addEmail(me.user_session_id, PASSWORD)).resolves.toBeTruthy();
		await expect(addPasskey(me.user_session_id, PASSWORD)).resolves.toBeTruthy();
		await expect(
			server.updateSignInMethodPassword(me.user_session_id, 'a brand new password 4', {
				current_password: PASSWORD,
			}),
		).resolves.toMatchObject({ type: 'password-change' });
	});
});

describe('per-address throttles', () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
	afterEach(() => vi.useRealTimers());

	const signIn = (email: string, password: string) =>
		server.signInWithEmail({ email, password }, meta());
	const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
	const unauthorized = expect.objectContaining({ status: 401 });
	const limited = expect.objectContaining({ status: 429 });

	it('locks an address from the 5th wrong password, doubling the wait', async () => {
		await signUp('me@example.com');
		for (let i = 0; i < 5; i++) {
			await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		// Locked for 30 s, even with the right password
		await expect(signIn('me@example.com', PASSWORD)).rejects.toThrow(limited);
		advance(29 * 1000);
		await expect(signIn('ME@example.com', PASSWORD)).rejects.toThrow(limited);
		advance(2 * 1000);
		// The 6th wrong one locks it for 60 s
		await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		advance(59 * 1000);
		await expect(signIn('me@example.com', PASSWORD)).rejects.toThrow(limited);
		advance(2 * 1000);
		await expect(signIn('me@example.com', PASSWORD)).resolves.toBeTruthy();
	});

	it('a successful sign-in clears the count', async () => {
		await signUp('me@example.com');
		for (let i = 0; i < 4; i++) {
			await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(signIn('me@example.com', PASSWORD)).resolves.toBeTruthy();
		expect(db.prepare('SELECT * FROM auth_throttle').all()).toEqual([]);
		for (let i = 0; i < 4; i++) {
			await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(signIn('me@example.com', PASSWORD)).resolves.toBeTruthy();
	});

	it('locks an address with no account the same way', async () => {
		for (let i = 0; i < 5; i++) {
			await expect(signIn('nobody@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(signIn('nobody@example.com', 'wrong')).rejects.toThrow(limited);
	});

	it('starts the count again when the last wrong password is over an hour old', async () => {
		await signUp('me@example.com');
		for (let i = 0; i < 4; i++) {
			await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		advance(60 * 60 * 1000 + 1000);
		for (let i = 0; i < 4; i++) {
			await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(signIn('me@example.com', PASSWORD)).resolves.toBeTruthy();
	});

	it('a wrong one inside the hour keeps the count going', async () => {
		await signUp('me@example.com');
		for (let i = 0; i < 4; i++) {
			await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
			advance(50 * 60 * 1000);
		}
		await expect(signIn('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		await expect(signIn('me@example.com', PASSWORD)).rejects.toThrow(limited);
	});

	/** Locks an address with 5 wrong passwords */
	async function lockOut(email: string) {
		for (let i = 0; i < 5; i++) {
			await expect(signIn(email, 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(signIn(email, PASSWORD)).rejects.toThrow(limited);
	}

	it('signing in by emailed code or link clears the lock', async () => {
		await signUp('me@example.com');
		// Proven already, so the code sign-in doesn't wipe the password as a squatter's
		db.prepare(
			"UPDATE user_auth SET verified_at = 1 WHERE email = 'me@example.com'",
		).run();
		await lockOut('me@example.com');
		await signInWithCode('me@example.com');
		await expect(signIn('me@example.com', PASSWORD)).resolves.toBeTruthy();

		await lockOut('me@example.com');
		const link = await server.createEmailSignInToken('me@example.com', meta());
		await server.signInWithEmailToken({ email_signin_token: link!.jwt }, meta());
		await expect(signIn('me@example.com', PASSWORD)).resolves.toBeTruthy();
	});

	it('a completed password reset clears the lock', async () => {
		await signUp('me@example.com');
		await lockOut('me@example.com');
		const reset = await server.createPasswordResetToken('me@example.com', meta());
		await server.resetPassword(reset!.jwt, 'a brand new password 4', meta());
		await expect(
			signIn('me@example.com', 'a brand new password 4'),
		).resolves.toBeTruthy();
	});

	it('a completed password reset clears the proof lock too', async () => {
		const me = await signUp('me@example.com');
		const change = (user_session_id: string, current_password: string) =>
			server.updateSignInMethodPassword(user_session_id, 'a third password 5', {
				current_password,
			});
		for (let i = 0; i < 5; i++) {
			await expect(change(me.user_session_id, 'not it')).rejects.toMatchObject({
				status: 400,
			});
		}
		// Past the per-sign-in rate limit's refill, still inside the 30 s lock
		advance(11 * 1000);
		await expect(change(me.user_session_id, PASSWORD)).rejects.toThrow(limited);
		const reset = await server.createPasswordResetToken('me@example.com', meta());
		const fresh = await server.resetPassword(
			reset!.jwt,
			'a brand new password 4',
			meta(),
		);
		await expect(
			change(fresh.user_session_id, 'a brand new password 4'),
		).resolves.toMatchObject({ type: 'password-change' });
	});

	it('checkEmailAndPassword is counted and locked like a sign-in', async () => {
		await signUp('me@example.com');
		const check = (email: string, password: string) =>
			server.checkEmailAndPassword({ email, password, ip_address: meta().ip_address });
		await expect(check('me@example.com', PASSWORD)).resolves.toBeUndefined();
		for (let i = 0; i < 5; i++) {
			await expect(check('me@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(check('me@example.com', PASSWORD)).rejects.toThrow(limited);
		await expect(signIn('me@example.com', PASSWORD)).rejects.toThrow(limited);
		advance(31 * 1000);
		// A right one clears the count
		await expect(check('me@example.com', PASSWORD)).resolves.toBeUndefined();
		expect(db.prepare('SELECT * FROM auth_throttle').all()).toEqual([]);
		// An address with no account is counted the same way
		for (let i = 0; i < 5; i++) {
			await expect(check('nobody@example.com', 'wrong')).rejects.toThrow(unauthorized);
		}
		await expect(check('nobody@example.com', 'wrong')).rejects.toThrow(limited);
	});

	it('sends at most 5 emails an hour that anyone can trigger to an address', async () => {
		const me = await signUp('me@example.com');
		await expect(
			server.createEmailSignInToken('me@example.com', meta()),
		).resolves.toBeTruthy();
		await expect(
			server.createPasswordResetToken('me@example.com', meta()),
		).resolves.toBeTruthy();
		await expect(
			server.createEmailVerificationToken(me.user_session_id, meta(), { signup: true }),
		).resolves.toBeTruthy();
		await expect(
			server.createEmailSignInToken('me@example.com', meta()),
		).resolves.toBeTruthy();
		await expect(
			server.createPasswordResetToken('me@example.com', meta()),
		).resolves.toBeTruthy();

		// The 6th answers as for an unknown address (the route then answers exactly as on
		// success and sends nothing); the sign-up verification says 429
		await expect(
			server.createEmailSignInToken('me@example.com', meta()),
		).resolves.toBeNull();
		await expect(
			server.createPasswordResetToken('ME@example.com', meta()),
		).resolves.toBeNull();
		await expect(
			server.createEmailVerificationToken(me.user_session_id, meta(), { signup: true }),
		).rejects.toThrow(limited);

		// The signed-in user's own emails have their own budget
		await expect(
			server.createEmailVerificationToken(me.user_session_id, meta()),
		).resolves.toBeTruthy();
		await expect(
			server.addEmailSignInMethod(
				me.user_session_id,
				'new@example.com',
				meta(),
				undefined,
				PASSWORD,
			),
		).resolves.toBeTruthy();

		advance(60 * 60 * 1000);
		await expect(
			server.createEmailSignInToken('me@example.com', meta()),
		).resolves.toBeTruthy();
	});

	it("the signed-in user's own emails can't use up the budget anyone else has", async () => {
		const me = await signUp('me@example.com');
		for (let i = 0; i < 5; i++) {
			await expect(
				server.createEmailVerificationToken(me.user_session_id, meta()),
			).resolves.toBeTruthy();
		}
		await expect(
			server.createEmailVerificationToken(me.user_session_id, meta()),
		).rejects.toThrow(limited);
		await expect(
			server.createEmailSignInToken('me@example.com', meta()),
		).resolves.toBeTruthy();
		await expect(
			server.createPasswordResetToken('me@example.com', meta()),
		).resolves.toBeTruthy();
	});

	it('counts an email add to the new address, and says 429 over the cap', async () => {
		const me = await signUp('me@example.com');
		for (let i = 0; i < 5; i++) {
			await server.addEmailSignInMethod(
				me.user_session_id,
				'new@example.com',
				meta(),
				undefined,
				PASSWORD,
			);
		}
		await expect(
			server.addEmailSignInMethod(
				me.user_session_id,
				'new@example.com',
				meta(),
				undefined,
				PASSWORD,
			),
		).rejects.toThrow(limited);
	});
});

describe('listSessions', () => {
	const IPHONE =
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

	it('names the browser and device of a session saved with only its user agent', async () => {
		const me = await signUp('me@example.com');
		db.prepare('UPDATE user_session SET json = ? WHERE id = ?').run(
			JSON.stringify({ user_agent: IPHONE }),
			me.user_session_id,
		);
		expect(server.listSessions(me.user_id).list).toMatchObject([
			{ id: me.user_session_id, browser: 'Safari', os: 'iOS', device: 'iPhone' },
		]);
	});
});

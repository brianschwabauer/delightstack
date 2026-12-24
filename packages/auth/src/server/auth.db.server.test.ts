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
		await expect(server.refreshSession(squatter.user_session_id, meta())).rejects.toThrow(
			expect.objectContaining({ status: 404 }),
		);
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
		const { user_session_id } = await signUp('me@example.com');
		const pending = await server.createEmailSignInToken('me@example.com', meta());
		await expect(server.refreshSession(pending!.user_session_id, meta())).rejects.toThrow(
			expect.objectContaining({ status: 404 }),
		);
		const reset = await server.createPasswordResetToken('me@example.com', meta());
		await expect(server.refreshSession(reset!.user_session_id, meta())).rejects.toThrow(
			expect.objectContaining({ status: 404 }),
		);
		expect((await server.refreshSession(user_session_id, meta())).jwt).toBeTruthy();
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
			server.addEmailSignInMethod(other.user_id, 'ada@example.com', meta()),
		).rejects.toMatchObject({ message: 'Email is already in use' });
	});

	it('lets its own account add the address, to give it a password', async () => {
		const { user_id } = await google('ada@example.com');
		const { code } = await server.addEmailSignInMethod(
			user_id,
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

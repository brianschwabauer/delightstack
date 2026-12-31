import type {
	SessionToken,
	UserSession,
	UserSignInMethod,
	OauthAccount,
	Passkey,
} from '../types/index.js';
import { resolveErrorCode, type AuthErrorCode } from '../types/error.type.js';
import {
	startRegistration,
	startAuthentication,
	browserSupportsWebAuthn,
	browserSupportsWebAuthnAutofill,
	type PublicKeyCredentialCreationOptionsJSON,
	type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

/** The first wait before retrying an auto-refresh that failed for a passing reason */
const AUTO_REFRESH_RETRY_MIN_MS = 5_000;
/** The longest wait between auto-refresh retries */
const AUTO_REFRESH_RETRY_MAX_MS = 5 * 60_000;

/** Error shape thrown by AuthClient API methods */
export interface AuthClientError {
	code: AuthErrorCode;
	message: string;
	status: number;
	detail?: string;
}

/** Serialized form for SSR hydration */
export interface AuthClientData {
	session: SessionToken<'auth'> | null;
	org_id: string | null;
	preferences: Record<string, unknown>;
	org_state: Record<string, unknown>;
	/** Permission names for bitwise role encoding (populated automatically from auth config) */
	permissions?: readonly string[];
	/** Entitlement names for bitwise org-level feature encoding (populated automatically from auth config) */
	entitlements?: readonly string[];
}

/**
 * A single reactive class combining auth state AND API methods.
 * Uses Svelte 5 `$state()` / `$derived()` runes.
 * State properties and API methods live at the top level (grouped into namespaces
 * like `signIn`, `password`, `user`, and `passkey`).
 * API methods throw `AuthClientError` on failure and return data directly on success.
 *
 * @example
 * ```ts
 * // In +layout.ts:
 * const auth = new AuthClient(data.auth);
 * return { auth };
 *
 * // In components:
 * auth.signed_in  // reactive boolean
 * auth.name       // reactive string
 * await auth.signIn.email({ email, password })
 * await auth.signOut()
 * ```
 */
export class AuthClient<P extends string = string, E extends string = string> {
	// The raw session token is deliberately not kept here: the HttpOnly cookie carries it,
	// so script on the page (an XSS included) can't read it
	#session = $state<SessionToken<'auth'> | null>(null);
	#org_id = $state<string | null>(null);
	#preferences = $state<Record<string, unknown>>({});
	#org_state = $state<Record<string, unknown>>({});

	/** The current user session - decoded from the session token (null if not signed in) */
	get session() {
		return this.#session;
	}

	/**
	 * Global user preferences (from signed preferences cookie).
	 * Persists across signouts and is synced to the user DB for cross-device access.
	 */
	get preferences() {
		return this.#preferences;
	}

	/**
	 * Per-org state for the current org (from signed org state cookie).
	 * Cleared on signout. NOT synced to DB — intended for caching org data.
	 */
	get org_state() {
		return this.#org_state;
	}

	readonly signed_in = $derived(!!this.#session);
	readonly signed_out = $derived(!this.#session);

	/** The user's unique ID (null if not signed in) */
	readonly id = $derived(this.#session?.uid ?? null);

	/** The display name of the user */
	readonly name = $derived(this.#session?.name ?? null);

	/** The email address used to sign in the user */
	readonly email = $derived(this.#session?.email ?? null);

	/** Whether the user's email is verified or not */
	readonly verified = $derived(this.#session?.verified ?? false);

	/** The ID of the current organization the user is signed in to (null if not signed in or no org selected) */
	readonly org_id = $derived(this.#org_id);

	/** Information about the current organization the user is signed in to */
	readonly org = $derived.by(() => {
		if (!this.#session || !this.#org_id) return null;
		const org = this.#session.org[this.#org_id];
		if (!org) return null;
		return {
			id: this.#org_id,
			name: org.n,
			permissions: org.p,
			db: org.d,
			entitlements: org.e,
		};
	});

	/** The list of organizations the user currently belongs to */
	readonly orgs = $derived.by(() => {
		if (!this.#session) return [];
		return Object.entries(this.#session.org).map(([id, o]) => ({
			id,
			name: o.n,
			permissions: o.p,
			db: o.d,
			entitlements: o.e,
		}));
	});

	/** The list of org IDs that the user currently belongs to */
	readonly org_ids = $derived(this.orgs.map((o) => o.id));

	private base_path: string;
	private permissions: readonly P[];
	private entitlements: readonly E[];
	private refresh_threshold_ms: number;
	private refresh_timer: ReturnType<typeof setTimeout> | null = null;
	/** Bumped whenever the timer is stopped, so a retry from an older attempt can tell */
	private refresh_generation = 0;
	private fetchFn: typeof fetch;
	private onRefreshFailed?: (error: AuthClientError) => void;

	constructor(
		data?: AuthClientData,
		options?: {
			base_path?: string;
			/**
			 * Permission names for bitwise role encoding (same array passed to auth config).
			 * Required for `hasPermission()` to work. Array index = bit position.
			 */
			permissions?: readonly P[];
			/**
			 * Entitlement names for bitwise org-level feature encoding (same array passed to auth config).
			 * Required for `hasEntitlement()` to work. Array index = bit position.
			 */
			entitlements?: readonly E[];
			refresh_threshold_ms?: number;
			fetch?: typeof fetch;
			/**
			 * Called when the server refuses an auto-refresh (a 401 or 404: the session ended).
			 * Use to redirect to login; the refusal cleared the session cookie, so the next page
			 * load is signed out. A refresh that got no answer or any other error is retried
			 * instead, from 5 seconds doubling to 5 minutes, until it succeeds or is refused.
			 */
			onRefreshFailed?: (error: AuthClientError) => void;
		},
	) {
		this.#session = data?.session ?? null;
		this.#org_id = data?.org_id ?? null;
		this.#preferences = data?.preferences ?? {};
		this.#org_state = data?.org_state ?? {};
		this.base_path = options?.base_path ?? '/api/auth';
		this.permissions = options?.permissions ?? (data?.permissions as readonly P[]) ?? [];
		this.entitlements =
			options?.entitlements ?? (data?.entitlements as readonly E[]) ?? [];
		this.refresh_threshold_ms = options?.refresh_threshold_ms ?? 600_000;
		this.fetchFn = options?.fetch ?? fetch;
		this.onRefreshFailed = options?.onRefreshFailed;

		if (this.#session) this.startAutoRefresh();
	}

	/** Serializes state for SSR hydration (used by svelte's +layout files) */
	toJSON(): AuthClientData {
		return {
			session: this.#session,
			org_id: this.#org_id,
			preferences: this.#preferences,
			org_state: this.#org_state,
			permissions: this.permissions,
			entitlements: this.entitlements,
		};
	}

	/** Creates an AuthClient from serialized data (used by svelte's +layout files) */
	static from<const P extends string = string, const E extends string = string>(
		data: AuthClientData,
		options?: {
			base_path?: string;
			permissions?: readonly P[];
			entitlements?: readonly E[];
			onRefreshFailed?: (error: AuthClientError) => void;
		},
	): AuthClient<P, E> {
		return new AuthClient<P, E>(data, options);
	}

	/** Checks if the current org role includes the given permission */
	hasPermission(permission: P): boolean {
		if (!this.org) return false;
		const bit = this.permissions.indexOf(permission);
		if (bit === -1) return false;
		return (this.org.permissions & (1 << bit)) !== 0;
	}

	/** Checks if the current org has the given entitlement */
	hasEntitlement(entitlement: E): boolean {
		if (!this.org || this.org.entitlements == null) return false;
		const bit = this.entitlements.indexOf(entitlement);
		if (bit === -1) return false;
		return (this.org.entitlements & (1 << bit)) !== 0;
	}

	/**
	 * Merge updates into the user preferences. Set a value to null/undefined to remove it.
	 * Preferences persist across signouts and are synced to the user DB for cross-device access.
	 * - **Browser**: sends PATCH /preference to persist to both signed cookie and user DB.
	 * - **Server**: updates local state only (for SSR rendering). Use `locals.setPreferences()` to persist.
	 */
	async setPreferences(
		updates: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		if (typeof window === 'undefined') {
			const merged = { ...this.#preferences };
			for (const [key, value] of Object.entries(updates)) {
				if (value === undefined || value === null) {
					delete merged[key];
				} else {
					merged[key] = value;
				}
			}
			this.#preferences = merged;
			return this.#preferences;
		}
		const result = await this.patch<Record<string, unknown>>('/preference', updates);
		this.#preferences = result;
		return result;
	}

	/**
	 * Merge updates into an org's state. Set a value to null/undefined to remove it.
	 * Defaults to the current org if `org_id` is omitted.
	 * Org state is cleared on signout and NOT synced to DB — intended for caching org data.
	 * - **Browser**: sends PATCH /org/:id/state to persist the signed cookie.
	 * - **Server**: updates local state only (for SSR rendering). Use `locals.setOrgState()` to persist.
	 */
	async setOrgState(
		updates: Record<string, unknown>,
		org_id?: string,
	): Promise<Record<string, unknown>> {
		const target = org_id ?? this.#org_id;
		if (!target) {
			throw {
				code: 'unknown',
				message: 'No organization selected',
				status: 400,
			} satisfies AuthClientError;
		}
		if (typeof window === 'undefined') {
			if (target === this.#org_id) {
				const merged = { ...this.#org_state };
				for (const [key, value] of Object.entries(updates)) {
					if (value === undefined || value === null) {
						delete merged[key];
					} else {
						merged[key] = value;
					}
				}
				this.#org_state = merged;
			}
			return target === this.#org_id ? this.#org_state : {};
		}
		const result = await this.patch<Record<string, unknown>>(
			`/org/${target}/state`,
			updates,
		);
		if (target === this.#org_id) {
			this.#org_state = result;
		}
		return result;
	}

	readonly signIn = {
		email: async (data: {
			email: string;
			password: string;
		}): Promise<{
			decoded_jwt: SessionToken<'auth'>;
			org_id?: string;
		}> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
				org_id?: string;
			}>('/signin/email', data);
			this.#session = result.decoded_jwt;
			if (result.org_id) this.#org_id = result.org_id;
			this.startAutoRefresh();
			return result;
		},
		emailMagicLink: async (data: { email: string }): Promise<void> => {
			await this.post<void>('/signin/email/magic', data);
		},
		/**
		 * Sign in with the token from a sign-in email's link. The link opens the app's
		 * `email.link_paths['magic-link']` page; that page passes its `?token=` here.
		 */
		emailToken: async (data: {
			token: string;
			invitation_id?: string;
		}): Promise<{
			decoded_jwt: SessionToken<'auth'>;
			/** Sent only with an `invitation_id`; see `signUp.email` */
			invitation_redeemed?: boolean;
		}> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
				invitation_redeemed?: boolean;
			}>('/signin/email/verify', data);
			this.#session = result.decoded_jwt;
			this.startAutoRefresh();
			return result;
		},
		/**
		 * Sign in with the one-time code from a sign-in email (checked case-insensitively).
		 * Request the email first with `signIn.emailMagicLink()` — depending on the server's
		 * `email.link` / `email.code` config it contains a link, a code, or both.
		 */
		emailCode: async (data: {
			email: string;
			code: string;
			invitation_id?: string;
		}): Promise<{
			decoded_jwt: SessionToken<'auth'>;
			org_id?: string;
			/** Sent only with an `invitation_id`; see `signUp.email` */
			invitation_redeemed?: boolean;
		}> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
				org_id?: string;
				invitation_redeemed?: boolean;
			}>('/signin/email/code', data);
			this.#session = result.decoded_jwt;
			if (result.org_id) this.#org_id = result.org_id;
			this.startAutoRefresh();
			return result;
		},
		oauth: (vendor: string, options?: { redirect_to?: string }) => {
			const params = new URLSearchParams();
			if (options?.redirect_to) params.set('redirect', options.redirect_to);
			window.location.href = `${this.base_path}/signin/${vendor}?${params}`;
		},
		/**
		 * Links a provider account to the signed-in user, so it can sign in to this account
		 * too. Needs the same proof as adding a passkey: `current_password` when the session's
		 * sign-in has a password, otherwise a session from the last 24 hours. Pass
		 * `prompt: 'select_account'` to show the provider's account chooser. Navigates to the
		 * provider once the proof is accepted; rejects (`current_password_required`,
		 * `current_password_wrong`) without leaving the page.
		 */
		oauthConnect: async (
			vendor: string,
			options?: {
				current_password?: string;
				redirect_to?: string;
				prompt?: 'select_account' | 'consent' | 'login';
			},
		): Promise<void> => {
			const { url } = await this.post<{ url: string }>(`/signin/${vendor}/connect`, {
				current_password: options?.current_password,
				redirect: options?.redirect_to,
				prompt: options?.prompt,
			});
			window.location.href = url;
		},
		/**
		 * Sign in with a passkey. Fetches a challenge from the server, prompts the browser's
		 * passkey UI, and verifies the result — no email or password needed.
		 *
		 * Pass `autofill: true` to enable conditional UI instead of an immediate prompt:
		 * the promise stays pending until the user picks a passkey from the autofill
		 * suggestions of an `<input autocomplete="username webauthn">` field.
		 */
		passkey: async (options?: {
			invitation_id?: string;
			autofill?: boolean;
		}): Promise<{
			decoded_jwt: SessionToken<'auth'>;
			org_id?: string;
			/** Sent only with an `invitation_id`; see `signUp.email` */
			invitation_redeemed?: boolean;
		}> => {
			const optionsJSON = await this.post<PublicKeyCredentialRequestOptionsJSON>(
				'/signin/passkey/options',
				undefined,
			);
			const response = await startAuthentication({
				optionsJSON,
				useBrowserAutofill: options?.autofill,
			});
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
				org_id?: string;
				invitation_redeemed?: boolean;
			}>('/signin/passkey', { response, invitation_id: options?.invitation_id });
			this.#session = result.decoded_jwt;
			if (result.org_id) this.#org_id = result.org_id;
			this.startAutoRefresh();
			return result;
		},
	} as const;

	/** Passkey (WebAuthn) management for the signed-in user */
	readonly passkey = {
		/** Whether this browser supports passkeys */
		isSupported: (): boolean => browserSupportsWebAuthn(),
		/** Whether this browser supports passkey autofill (conditional UI) */
		isAutofillSupported: (): Promise<boolean> => browserSupportsWebAuthnAutofill(),
		/**
		 * Register a new passkey for the signed-in user. Fetches a challenge from the
		 * server, prompts the browser's passkey creation UI, and verifies the result.
		 * @param name - Optional label for the passkey (e.g. "MacBook Touch ID")
		 * @param current_password - Needed when the user signed in with a password (the error
		 * code says so: `current_password_required` / `current_password_wrong`). A sign-in
		 * without one needs a session from the last 24 hours instead.
		 */
		register: async (name?: string, current_password?: string): Promise<Passkey> => {
			const optionsJSON = await this.post<PublicKeyCredentialCreationOptionsJSON>(
				'/passkey/options',
				current_password ? { current_password } : {},
			);
			const response = await startRegistration({ optionsJSON });
			return this.post<Passkey>(
				'/passkey',
				current_password ? { response, name, current_password } : { response, name },
			);
		},
		/** List the passkeys registered to the signed-in user */
		list: async (): Promise<{ list: Passkey[]; count: number; hasMore: boolean }> => {
			return this.get('/passkey');
		},
		/** Rename a passkey */
		rename: async (id: string, name: string): Promise<Passkey> => {
			return this.patch(`/passkey/${encodeURIComponent(id)}`, { name });
		},
		/** Remove a passkey from the account (its sign-in method is revoked too) */
		remove: async (id: string): Promise<void> => {
			return this.delete(`/passkey/${encodeURIComponent(id)}`);
		},
	} as const;

	readonly signUp = {
		email: async (data: {
			name: string;
			email: string;
			password?: string;
			org_name?: string;
			invitation_id?: string;
		}): Promise<{
			decoded_jwt: SessionToken<'auth'>;
			/**
			 * Sent only with an `invitation_id`. `false` means the invitation was skipped
			 * (expired, used up, or bound to an address not yet verified): once the address
			 * is verified, call `POST /invitation/:id/accept` to join.
			 */
			invitation_redeemed?: boolean;
		}> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
				invitation_redeemed?: boolean;
			}>('/signup/email', data);
			this.#session = result.decoded_jwt;
			this.startAutoRefresh();
			return result;
		},
	} as const;

	readonly signOut = async (): Promise<void> => {
		await this.post<void>('/signout', undefined);
		this.#session = null;
		this.#org_id = null;
		// Preferences intentionally kept — they persist across signouts (e.g. dark mode)
		this.#org_state = {};
		this.stopAutoRefresh();
	};

	/** Fetch the current session from the server (includes user profile). */
	fetchSession = async (): Promise<{
		session: SessionToken<'auth'>;
		user: {
			id: string;
			name: string;
			email: string;
			verified: boolean;
		};
		org_id: string | null;
	}> => {
		return this.get('/session');
	};

	/** Refresh the JWT before expiry. Called automatically by the auto-refresh timer. */
	refreshSession = async (): Promise<{
		decoded_jwt: SessionToken<'auth'>;
		org_id?: string;
	}> => {
		const result = await this.post<{
			decoded_jwt: SessionToken<'auth'>;
			org_id?: string;
		}>('/session/refresh', undefined);
		this.#session = result.decoded_jwt;
		if (result.org_id) this.#org_id = result.org_id;
		this.startAutoRefresh();
		return result;
	};

	/** List all active sessions for the current user. */
	listSessions = async (options?: {
		offset?: number;
		limit?: number;
	}): Promise<{
		list: UserSession[];
		count: number;
		hasMore: boolean;
	}> => {
		const params = new URLSearchParams();
		if (options?.offset != null) params.set('offset', String(options.offset));
		if (options?.limit != null) params.set('limit', String(options.limit));
		const qs = params.toString();
		return this.get(`/session/list${qs ? `?${qs}` : ''}`);
	};

	/** Revoke a specific session (signs that session out). */
	revokeSession = async (session_id: string): Promise<void> => {
		return this.delete(`/session/${session_id}`);
	};

	readonly password = {
		reset: async (email: string): Promise<void> => {
			await this.post<void>('/password/reset', { email });
		},
		confirmReset: async (
			token: string,
			password: string,
		): Promise<{ decoded_jwt: SessionToken<'auth'> }> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
			}>('/password/reset/confirm', { token, password });
			this.#session = result.decoded_jwt;
			this.startAutoRefresh();
			return result;
		},
		/** `current_password` is required when this sign-in already has a password */
		change: async (
			password: string,
			current_password?: string,
		): Promise<{ decoded_jwt: SessionToken<'auth'> }> => {
			const result = await this.patch<{
				decoded_jwt: SessionToken<'auth'>;
			}>('/password', { password, current_password });
			this.#session = result.decoded_jwt;
			this.startAutoRefresh();
			return result;
		},
		checkStrength: async (password: string): Promise<{ strong: boolean }> => {
			return this.post('/password/check', { password });
		},
	} as const;

	/** Email verification and availability. Separate from the reactive `email` getter (which exposes the signed-in user's email). */
	readonly emailVerification = {
		request: async (): Promise<void> => {
			await this.post<void>('/email/verify', undefined);
		},
		/**
		 * Verify the signed-in user's email with the one-time code from the verification
		 * email (checked case-insensitively). Returns a fresh session with `verified: true`.
		 */
		confirmWithCode: async (
			code: string,
		): Promise<{ decoded_jwt: SessionToken<'auth'> }> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
			}>('/email/verify/code', { code });
			this.#session = result.decoded_jwt;
			this.startAutoRefresh();
			return result;
		},
		/**
		 * Verify an email with the token from a verification email's link. The link opens
		 * the app's `email.link_paths.verification` page; that page passes its `?token=` here.
		 * Returns a fresh session with `verified: true`.
		 */
		confirmWithToken: async (
			token: string,
		): Promise<{ decoded_jwt: SessionToken<'auth'> }> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
			}>('/email/verify/confirm', { token });
			this.#session = result.decoded_jwt;
			this.startAutoRefresh();
			return result;
		},
		checkAvailability: async (email: string): Promise<{ available: boolean }> => {
			const params = new URLSearchParams({ email });
			return this.get(`/email/check?${params}`);
		},
	} as const;

	readonly user = {
		get: async (): Promise<{
			id: string;
			name: string;
			image?: string;
			created_at: number;
		}> => {
			return this.get('/user');
		},
		update: async (data: {
			name?: string;
			/** The image URL, or null to remove it */
			image?: string | null;
		}): Promise<{
			id: string;
			name: string;
			image?: string;
			created_at: number;
		}> => {
			return this.patch('/user', data);
		},
		delete: async (): Promise<void> => {
			return this.delete('/user');
		},
		listSignInMethods: async (): Promise<{
			list: UserSignInMethod[];
			count: number;
			hasMore: boolean;
		}> => {
			return this.get('/user/signin-method');
		},
		removeSignInMethod: async (method_id: string): Promise<void> => {
			return this.delete(`/user/signin-method/${method_id}`);
		},
		/**
		 * Start adding another email address as a sign-in method. A one-time code is
		 * emailed to the new address; nothing changes until it comes back through
		 * `confirmEmailSignInMethod`. Calling again replaces the pending address.
		 * With `password`, the address signs in with that password once confirmed.
		 * `current_password` is needed when the user signed in with a password (error codes
		 * `current_password_required` / `current_password_wrong`); a sign-in without one needs
		 * a session from the last 24 hours instead.
		 */
		addEmailSignInMethod: async (
			email: string,
			password?: string,
			current_password?: string,
		): Promise<void> => {
			return this.post('/user/signin-method/email', {
				email,
				...(password ? { password } : {}),
				...(current_password ? { current_password } : {}),
			});
		},
		/** Finish adding an email: the code sent to it. Returns the new sign-in method. */
		confirmEmailSignInMethod: async (code: string): Promise<UserSignInMethod> => {
			return this.post('/user/signin-method/email/confirm', { code });
		},
	} as const;

	/** Create a new organization and switch to it. */
	createOrg = async (data: {
		name: string;
	}): Promise<{
		org_id: string;
		decoded_jwt: SessionToken<'auth'>;
	}> => {
		const result = await this.post<{
			org_id: string;
			decoded_jwt: SessionToken<'auth'>;
		}>('/org', data);
		this.#session = result.decoded_jwt;
		this.#org_id = result.org_id;
		this.startAutoRefresh();
		return result;
	};

	/** Switch the active organization. */
	switchOrg = async (
		org_id: string,
	): Promise<{
		decoded_jwt: SessionToken<'auth'>;
		org_id: string;
	}> => {
		const result = await this.post<{
			decoded_jwt: SessionToken<'auth'>;
			org_id: string;
		}>('/org/switch', { org_id });
		this.#session = result.decoded_jwt;
		this.#org_id = result.org_id;
		return result;
	};

	/**
	 * Update organization metadata (name, owner, etc).
	 * Renaming requires org admin permission (or ownership); changing `owner_id`
	 * requires being the current owner.
	 */
	updateOrg = async (
		org_id: string,
		data: { name?: string; owner_id?: string },
	): Promise<void> => {
		return this.patch(`/org/${org_id}`, data);
	};

	/**
	 * Transfer ownership of an organization to another user. Only the current owner can
	 * do this. The new owner is granted the org admin permission (and added to the org
	 * if they weren't a member); the previous owner keeps their existing permissions —
	 * demote or remove them afterwards with `updateOrgUserPermission()` if desired.
	 */
	transferOrgOwnership = async (org_id: string, new_owner_id: string): Promise<void> => {
		return this.updateOrg(org_id, { owner_id: new_owner_id });
	};

	/** Delete an organization. */
	deleteOrg = async (org_id: string): Promise<void> => {
		return this.delete(`/org/${org_id}`);
	};

	/** List users in an organization. */
	listOrgUsers = async (
		org_id: string,
	): Promise<{
		list: Array<{
			id: string;
			name: string;
			permission: number;
			image?: string;
		}>;
		count: number;
		hasMore: boolean;
	}> => {
		return this.get(`/org/${org_id}/user`);
	};

	/** Update a user's permission bitmask within an org. */
	updateOrgUserPermission = async (
		org_id: string,
		user_id: string,
		permission: number | string[],
	): Promise<void> => {
		return this.patch(`/org/${org_id}/user/${user_id}`, { permission });
	};

	/** Remove a user from an organization. */
	removeOrgUser = async (org_id: string, user_id: string): Promise<void> => {
		return this.delete(`/org/${org_id}/user/${user_id}`);
	};

	readonly invitation = {
		list: async (): Promise<{
			list: Array<Record<string, unknown>>;
			count: number;
			hasMore: boolean;
		}> => {
			return this.get('/invitation');
		},
		get: async (id: string): Promise<Record<string, unknown>> => {
			return this.get(`/invitation/${id}`);
		},
		create: async (data: {
			email?: string;
			permission: number;
			max_redemptions?: number;
			expires_at?: number;
		}): Promise<Record<string, unknown>> => {
			return this.post('/invitation', data);
		},
		update: async (
			id: string,
			data: { permission?: number; max_redemptions?: number },
		): Promise<Record<string, unknown>> => {
			return this.patch(`/invitation/${id}`, data);
		},
		delete: async (id: string): Promise<void> => {
			return this.delete(`/invitation/${id}`);
		},
		accept: async (
			id: string,
		): Promise<{
			decoded_jwt: SessionToken<'auth'>;
			org_id: string;
		}> => {
			const result = await this.post<{
				decoded_jwt: SessionToken<'auth'>;
				org_id: string;
			}>(`/invitation/${id}/accept`, undefined);
			this.#session = result.decoded_jwt;
			this.#org_id = result.org_id;
			return result;
		},
	} as const;

	readonly oauth = {
		/**
		 * Connects a provider account for its API (`capabilities`). One with the profile
		 * scope also signs in to this account, so this needs the same proof as
		 * `signIn.oauthConnect()`. Navigates to the provider once the proof is accepted.
		 */
		connect: async (
			vendor: string,
			options?: {
				redirect_to?: string;
				capabilities?: string[];
				current_password?: string;
			},
		): Promise<void> => {
			const { url } = await this.post<{ url: string }>(`/oauth/${vendor}/connect`, {
				current_password: options?.current_password,
				redirect: options?.redirect_to,
				capabilities: options?.capabilities,
			});
			window.location.href = url;
		},
		listAccounts: async (): Promise<{
			list: OauthAccount[];
			count: number;
			hasMore: boolean;
		}> => {
			return this.get('/oauth/account');
		},
		disconnectAccount: async (id: string): Promise<void> => {
			return this.delete(`/oauth/account/${id}`);
		},
	} as const;

	/** Auto-refresh session tokens when they are about to expire, to keep the user signed in without interruption. */
	private startAutoRefresh() {
		this.stopAutoRefresh();
		if (!this.#session) return;
		if (typeof setTimeout === 'undefined') return; // SSR guard
		const expires_at_ms = this.#session.exp * 1000;
		const refresh_at_ms = expires_at_ms - this.refresh_threshold_ms;
		const delay = Math.max(refresh_at_ms - Date.now(), 0);
		this.refresh_timer = setTimeout(
			() => this.runAutoRefresh(AUTO_REFRESH_RETRY_MIN_MS),
			delay,
		);
	}

	/**
	 * One auto-refresh attempt. A 401 or 404 is the server refusing the session, and goes to
	 * `onRefreshFailed`. A refresh that failed any other way (no answer, as when the laptop
	 * is offline, a 5xx, a 429 from a rate limit) says nothing about the session: it tries
	 * again after `retry_delay_ms`, doubling up to `AUTO_REFRESH_RETRY_MAX_MS`, so the
	 * cookie doesn't run out unrefreshed.
	 */
	private async runAutoRefresh(retry_delay_ms: number) {
		this.refresh_timer = null;
		const generation = this.refresh_generation;
		try {
			// Reschedules the normal timer when it succeeds
			await this.refreshSession();
		} catch (error) {
			const status = (error as Partial<AuthClientError> | undefined)?.status;
			if (status === 401 || status === 404) {
				this.onRefreshFailed?.(error as AuthClientError);
				return;
			}
			// Stopped or restarted while the request was out (destroy, sign-out, another
			// refresh): that call owns the timer now
			if (generation !== this.refresh_generation || !this.#session) return;
			this.refresh_timer = setTimeout(
				() =>
					this.runAutoRefresh(Math.min(retry_delay_ms * 2, AUTO_REFRESH_RETRY_MAX_MS)),
				retry_delay_ms,
			);
		}
	}

	private stopAutoRefresh() {
		this.refresh_generation++;
		if (this.refresh_timer) {
			clearTimeout(this.refresh_timer);
			this.refresh_timer = null;
		}
	}

	/** Stops auto-refresh timer. Call when the AuthClient is no longer needed. */
	destroy() {
		this.stopAutoRefresh();
	}

	// -- Internal fetch helpers --
	private async post<T>(path: string, body: unknown): Promise<T> {
		const res = await this.fetchFn(`${this.base_path}${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		return this.handleResponse<T>(res);
	}

	private async get<T>(path: string): Promise<T> {
		const res = await this.fetchFn(`${this.base_path}${path}`);
		return this.handleResponse<T>(res);
	}

	private async patch<T>(path: string, body: unknown): Promise<T> {
		const res = await this.fetchFn(`${this.base_path}${path}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		return this.handleResponse<T>(res);
	}

	private async delete<T = void>(path: string): Promise<T> {
		const res = await this.fetchFn(`${this.base_path}${path}`, {
			method: 'DELETE',
		});
		return this.handleResponse<T>(res);
	}

	private async handleResponse<T>(res: Response): Promise<T> {
		if (res.status === 204) return undefined as T;
		if (!res.ok) throw await this.parseError(res);
		return (await res.json()) as T;
	}

	private async parseError(res: Response): Promise<AuthClientError> {
		try {
			const body = (await res.json()) as Record<string, unknown>;
			const code = body.code as string | undefined;
			const detail = body.detail as string | undefined;
			const message = body.message as string | undefined;
			const status = body.status as number | undefined;
			return {
				code: (code as AuthErrorCode) ?? resolveErrorCode({ detail, message }),
				message: message ?? 'Unknown error',
				status: status ?? res.status,
				detail,
			};
		} catch {
			return {
				code: 'unknown',
				message: res.statusText,
				status: res.status,
			};
		}
	}
}

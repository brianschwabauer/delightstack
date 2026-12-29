import { DelightError, generateID, publicError, readJson } from '@delightstack/utilities';
import type { AuthEmailType, ResolvedAuthConfig } from './auth.config.js';
import type { AuthLocals, AuthServer } from './auth.handler.js';
import type { RequestEvent } from '@sveltejs/kit';
import type { UserSessionMeta } from '../types/index.js';
import { resolveErrorCode } from '../types/error.type.js';
import { encodePermissions, type PasskeyRelyingParty } from '../types/index.js';
import {
	parseEncodedPermission,
	parseEmailPasswordSignIn,
	parseEmailCodeSignIn,
	parseEmailSignUp,
	parseUpdateUser,
} from '../types/auth.type.js';
import {
	parsePasskeyRegistrationResponse,
	parsePasskeyAuthenticationResponse,
} from '../types/passkey.type.js';
import * as v from '../types/validate.js';
import { getOauthToken } from './oauth.helper.js';
import type { AuthOperationResult } from './auth.db.server.js';
import type { OauthToken } from '../types/index.js';
import { getOrgStateCookie, serializeOrgStateCookie } from '../sveltekit/cookies.js';
import { getSecretKey } from './jwt.server.js';

/** Sign an OAuth state payload with HMAC-SHA256 to prevent CSRF/tampering */
async function signOauthState(
	data: Record<string, unknown>,
	secret: string,
): Promise<string> {
	// UTF-8 first: `btoa` only takes Latin-1, and the redirect path can carry any text
	const json = String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data)));
	const payload = btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
	const key = await getSecretKey(secret);
	const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
	const sig_b64 = btoa(String.fromCharCode(...new Uint8Array(sig)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/g, '');
	return `${payload}.${sig_b64}`;
}

/** Verify and parse a signed OAuth state. Returns null if invalid/tampered. */
async function verifyOauthState(
	state: string,
	secret: string,
): Promise<Record<string, unknown> | null> {
	const dot = state.lastIndexOf('.');
	if (dot === -1) return null;
	const payload = state.slice(0, dot);
	const sig_b64 = state.slice(dot + 1);
	try {
		const key = await getSecretKey(secret);
		const sig = Uint8Array.from(
			atob(sig_b64.replace(/-/g, '+').replace(/_/g, '/')),
			(c) => c.charCodeAt(0),
		);
		const valid = await crypto.subtle.verify(
			'HMAC',
			key,
			sig,
			new TextEncoder().encode(payload),
		);
		if (!valid) return null;
		const binary = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
		const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return null;
	}
}

/**
 * The cookie that binds an OAuth flow to the browser that started it. The flow's signed
 * `state` carries the same nonce, so a callback URL started in someone else's browser
 * (and opened in this one) is rejected instead of signing in or linking here.
 */
const OAUTH_STATE_COOKIE = 'auth-oauth-state';
/** How long an OAuth flow has to come back to the callback, in seconds */
const OAUTH_STATE_MAX_AGE = 60 * 10;

/** The signed OAuth `state` payload */
interface OauthState {
	/** Matches the `auth-oauth-state` cookie of the browser that started the flow */
	nonce?: string;
	/** `connect` links the provider account to `uid`; `signin` never links to anyone */
	intent?: 'signin' | 'connect';
	/** The signed-in user who started a `connect` flow */
	uid?: string;
	redirect?: string;
	invitation_id?: string;
	signup?: { name?: string; org_name?: string };
	/** Started with `?signup=false`: only sign in to an account that exists */
	no_signup?: boolean;
	capabilities?: string[];
}

/** A random hex nonce for the OAuth state cookie */
function generateOauthNonce(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The Set-Cookie attributes for the OAuth state cookie. Path and Secure follow
 * `config.cookies` like every other auth cookie, so the flow works on a plain-http dev
 * origin. HttpOnly and SameSite=Lax are fixed: scripts never need the nonce, and the
 * provider's redirect back is a cross-site navigation that drops SameSite=Strict cookies.
 */
function oauthStateCookieAttributes(config: ResolvedAuthConfig, max_age: number): string {
	const parts = [`Path=${config.cookies.path}`, `Max-Age=${max_age}`, 'HttpOnly'];
	if (config.cookies.secure) parts.push('Secure');
	parts.push('SameSite=Lax');
	return parts.join('; ');
}

/** Redirects to the provider and sets the cookie that binds the flow to this browser */
function oauthStartRedirect(
	url: string,
	nonce: string,
	config: ResolvedAuthConfig,
): Response {
	const response = redirect(url);
	response.headers.append(
		'Set-Cookie',
		`${OAUTH_STATE_COOKIE}=${nonce}; ${oauthStateCookieAttributes(config, OAUTH_STATE_MAX_AGE)}`,
	);
	return response;
}

/**
 * Answers the provider URL as `{ url }` for the browser to navigate to, with the same
 * cookie `oauthStartRedirect` sets. For flows started with a POST (they need proof first)
 */
function oauthStartJson(
	url: string,
	nonce: string,
	config: ResolvedAuthConfig,
): Response {
	const response = json({ url });
	response.headers.append(
		'Set-Cookie',
		`${OAUTH_STATE_COOKIE}=${nonce}; ${oauthStateCookieAttributes(config, OAUTH_STATE_MAX_AGE)}`,
	);
	return response;
}

/**
 * The provider sent the person back without a code: they pressed Cancel
 * (`error=access_denied`), or it refused the request.
 */
function requireOauthCode(ctx: AuthRouteContext): string {
	const params = ctx.event.url.searchParams;
	const code = params.get('code');
	if (code) return code;
	if (params.get('error') === 'access_denied') {
		throw new DelightError({
			message: 'The sign-in was cancelled',
			status: 400,
			code: 'oauth/cancelled',
		});
	}
	throw new DelightError({
		message:
			params.get('error_description') ||
			params.get('error') ||
			'OAuth authorization code is required',
		status: 400,
		code: 'oauth/no_code',
	});
}

/**
 * Ends an OAuth callback. The callback is a page load, so an error answered as JSON is what
 * the person would be left looking at: with `config.oauth_error_redirect` set, a failure
 * goes to a page of the app instead. Clears the state cookie whatever the outcome.
 */
async function finishOauthCallback(
	response: Response,
	ctx: AuthRouteContext,
): Promise<Response> {
	const { oauth_error_redirect } = ctx.config;
	if (response.status < 400 || !oauth_error_redirect) {
		return clearOauthStateCookie(response, ctx.config);
	}
	const error = (await response.json()) as { code: string; message: string };
	// Only the signature is checked: a flow whose cookie ran out still says where it was
	// headed, and nothing here signs in or links anyone
	const state = (await verifyOauthState(
		ctx.event.url.searchParams.get('state') ?? '',
		ctx.config.secret,
	)) as OauthState | null;
	const url = oauth_error_redirect({
		vendor: ctx.event.params.vendor ?? '',
		code: error.code,
		message: error.message,
		status: response.status,
		intent: state?.intent ?? (ctx.locals.session ? 'connect' : 'signin'),
		redirect: safeRedirect(state?.redirect),
	});
	return clearOauthStateCookie(redirect(safeRedirect(url)), ctx.config);
}

/** Clears the OAuth state cookie on a callback response, whatever the outcome */
function clearOauthStateCookie(response: Response, config: ResolvedAuthConfig): Response {
	response.headers.append(
		'Set-Cookie',
		`${OAUTH_STATE_COOKIE}=; ${oauthStateCookieAttributes(config, 0)}`,
	);
	return response;
}

/**
 * Reads and checks the callback's `state`: it must be present, carry a valid signature,
 * and hold the nonce in this browser's state cookie. Throws a 400 otherwise.
 */
async function readOauthCallbackState(ctx: AuthRouteContext): Promise<OauthState> {
	const state_raw = ctx.event.url.searchParams.get('state');
	if (!state_raw) {
		throw new DelightError({
			message: 'OAuth state is required',
			status: 400,
			code: 'oauth/invalid_state',
		});
	}
	const verified = (await verifyOauthState(
		state_raw,
		ctx.config.secret,
	)) as OauthState | null;
	const cookie_nonce = ctx.event.cookies?.get(OAUTH_STATE_COOKIE);
	if (
		!verified ||
		typeof verified.nonce !== 'string' ||
		!cookie_nonce ||
		cookie_nonce !== verified.nonce
	) {
		throw new DelightError({
			message: 'Invalid OAuth state',
			status: 400,
			code: 'oauth/invalid_state',
		});
	}
	return verified;
}

/** Context passed to each auth route handler */
interface AuthRouteContext {
	event: RequestEvent;
	config: ResolvedAuthConfig;
	auth: AuthServer;
	locals: AuthLocals;
	meta: UserSessionMeta;
	/**
	 * Starts a session the route just created — sets the session cookie and restores the
	 * user's saved preferences. Routes that return JSON don't need this (the handler reads
	 * the `jwt` off the response body); routes that redirect must call it themselves.
	 */
	applySession: (jwt: string, decoded_jwt?: { uid?: string }) => Promise<void>;
}

type AuthRouteHandler = (ctx: AuthRouteContext) => Promise<Response>;

/** Wraps a route handler with error handling */
async function handleRoute(
	ctx: AuthRouteContext,
	fn: () => Promise<Response>,
): Promise<Response> {
	try {
		return await fn();
	} catch (error) {
		const thrown = DelightError.from(error);
		// A code the thrower set explicitly wins over one guessed from the message
		const code =
			thrown.code ?? resolveErrorCode({ detail: thrown.detail, message: thrown.message });
		const err = publicError(error, '@delightstack/auth');
		return json(
			{
				code,
				message: err.message,
				status: err.status,
				detail: err.detail,
				errors: err.errors.length ? err.errors : undefined,
			},
			err.status || 500,
		);
	}
}

function json(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

function noContent(): Response {
	return new Response(null, { status: 204 });
}

/**
 * Narrows a caller-supplied `?redirect=` to a same-site path. Anything that could send
 * the browser to another origin after signing in — an absolute URL, a protocol-relative
 * `//host`, or a backslash the browser normalizes into one — falls back to '/'.
 */
export function safeRedirect(path: string | null | undefined): string {
	if (!path || !path.startsWith('/')) return '/';
	// Browsers drop tabs and newlines from a URL (`/\t/evil` is `//evil`) and read a
	// backslash anywhere as a slash
	// eslint-disable-next-line no-control-regex
	if (/[\\\u0000-\u001f\u007f]/.test(path)) return '/';
	if (path.startsWith('//')) return '/';
	// Resolved the way a browser would, which also percent-encodes non-ASCII text so
	// the path can go in a Location header
	const base = 'https://same-site.invalid';
	try {
		const url = new URL(path, base);
		return url.origin === base ? url.pathname + url.search + url.hash : '/';
	} catch {
		return '/';
	}
}

function redirect(url: string): Response {
	return new Response(null, {
		status: 302,
		headers: { Location: url },
	});
}

/** Requires that the user is authenticated. Throws 401 if not. */
function requireAuth(locals: AuthLocals) {
	if (!locals.session || !locals.user) {
		throw new DelightError({ message: 'Authentication required', status: 401 });
	}
}

/** Requires that the user has an active org. Throws 400 if not. */
function requireOrg(locals: AuthLocals) {
	requireAuth(locals);
	if (!locals.org_id) {
		throw new DelightError({ message: 'Organization is required', status: 400 });
	}
}

/** Requires that the caller is a member of the given org (per their session token). Throws 403 if not. */
function requireOrgMember(ctx: AuthRouteContext, org_id: string) {
	requireAuth(ctx.locals);
	if (!ctx.locals.session!.org[org_id]) {
		throw new DelightError({
			message: 'You do not have access to this organization',
			status: 403,
		});
	}
}

/**
 * Whether the caller holds the org admin permission in the given org right now. Read from
 * the Durable Object, not the session token: removing or demoting a member doesn't touch
 * their token, so its org claim keeps granting admin until it expires.
 */
async function isOrgAdmin(ctx: AuthRouteContext, org_id: string): Promise<boolean> {
	const { list } = await ctx.auth.getUserPermissions(ctx.locals.session!.uid, org_id);
	return list.includes(ctx.config.org_admin_permission);
}

/** Requires that the caller is the owner of the given org. Throws 403 if not. Returns the org. */
async function requireOrgOwner(ctx: AuthRouteContext, org_id: string) {
	requireAuth(ctx.locals);
	const org = (await ctx.auth.getOrg(org_id)) as { owner_id: string };
	if (org.owner_id !== ctx.locals.session!.uid) {
		throw new DelightError({
			message: 'Only the organization owner can do this',
			status: 403,
		});
	}
	return org;
}

/**
 * Requires that the caller is an admin of the given org (has `org_admin_permission`)
 * or its owner, as the Durable Object has it now. Throws 403 if neither.
 */
async function requireOrgAdmin(ctx: AuthRouteContext, org_id: string) {
	requireAuth(ctx.locals);
	if (await isOrgAdmin(ctx, org_id)) return;
	// The owner may not carry the admin permission bit (or, right after
	// createOrg with a misconfigured org_admin_permission, any bits at all) —
	// ownership always grants admin.
	const org = (await ctx.auth.getOrg(org_id)) as { owner_id: string };
	if (org.owner_id !== ctx.locals.session!.uid) {
		throw new DelightError({
			message: 'You must be an organization admin to do this',
			status: 403,
		});
	}
}

/**
 * The link an email of `type` carries: the app's page for that type (`email.link_paths`)
 * with the token as `?token=`. Undefined when no page is set, or when `email.link` is off
 * (which only governs sign-in and verification emails: a reset email is nothing but its link).
 */
function emailLink(
	ctx: AuthRouteContext,
	type: AuthEmailType,
	token: string,
): string | undefined {
	const email = ctx.config.email;
	const path = email?.link_paths?.[type];
	if (!email || !path || (email.link === false && type !== 'password-reset')) {
		return undefined;
	}
	return `${email.base_url || ctx.event.url.origin}${path}?token=${token}`;
}

/**
 * Builds the default html/text email bodies for an email containing an action link
 * and/or a one-time code (depending on the `email.link` / `email.code` config flags).
 */
function emailBodies(
	action: string,
	link: string | undefined,
	code: string | undefined,
): { html: string; text: string } {
	const code_intro = link ? 'Or enter this code' : `Enter this code to ${action}`;
	const html = [
		link && `<a href="${link}">Click here to ${action}</a>`,
		code && `<p>${code_intro}: <strong>${code}</strong></p>`,
	]
		.filter(Boolean)
		.join('');
	const text = [
		link && `${action[0].toUpperCase()}${action.slice(1)} by visiting: ${link}`,
		code && `${code_intro}: ${code}`,
	]
		.filter(Boolean)
		.join('\n');
	return { html, text };
}

// ============================================
// Authentication Routes
// ============================================

const signInEmail: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = parseEmailPasswordSignIn(await readJson(ctx.event.request));
		const result = (await ctx.auth.signInWithEmail(
			body,
			ctx.meta,
		)) as AuthOperationResult;
		const is_new_user = result.type === 'signup';

		if (is_new_user && ctx.config.hooks?.onSignUp) {
			await ctx.config.hooks.onSignUp({
				auth: ctx.auth,
				result,
				method: 'email',
				meta: ctx.meta,
			});
		}
		if (ctx.config.hooks?.onSignIn) {
			await ctx.config.hooks.onSignIn({
				auth: ctx.auth,
				result,
				method: 'email',
				is_new_user,
				meta: ctx.meta,
			});
		}

		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			org_id: result.org_id,
			invitation_redeemed: result.invitation_redeemed,
		});
	});

const signInEmailMagic: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({ email: v.email() }),
			await readJson(ctx.event.request),
		);
		const email = ctx.config.email;
		const send_code = email?.code === true;
		// Checked before looking the address up, so a sign-in email with nothing to act on
		// fails the same way whether or not the account exists
		if (
			email?.sendEmail &&
			!send_code &&
			(email.link === false || !email.link_paths?.['magic-link'])
		) {
			throw new DelightError({
				message:
					'Auth config: sign-in emails would carry neither a code nor a link. Set ' +
					"email.code to true, or set email.link_paths['magic-link'] to the page of the " +
					"app that signs in from the link (for example '/signin/link') and leave " +
					'email.link on.',
				status: 500,
			});
		}
		const result = await ctx.auth.createEmailSignInToken(body.email, ctx.meta, {
			code: send_code,
		});

		// No account for that address: answer exactly as if the email went out
		if (result && ctx.config.email?.sendEmail) {
			const link = emailLink(ctx, 'magic-link', result.jwt);
			await ctx.config.email.sendEmail({
				to: body.email,
				link,
				code: result.code,
				subject: 'Sign in to your account',
				...emailBodies('sign in', link, result.code),
				type: 'magic-link',
			});
		}

		return noContent();
	});

const signInEmailCode: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = parseEmailCodeSignIn(await readJson(ctx.event.request));
		const result = (await ctx.auth.signInWithEmailCode(
			body,
			ctx.meta,
		)) as AuthOperationResult;

		if (ctx.config.hooks?.onSignIn) {
			await ctx.config.hooks.onSignIn({
				auth: ctx.auth,
				result,
				method: 'email-code',
				is_new_user: false,
				meta: ctx.meta,
			});
		}

		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			org_id: result.org_id,
			invitation_redeemed: result.invitation_redeemed,
		});
	});

/**
 * Redeems the token from a sign-in email's link. POST only: the link opens a page of
 * the app, which posts the token, so a mail scanner's GET prefetch can't use it up.
 */
const signInEmailVerify: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({ token: v.string({ min: 1 }), invitation_id: v.optional(v.string()) }),
			await readJson(ctx.event.request),
		);
		const result = (await ctx.auth.signInWithEmailToken(
			{ email_signin_token: body.token, invitation_id: body.invitation_id },
			ctx.meta,
		)) as AuthOperationResult;

		const is_new_user = result.type === 'signup';
		if (is_new_user && ctx.config.hooks?.onSignUp) {
			await ctx.config.hooks.onSignUp({
				auth: ctx.auth,
				result,
				method: 'magic-link',
				meta: ctx.meta,
			});
		}
		if (ctx.config.hooks?.onSignIn) {
			await ctx.config.hooks.onSignIn({
				auth: ctx.auth,
				result,
				method: 'magic-link',
				is_new_user,
				meta: ctx.meta,
			});
		}

		// The handler will set the cookie from the result
		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			invitation_redeemed: result.invitation_redeemed,
		});
	});

const signUpEmail: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = parseEmailSignUp(await readJson(ctx.event.request));
		const result = (await ctx.auth.signUpWithEmail(
			body,
			ctx.meta,
		)) as AuthOperationResult;

		if (ctx.config.hooks?.onSignUp) {
			await ctx.config.hooks.onSignUp({
				auth: ctx.auth,
				result,
				method: 'email',
				meta: ctx.meta,
			});
		}
		if (ctx.config.hooks?.onSignIn) {
			await ctx.config.hooks.onSignIn({
				auth: ctx.auth,
				result,
				method: 'email',
				is_new_user: true,
				meta: ctx.meta,
			});
		}

		if (ctx.config.email?.sendEmail) {
			const send_code = ctx.config.email.code === true;
			let verificationResult;
			try {
				verificationResult = await ctx.auth.createEmailVerificationToken(
					result.user_session_id,
					ctx.meta,
					{ code: send_code, signup: true },
				);
			} catch (error) {
				// Over the hourly email cap (the only 429 here) the account exists all the
				// same: skip the email and answer as a sign-up that sent one
				if (DelightError.from(error).status !== 429) throw error;
			}
			if (verificationResult) {
				const link = emailLink(ctx, 'verification', verificationResult.jwt);
				await ctx.config.email.sendEmail({
					to: body.email,
					link,
					code: verificationResult.code,
					subject: 'Verify your email',
					...emailBodies('verify your email', link, verificationResult.code),
					type: 'verification',
				});
			}
		}

		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			invitation_redeemed: result.invitation_redeemed,
		});
	});

/** The OpenID Connect `prompt` values the sign-in route passes through to the provider. */
const OAUTH_PROMPTS = new Set(['select_account', 'consent', 'login']);

/**
 * The config of a provider people can sign in with. A provider configured with
 * `sign_in: false` is only for connecting accounts, so it answers exactly like one
 * that isn't configured at all.
 */
function signInOauthConfig(ctx: AuthRouteContext, vendor: string) {
	const oauth_config = ctx.config.oauth?.[vendor];
	if (!oauth_config || oauth_config.sign_in === false)
		throw new DelightError({
			message: `Unknown OAuth provider: ${vendor}`,
			status: 404,
		});
	return oauth_config;
}

const signInOauth: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const vendor = ctx.event.params.vendor;
		if (!vendor)
			throw new DelightError({ message: 'OAuth vendor is required', status: 400 });

		const oauth_config = signInOauthConfig(ctx, vendor);

		const redirect_to = safeRedirect(ctx.event.url.searchParams.get('redirect'));
		const invitation_id = ctx.event.url.searchParams.get('invitation_id') || undefined;
		const signup_name = ctx.event.url.searchParams.get('name') || undefined;
		const signup_org_name = ctx.event.url.searchParams.get('org_name') || undefined;

		// Never links, signed in or not: a link is a way in that survives a password change,
		// so it goes through POST /signin/:vendor/connect, which asks for proof first
		const nonce = generateOauthNonce();
		const state = await signOauthState(
			{
				nonce,
				intent: 'signin',
				redirect: redirect_to,
				invitation_id,
				signup:
					signup_name || signup_org_name
						? { name: signup_name, org_name: signup_org_name }
						: undefined,
				no_signup: ctx.event.url.searchParams.get('signup') === 'false' || undefined,
			} satisfies OauthState,
			ctx.config.secret,
		);

		const callback_url = `${ctx.event.url.origin}${ctx.config.base_path}/signin/${vendor}/callback`;
		const scopes = oauth_config.scopes || [];

		const params = new URLSearchParams({
			client_id: oauth_config.client_id,
			redirect_uri: callback_url,
			response_type: 'code',
			scope: scopes.join(' '),
			state,
		});
		// `?prompt=select_account` (or consent/login) is handed to the provider, so someone
		// can pick which of their accounts to sign in with
		const prompt = ctx.event.url.searchParams.get('prompt');
		if (prompt && OAUTH_PROMPTS.has(prompt)) params.set('prompt', prompt);

		return oauthStartRedirect(
			`${oauth_config.authorization_url}?${params}`,
			nonce,
			ctx.config,
		);
	});

/**
 * Starts linking a provider account to the signed-in user (the "add another Google
 * account" flow). A linked account signs in on its own and survives a password change, so
 * it needs the same proof as adding a passkey. Answers the provider's URL to navigate to,
 * with the cookie that binds the flow to this browser; the callback links only for the
 * user who started it.
 */
const signInOauthConnect: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const vendor = ctx.event.params.vendor;
		if (!vendor)
			throw new DelightError({ message: 'OAuth vendor is required', status: 400 });
		const oauth_config = signInOauthConfig(ctx, vendor);
		const body = v.parse(
			v.object({
				current_password: v.optional(v.string()),
				redirect: v.optional(v.string()),
				prompt: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		await ctx.auth.checkSignInProof(ctx.locals.session!.jti, {
			current_password: body.current_password,
		});

		const nonce = generateOauthNonce();
		const state = await signOauthState(
			{
				nonce,
				intent: 'connect',
				uid: ctx.locals.session!.uid,
				redirect: safeRedirect(body.redirect),
			} satisfies OauthState,
			ctx.config.secret,
		);
		const callback_url = `${ctx.event.url.origin}${ctx.config.base_path}/signin/${vendor}/callback`;
		const params = new URLSearchParams({
			client_id: oauth_config.client_id,
			redirect_uri: callback_url,
			response_type: 'code',
			scope: (oauth_config.scopes || []).join(' '),
			state,
		});
		// Linking "another" Google account needs the account chooser
		// (`prompt: 'select_account'`), or Google quietly picks the account the browser is
		// already signed into, which is usually the linked one
		if (body.prompt && OAUTH_PROMPTS.has(body.prompt)) params.set('prompt', body.prompt);

		return oauthStartJson(
			`${oauth_config.authorization_url}?${params}`,
			nonce,
			ctx.config,
		);
	});

const signInOauthCallback: AuthRouteHandler = async (ctx) =>
	finishOauthCallback(await signInOauthCallbackRoute(ctx), ctx);

const signInOauthCallbackRoute: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const vendor = ctx.event.params.vendor;
		if (!vendor)
			throw new DelightError({ message: 'OAuth vendor is required', status: 400 });

		const oauth_config = signInOauthConfig(ctx, vendor);

		const code = requireOauthCode(ctx);

		// Checked before the code is exchanged: a callback this browser didn't start goes nowhere
		const state = await readOauthCallbackState(ctx);
		// A linking flow links only for the user who started it. Coming back to someone else
		// (or to nobody) it goes nowhere: taken as a sign-in instead, it would sign the
		// provider account in, or up, over whoever is signed in now
		let connect_user_id: string | undefined;
		if (state.intent === 'connect') {
			if (!state.uid || state.uid !== ctx.locals.user?.id) {
				throw new DelightError({
					message: 'Invalid OAuth state',
					status: 400,
					code: 'oauth/invalid_state',
				});
			}
			connect_user_id = state.uid;
		}

		const callback_url = `${ctx.event.url.origin}${ctx.config.base_path}/signin/${vendor}/callback`;

		const oauth_token = await getOauthToken(
			{
				client_id: oauth_config.client_id,
				client_secret: oauth_config.client_secret,
				access_token_url: oauth_config.access_token_url,
				authorization_url: oauth_config.authorization_url,
				user_info_url: oauth_config.user_info_url,
				environment: 'production',
			},
			{
				auth_code: code,
				redirect_url: callback_url,
				vendor,
			},
		);

		const result = (await ctx.auth.signInWithOauth(
			{ ...oauth_token, vendor, capabilities: [] },
			{
				invitation_id: state.invitation_id,
				connect_user_id,
				signup: !state.no_signup,
			},
			ctx.meta,
		)) as AuthOperationResult;

		const is_new_user = result.type === 'signup';
		const is_new_method = result.type === 'new-signin-method';
		if (is_new_user && ctx.config.hooks?.onSignUp) {
			await ctx.config.hooks.onSignUp({
				auth: ctx.auth,
				result,
				method: 'oauth',
				meta: ctx.meta,
			});
		}
		if (is_new_method && ctx.config.hooks?.onNewSignInMethod) {
			await ctx.config.hooks.onNewSignInMethod({
				auth: ctx.auth,
				result,
				vendor,
				meta: ctx.meta,
			});
		}
		if (ctx.config.hooks?.onSignIn) {
			await ctx.config.hooks.onSignIn({
				auth: ctx.auth,
				result,
				method: 'oauth',
				is_new_user,
				meta: ctx.meta,
			});
		}

		// This route redirects rather than returning the JWT as JSON, so it has to start
		// the session itself — otherwise the browser lands back on the app signed out
		if (result.jwt) await ctx.applySession(result.jwt, result.decoded_jwt);

		return redirect(safeRedirect(state.redirect));
	});

/**
 * Resolves the WebAuthn relying party info from the auth config, falling back to
 * values derived from the request URL (so passkeys work with zero configuration).
 */
function resolvePasskeyRp(ctx: AuthRouteContext): PasskeyRelyingParty {
	const passkeys = ctx.config.passkeys;
	return {
		rp_id: passkeys?.rp_id || ctx.event.url.hostname,
		rp_name: passkeys?.rp_name || ctx.config.issuer,
		origins: passkeys?.origins?.length ? passkeys.origins : [ctx.event.url.origin],
	};
}

const signInPasskeyOptions: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const options = await ctx.auth.createPasskeyAuthenticationOptions(
			resolvePasskeyRp(ctx),
			ctx.meta,
		);
		return json(options);
	});

const signInPasskey: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({
				response: parsePasskeyAuthenticationResponse.check,
				invitation_id: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		const result = (await ctx.auth.signInWithPasskey(
			body.response,
			{ invitation_id: body.invitation_id },
			resolvePasskeyRp(ctx),
			ctx.meta,
		)) as AuthOperationResult;

		if (ctx.config.hooks?.onSignIn) {
			await ctx.config.hooks.onSignIn({
				auth: ctx.auth,
				result,
				method: 'passkey',
				is_new_user: false,
				meta: ctx.meta,
			});
		}

		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			org_id: result.org_id,
			invitation_redeemed: result.invitation_redeemed,
		});
	});

const passkeyRegisterOptions: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		// A sign-in with a password proves it again before it can add a passkey
		const body = v.parse(
			v.object({ current_password: v.optional(v.string({ max: 256 })) }),
			await readJson(ctx.event.request),
		);
		const options = await ctx.auth.createPasskeyRegistrationOptions(
			ctx.locals.session!.jti,
			resolvePasskeyRp(ctx),
			ctx.meta,
			{ current_password: body.current_password },
		);
		return json(options);
	});

const passkeyRegisterVerify: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({
				response: parsePasskeyRegistrationResponse.check,
				name: v.optional(v.string({ trim: true, max: 100 })),
				current_password: v.optional(v.string({ max: 256 })),
			}),
			await readJson(ctx.event.request),
		);
		const passkey = await ctx.auth.verifyPasskeyRegistration(
			ctx.locals.session!.jti,
			body.response,
			resolvePasskeyRp(ctx),
			{ name: body.name, current_password: body.current_password },
			ctx.meta,
		);
		return json(passkey, 201);
	});

const passkeyList: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const result = await ctx.auth.listPasskeys(ctx.locals.session!.uid);
		return json(result);
	});

const passkeyUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id) throw new DelightError({ message: 'Passkey ID is required', status: 400 });
		const body = v.parse(
			v.object({ name: v.optional(v.string({ trim: true, max: 100 })) }),
			await readJson(ctx.event.request),
		);
		const passkey = await ctx.auth.updatePasskey(ctx.locals.session!.uid, id, body);
		return json(passkey);
	});

const passkeyDelete: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id) throw new DelightError({ message: 'Passkey ID is required', status: 400 });
		await ctx.auth.deletePasskey(ctx.locals.session!.uid, id);
		return noContent();
	});

const signOut: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		if (ctx.locals.session) {
			const session_id = ctx.locals.session.jti;
			await ctx.auth.revokeSession(session_id);
			if (ctx.config.hooks?.onSignOut) {
				await ctx.config.hooks.onSignOut({
					auth: ctx.auth,
					user_id: ctx.locals.session.uid,
					session_id,
				});
			}
		}
		return noContent();
	});

const signOutRedirect: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		if (ctx.locals.session) {
			const session_id = ctx.locals.session.jti;
			await ctx.auth.revokeSession(session_id);
			if (ctx.config.hooks?.onSignOut) {
				await ctx.config.hooks.onSignOut({
					auth: ctx.auth,
					user_id: ctx.locals.session.uid,
					session_id,
				});
			}
		}
		return redirect('/');
	});

// ============================================
// Session Routes
// ============================================

const sessionGet: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		return json({
			session: ctx.locals.session,
			user: ctx.locals.user,
			org_id: ctx.locals.org_id,
		});
	});

const sessionRefresh: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		// The handler never rotates before an auth route, so this is the request's one
		// rotation, from the token it carried (expired or not)
		const result = await ctx.auth.refreshSession(
			ctx.locals.session!.jti,
			ctx.meta,
			ctx.locals.jwt!,
		);
		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			org_id: ctx.locals.org_id,
		});
	});

const sessionList: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const params = ctx.event.url.searchParams;
		const offset = params.has('offset') ? parseInt(params.get('offset')!, 10) : undefined;
		const limit = params.has('limit') ? parseInt(params.get('limit')!, 10) : undefined;
		const result = await ctx.auth.listSessions(ctx.locals.session!.uid, {
			offset,
			limit,
		});
		return json(result);
	});

const sessionRevoke: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id) throw new DelightError({ message: 'Session ID is required', status: 400 });
		// Only the caller's own sessions: someone else's id answers 404
		await ctx.auth.revokeSession(id, ctx.locals.session!.uid);
		if (ctx.config.hooks?.onSignOut) {
			await ctx.config.hooks.onSignOut({
				auth: ctx.auth,
				user_id: ctx.locals.session!.uid,
				session_id: id,
			});
		}
		return noContent();
	});

// ============================================
// Password Routes
// ============================================

const passwordReset: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({ email: v.email() }),
			await readJson(ctx.event.request),
		);
		// Checked before looking the address up, so a missing page fails the same way
		// whether or not the account exists
		if (ctx.config.email && !ctx.config.email.link_paths?.['password-reset']) {
			throw new DelightError({
				message:
					"Auth config: email.link_paths['password-reset'] is not set, so a password " +
					'reset email would have no link. Set it to the page of the app that resets ' +
					"the password (for example '/reset-password').",
				status: 500,
			});
		}
		const result = await ctx.auth.createPasswordResetToken(body.email, ctx.meta);

		// No account for that address: answer exactly as if the email went out
		if (result && ctx.config.email?.sendEmail) {
			const link = emailLink(ctx, 'password-reset', result.jwt)!;
			await ctx.config.email.sendEmail({
				to: body.email,
				link,
				subject: 'Reset your password',
				html: `<a href="${link}">Click here to reset your password</a>`,
				text: `Reset your password by visiting: ${link}`,
				type: 'password-reset',
			});
		}

		return noContent();
	});

const passwordResetConfirm: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({ token: v.string(), password: v.string() }),
			await readJson(ctx.event.request),
		);
		const result = await ctx.auth.resetPassword(body.token, body.password, ctx.meta);

		if (ctx.config.hooks?.onPasswordReset) {
			await ctx.config.hooks.onPasswordReset({
				auth: ctx.auth,
				user_id: result.user_id,
				email: result.decoded_jwt.email,
			});
		}

		return json({ jwt: result.jwt, decoded_jwt: result.decoded_jwt });
	});

const passwordChange: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({
				password: v.string(),
				current_password: v.optional(v.string({ max: 256 })),
			}),
			await readJson(ctx.event.request),
		);
		const result = await ctx.auth.updateSignInMethodPassword(
			ctx.locals.session!.jti,
			body.password,
			{ current_password: body.current_password },
		);
		return json({ jwt: result.jwt, decoded_jwt: result.decoded_jwt });
	});

const passwordCheck: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({ password: v.string() }),
			await readJson(ctx.event.request),
		);
		await ctx.auth.checkPasswordStrength(body.password);
		return json({ strong: true });
	});

// ============================================
// Email Routes
// ============================================

const emailVerify: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const send_code = ctx.config.email?.code === true;
		const result = await ctx.auth.createEmailVerificationToken(
			ctx.locals.session!.jti,
			ctx.meta,
			{ code: send_code },
		);

		if (ctx.config.email?.sendEmail) {
			const link = emailLink(ctx, 'verification', result.jwt);
			await ctx.config.email.sendEmail({
				to: ctx.locals.user!.email,
				link,
				code: result.code,
				subject: 'Verify your email',
				...emailBodies('verify your email', link, result.code),
				type: 'verification',
			});
		}

		return noContent();
	});

const emailVerifyCode: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({ code: v.string({ trim: true, min: 1, max: 32 }) }),
			await readJson(ctx.event.request),
		);
		const result = await ctx.auth.verifyEmailWithCode(
			ctx.locals.session!.jti,
			body.code,
			ctx.meta,
		);

		if (ctx.config.hooks?.onEmailVerified) {
			await ctx.config.hooks.onEmailVerified({
				auth: ctx.auth,
				user_id: result.user_id,
				email: result.decoded_jwt.email,
			});
		}

		return json({ jwt: result.jwt, decoded_jwt: result.decoded_jwt });
	});

/**
 * Redeems the token from a verification email's link. POST only: the link opens a page
 * of the app, which posts the token, so a mail scanner's GET prefetch can't use it up.
 */
const emailVerifyConfirm: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({ token: v.string({ min: 1 }) }),
			await readJson(ctx.event.request),
		);
		const result = await ctx.auth.verifyEmail(body.token, ctx.meta);

		if (ctx.config.hooks?.onEmailVerified) {
			await ctx.config.hooks.onEmailVerified({
				auth: ctx.auth,
				user_id: result.user_id,
				email: result.decoded_jwt.email,
			});
		}

		return json({ jwt: result.jwt, decoded_jwt: result.decoded_jwt });
	});

const emailCheck: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const email = ctx.event.url.searchParams.get('email');
		if (!email) throw new DelightError({ message: 'Email is required', status: 400 });

		try {
			await ctx.auth.checkEmailAvailability({
				email,
				ip_address: ctx.meta.ip_address,
			});
			return json({ available: true });
		} catch (error) {
			const err = DelightError.from(error);
			if (err.message?.includes('already in use')) {
				return json({ available: false });
			}
			throw error;
		}
	});

// ============================================
// User Routes
// ============================================

const userGet: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const user = await ctx.auth.getUser(ctx.locals.session!.uid);
		return json(user);
	});

const userUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = parseUpdateUser(await readJson(ctx.event.request));
		const user = await ctx.auth.updateUser(ctx.locals.session!.uid, body);
		return json(user);
	});

const userDelete: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		await ctx.auth.markUserDeleted(ctx.locals.session!.uid);
		return noContent();
	});

const userSignInMethods: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const result = await ctx.auth.listSignInMethods(ctx.locals.session!.uid);
		return json(result);
	});

const userSignInMethodRevoke: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Sign-in method ID is required', status: 400 });
		// Removing the method this session signed in with would sign it out mid-request
		if (id === ctx.locals.session!.sub) {
			throw new DelightError({
				message: `You're signed in with this one. Sign in another way to remove it.`,
				status: 400,
				code: 'signin_method_in_use',
			});
		}
		// Only the caller's own methods: someone else's id answers 404
		await ctx.auth.revokeSignInMethod(id, ctx.locals.session!.uid);
		return noContent();
	});

const userSignInMethodAddEmail: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({
				email: v.email(),
				password: v.optional(v.string({ min: 1, max: 256 })),
				current_password: v.optional(v.string({ max: 256 })),
			}),
			await readJson(ctx.event.request),
		);
		const result = await ctx.auth.addEmailSignInMethod(
			ctx.locals.session!.jti,
			body.email,
			ctx.meta,
			body.password,
			body.current_password,
		);
		if (ctx.config.email?.sendEmail) {
			await ctx.config.email.sendEmail({
				to: result.email,
				code: result.code,
				subject: 'Confirm your email address',
				...emailBodies('add this email to your account', undefined, result.code),
				type: 'verification',
			});
		}
		return noContent();
	});

const userSignInMethodConfirmEmail: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({ code: v.string({ min: 1, max: 32 }) }),
			await readJson(ctx.event.request),
		);
		const method = await ctx.auth.confirmEmailSignInMethod(
			ctx.locals.session!.uid,
			body.code,
			ctx.meta,
		);
		return json(method);
	});

// ============================================
// Preferences & State Routes
// ============================================

const preferencesUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = await readJson(ctx.event.request);
		if (typeof body !== 'object' || body === null || Array.isArray(body)) {
			throw new DelightError({
				message: 'Request body must be a JSON object',
				status: 400,
			});
		}
		ctx.locals.setPreferences(body as Record<string, unknown>);
		return json(ctx.locals.preferences);
	});

/**
 * Org state keys the client-facing route never writes: `customer_id`, every `billing_*`
 * key, and whatever the app lists in `org_state_protected_keys`.
 */
function isProtectedOrgStateKey(config: ResolvedAuthConfig, key: string): boolean {
	if (key === 'customer_id' || key.startsWith('billing_')) return true;
	return config.org_state_protected_keys?.includes(key) ?? false;
}

const orgStateUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Organization ID is required', status: 400 });
		if (!ctx.locals.session!.org[id]) {
			throw new DelightError({
				message: 'You do not have access to this organization',
				status: 403,
			});
		}
		const body = await readJson(ctx.event.request);
		if (typeof body !== 'object' || body === null || Array.isArray(body)) {
			throw new DelightError({
				message: 'Request body must be a JSON object',
				status: 400,
			});
		}
		const updates = body as Record<string, unknown>;
		// The org state cookie is signed, so server code trusts what's in it (billing keeps
		// the org's customer and plans there). A member writing those keys could grant
		// themselves a plan, so only server code (`locals.setOrgState`) may set them
		const protected_key = Object.keys(updates).find((key) =>
			isProtectedOrgStateKey(ctx.config, key),
		);
		if (protected_key) {
			throw new DelightError({
				message: `The org state key "${protected_key}" can only be set by the server`,
				status: 403,
				code: 'org_state_key_protected',
			});
		}

		// If this is the current org, use the locals setter (handler will flush)
		if (id === ctx.locals.org_id) {
			ctx.locals.setOrgState(updates);
			return json(ctx.locals.org_state);
		}

		// Otherwise, read/merge/write directly for a different org
		const current = await getOrgStateCookie(
			ctx.event.cookies,
			ctx.config,
			ctx.config.secret,
			id,
		);
		for (const [key, value] of Object.entries(updates)) {
			if (value === undefined || value === null) {
				delete current[key];
			} else {
				current[key] = value;
			}
		}
		// This route answers with its own Response, which SvelteKit never adds
		// `event.cookies` writes to, so the cookie goes on the response by hand
		const response = json(current);
		response.headers.append(
			'Set-Cookie',
			await serializeOrgStateCookie(ctx.config, ctx.config.secret, id, current),
		);
		return response;
	});

// ============================================
// Organization Routes
// ============================================

const orgCreate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({ name: v.string({ max: 100 }) }),
			await readJson(ctx.event.request),
		);
		const org_id = generateID();
		await ctx.auth.createOrg({
			id: org_id,
			name: body.name,
			owner_id: ctx.locals.session!.uid,
			db_id: '',
			plan: 0,
			json: '{}',
		} as Parameters<AuthServer['createOrg']>[0]);

		// Refresh session to include new org
		const result = await ctx.auth.refreshSession(
			ctx.locals.session!.jti,
			ctx.meta,
			ctx.locals.jwt!,
		);

		if (ctx.config.hooks?.onOrgJoined) {
			await ctx.config.hooks.onOrgJoined({
				auth: ctx.auth,
				user_id: ctx.locals.session!.uid,
				org_id,
			});
		}

		return json(
			{
				org_id,
				jwt: result.jwt,
				decoded_jwt: result.decoded_jwt,
			},
			201,
		);
	});

const orgSwitch: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({ org_id: v.string() }),
			await readJson(ctx.event.request),
		);

		// Verify user has access to this org
		if (!ctx.locals.session!.org[body.org_id]) {
			throw new DelightError({
				message: 'You do not have access to this organization',
				status: 403,
			});
		}

		// Refresh session to get latest data
		const result = await ctx.auth.refreshSession(
			ctx.locals.session!.jti,
			ctx.meta,
			ctx.locals.jwt!,
		);

		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			org_id: body.org_id,
		});
	});

const orgUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Organization ID is required', status: 400 });
		const body = v.parse(
			v.object({
				name: v.optional(v.string({ max: 100 })),
				owner_id: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		const org = (await ctx.auth.getOrg(id)) as { owner_id: string };
		const is_transfer = body.owner_id !== undefined && body.owner_id !== org.owner_id;
		if (is_transfer) {
			// Only the current owner can transfer ownership
			if (org.owner_id !== ctx.locals.session!.uid) {
				throw new DelightError({
					message: 'Only the organization owner can transfer ownership',
					status: 403,
				});
			}
		} else if (org.owner_id !== ctx.locals.session!.uid && !(await isOrgAdmin(ctx, id))) {
			throw new DelightError({
				message: 'You must be an organization admin to do this',
				status: 403,
			});
		}
		await ctx.auth.updateOrg(id, body);
		return noContent();
	});

const orgDelete: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Organization ID is required', status: 400 });
		await requireOrgOwner(ctx, id);
		await ctx.auth.markOrgDeleted(id);
		return noContent();
	});

const orgListUsers: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Organization ID is required', status: 400 });
		requireOrgMember(ctx, id);
		const result = await ctx.auth.listOrgUsers(id);
		return json(result);
	});

const orgUpdateUserPermission: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const org_id = ctx.event.params.id;
		const user_id = ctx.event.params.user_id;
		if (!org_id)
			throw new DelightError({ message: 'Organization ID is required', status: 400 });
		if (!user_id) throw new DelightError({ message: 'User ID is required', status: 400 });
		await requireOrgAdmin(ctx, org_id);
		const body = v.parse(
			v.object({
				permission: v.union(parseEncodedPermission.check, v.array(v.string())),
			}),
			await readJson(ctx.event.request),
		);
		await ctx.auth.updateUserPermission(user_id, org_id, body.permission);
		if (ctx.config.hooks?.onOrgMemberChanged) {
			await ctx.config.hooks.onOrgMemberChanged({
				auth: ctx.auth,
				org_id,
				user_id,
				permission:
					typeof body.permission === 'number'
						? body.permission
						: encodePermissions(ctx.config.permissions, body.permission),
			});
		}
		return noContent();
	});

const orgRemoveUser: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const org_id = ctx.event.params.id;
		const user_id = ctx.event.params.user_id;
		if (!org_id)
			throw new DelightError({ message: 'Organization ID is required', status: 400 });
		if (!user_id) throw new DelightError({ message: 'User ID is required', status: 400 });
		// Members can always remove themselves (leave the org); removing others needs admin
		if (user_id === ctx.locals.session?.uid) {
			requireOrgMember(ctx, org_id);
		} else {
			await requireOrgAdmin(ctx, org_id);
		}
		await ctx.auth.updateUserPermission(user_id, org_id, 0);
		if (ctx.config.hooks?.onOrgMemberChanged) {
			await ctx.config.hooks.onOrgMemberChanged({
				auth: ctx.auth,
				org_id,
				user_id,
				permission: 0,
			});
		}
		return noContent();
	});

// ============================================
// Invitation Routes
// ============================================

const invitationList: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireOrg(ctx.locals);
		// Invitation ids are redeemable links, so only the people who manage them see them
		await requireOrgAdmin(ctx, ctx.locals.org_id!);
		const result = await ctx.auth.listInvitations(ctx.locals.org_id!);
		return json(result);
	});

const invitationGet: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Invitation ID is required', status: 400 });
		const invitation = await ctx.auth.getInvitationIfValid(id);
		return json(invitation);
	});

const invitationCreate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireOrg(ctx.locals);
		// Only admins may invite — otherwise any member could mint an
		// admin-level invitation and escalate through a second account.
		await requireOrgAdmin(ctx, ctx.locals.org_id!);
		const body = v.parse(
			v.object({
				email: v.optional(v.email()),
				permission: parseEncodedPermission.check,
				max_redemptions: v.optional(v.number()),
				expires_at: v.optional(v.number()),
			}),
			await readJson(ctx.event.request),
		);
		const invitation = await ctx.auth.createInvitation({
			org_id: ctx.locals.org_id!,
			user_id: ctx.locals.session!.uid,
			email: body.email,
			permission: body.permission,
			max_redemptions: body.max_redemptions ?? -1,
			expires_at: body.expires_at ?? 0,
		});
		return json(invitation, 201);
	});

/**
 * Invitation ids are caller-supplied, and updateInvitation/deleteInvitation
 * are unscoped primary-key operations — without this check any signed-in
 * user could escalate or destroy another org's invitations.
 */
async function requireInvitationInOrg(ctx: AuthRouteContext, id: string) {
	const invitation = (await ctx.auth.getInvitation(id)) as { org_id?: string } | null;
	if (!invitation || invitation.org_id !== ctx.locals.org_id) {
		throw new DelightError({
			message: 'Invitation does not belong to this organization',
			status: 403,
		});
	}
}

const invitationUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireOrg(ctx.locals);
		await requireOrgAdmin(ctx, ctx.locals.org_id!);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Invitation ID is required', status: 400 });
		await requireInvitationInOrg(ctx, id);
		const body = v.parse(
			v.object({
				permission: v.optional(parseEncodedPermission.check),
				max_redemptions: v.optional(v.number()),
			}),
			await readJson(ctx.event.request),
		);
		const invitation = await ctx.auth.updateInvitation(id, body);
		return json(invitation);
	});

const invitationDelete: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireOrg(ctx.locals);
		await requireOrgAdmin(ctx, ctx.locals.org_id!);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Invitation ID is required', status: 400 });
		await requireInvitationInOrg(ctx, id);
		await ctx.auth.deleteInvitation(id);
		return noContent();
	});

const invitationAccept: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Invitation ID is required', status: 400 });

		await ctx.auth.acceptInvitation(id, ctx.locals.session!.uid);

		// Refresh session to include new org
		const result = await ctx.auth.refreshSession(
			ctx.locals.session!.jti,
			ctx.meta,
			ctx.locals.jwt!,
		);
		const invitation = await ctx.auth.getInvitation(id);

		if (ctx.config.hooks?.onOrgJoined) {
			await ctx.config.hooks.onOrgJoined({
				auth: ctx.auth,
				user_id: ctx.locals.session!.uid,
				org_id: invitation.org_id,
			});
		}

		return json({
			jwt: result.jwt,
			decoded_jwt: result.decoded_jwt,
			org_id: invitation.org_id,
		});
	});

// ============================================
// OAuth Account Linking Routes
// ============================================

/**
 * Starts connecting a provider account for its API (`capabilities`). A stored account with
 * the profile scope also signs its owner in (see `signInWithOauth`), so it needs the same
 * proof as linking one: answers the provider's URL to navigate to, like
 * `POST /signin/:vendor/connect`.
 */
const oauthConnect: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const vendor = ctx.event.params.vendor;
		if (!vendor)
			throw new DelightError({ message: 'OAuth vendor is required', status: 400 });

		const oauth_config = ctx.config.oauth?.[vendor];
		if (!oauth_config)
			throw new DelightError({
				message: `Unknown OAuth provider: ${vendor}`,
				status: 400,
			});

		const body = v.parse(
			v.object({
				current_password: v.optional(v.string()),
				redirect: v.optional(v.string()),
				capabilities: v.optional(v.array(v.string())),
			}),
			await readJson(ctx.event.request),
		);
		await ctx.auth.checkSignInProof(ctx.locals.session!.jti, {
			current_password: body.current_password,
		});
		const redirect_to = safeRedirect(body.redirect);
		const capabilities = body.capabilities || [];

		const nonce = generateOauthNonce();
		const state = await signOauthState(
			{
				nonce,
				intent: 'connect',
				uid: ctx.locals.session!.uid,
				redirect: redirect_to,
				capabilities,
			} satisfies OauthState,
			ctx.config.secret,
		);

		const callback_url = `${ctx.event.url.origin}${ctx.config.base_path}/oauth/${vendor}/callback`;
		const scopes = oauth_config.scopes || [];

		const params = new URLSearchParams({
			client_id: oauth_config.client_id,
			redirect_uri: callback_url,
			response_type: 'code',
			scope: scopes.join(' '),
			state,
		});

		return oauthStartJson(
			`${oauth_config.authorization_url}?${params}`,
			nonce,
			ctx.config,
		);
	});

const oauthConnectCallback: AuthRouteHandler = async (ctx) =>
	finishOauthCallback(await oauthConnectCallbackRoute(ctx), ctx);

const oauthConnectCallbackRoute: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const vendor = ctx.event.params.vendor;
		if (!vendor)
			throw new DelightError({ message: 'OAuth vendor is required', status: 400 });

		const oauth_config = ctx.config.oauth?.[vendor];
		if (!oauth_config)
			throw new DelightError({
				message: `Unknown OAuth provider: ${vendor}`,
				status: 400,
			});

		const code = requireOauthCode(ctx);

		// Checked before the code is exchanged: the account only links to the user who
		// started this flow, in the browser it was started in
		const state = await readOauthCallbackState(ctx);
		if (state.intent !== 'connect' || state.uid !== ctx.locals.session!.uid) {
			throw new DelightError({
				message: 'Invalid OAuth state',
				status: 400,
				code: 'oauth/invalid_state',
			});
		}

		const callback_url = `${ctx.event.url.origin}${ctx.config.base_path}/oauth/${vendor}/callback`;

		const oauth_token = await getOauthToken(
			{
				client_id: oauth_config.client_id,
				client_secret: oauth_config.client_secret,
				access_token_url: oauth_config.access_token_url,
				authorization_url: oauth_config.authorization_url,
				user_info_url: oauth_config.user_info_url,
				environment: 'production',
			},
			{
				auth_code: code,
				redirect_url: callback_url,
				vendor,
			},
		);

		await ctx.auth.connectOauthAccount(
			{ ...oauth_token, vendor, capabilities: state.capabilities || [] },
			ctx.locals.session!.uid,
		);

		return redirect(safeRedirect(state.redirect));
	});

const oauthListAccounts: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		requireOrg(ctx.locals);
		const result = await ctx.auth.listOauthAccounts(
			ctx.locals.session!.uid,
			ctx.locals.org_id!,
		);
		return json(result);
	});

const oauthDisconnectAccount: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'OAuth account ID is required', status: 400 });
		const token = (await ctx.auth.getOauthToken(id)) as OauthToken;
		// Only an account the caller was granted: anyone else's answers 404
		await ctx.auth.disconnectOauthAccount(token, ctx.locals.session!.uid);
		return noContent();
	});

// ============================================
// OAuth Application / Provider Routes
// ============================================

const oauthAppList: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const result = await ctx.auth.listOauthApplications(ctx.locals.session!.uid);
		return json(result);
	});

const oauthAppCreate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const body = v.parse(
			v.object({
				name: v.string(),
				logo: v.optional(v.string()),
				url: v.optional(v.string()),
				description: v.optional(v.string()),
				privacy_policy_url: v.optional(v.string()),
				terms_of_service_url: v.optional(v.string()),
				redirect_urls: v.optional(v.array(v.string())),
				default_redirect_url: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		const app = await ctx.auth.createOauthApplication({
			...body,
			user_id: ctx.locals.session!.uid,
		});
		return json(app, 201);
	});

const oauthAppGet: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Application ID is required', status: 400 });
		// Only the application's admins: anyone else's id answers 404
		const app = await ctx.auth.getOauthApplication(id, ctx.locals.session!.uid);
		return json(app);
	});

const oauthAppUpdate: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Application ID is required', status: 400 });
		const body = v.parse(
			v.object({
				name: v.optional(v.string()),
				logo: v.optional(v.string()),
				url: v.optional(v.string()),
				description: v.optional(v.string()),
				privacy_policy_url: v.optional(v.string()),
				terms_of_service_url: v.optional(v.string()),
				redirect_urls: v.optional(v.array(v.string())),
				default_redirect_url: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		const app = await ctx.auth.updateOauthApplication(id, body, ctx.locals.session!.uid);
		return json(app);
	});

const oauthAppDelete: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Application ID is required', status: 400 });
		await ctx.auth.deleteOauthApplication(id, ctx.locals.session!.uid);
		return noContent();
	});

const oauthAppCreateSecret: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Application ID is required', status: 400 });
		const result = await ctx.auth.createOauthApplicationSecret(
			id,
			ctx.locals.session!.uid,
		);
		return json(result, 201);
	});

const oauthAppDeleteSecret: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const app_id = ctx.event.params.id;
		const secret_id = ctx.event.params.secret_id;
		if (!app_id)
			throw new DelightError({ message: 'Application ID is required', status: 400 });
		if (!secret_id)
			throw new DelightError({ message: 'Secret ID is required', status: 400 });
		await ctx.auth.deleteOauthApplicationSecret(
			app_id,
			secret_id,
			ctx.locals.session!.uid,
		);
		return noContent();
	});

const oauthAppRevoke: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const id = ctx.event.params.id;
		if (!id)
			throw new DelightError({ message: 'Application ID is required', status: 400 });
		requireOrg(ctx.locals);
		await ctx.auth.revokeAuthorizedOauthApplication(id, ctx.locals.org_id!);
		return noContent();
	});

const oauthAuthorizeGet: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		const client_id = ctx.event.url.searchParams.get('client_id');
		if (!client_id)
			throw new DelightError({ message: 'client_id is required', status: 400 });
		const app = await ctx.auth.getOauthApplication(client_id);
		return json({
			// The consent screen is for anyone signing in, not the app's admins, so the
			// list of client secrets stays with GET /oauth/application/:id
			application: { ...app, client_secrets: [] },
			user: ctx.locals.user,
		});
	});

const oauthAuthorizePost: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		requireAuth(ctx.locals);
		requireOrg(ctx.locals);
		const body = v.parse(
			v.object({
				client_id: v.string(),
				redirect_uri: v.optional(v.string()),
				scope: v.optional(v.string()),
				state: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		const result = await ctx.auth.createOauthApplicationAuthorizationCode(
			body.client_id,
			{
				user_id: ctx.locals.session!.uid,
				org_id: ctx.locals.org_id!,
				redirect_uri: body.redirect_uri || '',
			},
		);
		return json(result);
	});

const oauthTokenExchange: AuthRouteHandler = (ctx) =>
	handleRoute(ctx, async () => {
		const body = v.parse(
			v.object({
				grant_type: v.string(),
				code: v.optional(v.string()),
				client_id: v.string(),
				client_secret: v.string(),
				redirect_uri: v.optional(v.string()),
				refresh_token: v.optional(v.string()),
			}),
			await readJson(ctx.event.request),
		);
		// Authenticate the client before redeeming the grant — an intercepted auth
		// code or refresh token must be useless without the client's secret
		await ctx.auth.verifyOauthApplicationSecret(body.client_id, body.client_secret);
		const result = await ctx.auth.createOauthApplicationToken({
			client_id: body.client_id,
			auth_code: body.code,
			refresh_token: body.refresh_token,
		});
		return json(result);
	});

// ============================================
// Route Map
// ============================================

interface RouteMatch {
	handler: AuthRouteHandler;
	params: Record<string, string>;
}

interface RouteDefinition {
	method: string;
	pattern: RegExp;
	param_names: string[];
	handler: AuthRouteHandler;
}

function defineRoute(
	method: string,
	path: string,
	handler: AuthRouteHandler,
): RouteDefinition {
	const param_names: string[] = [];
	const pattern_str = path.replace(/:(\w+)/g, (_match, name) => {
		param_names.push(name);
		return '([^/]+)';
	});
	return {
		method,
		pattern: new RegExp(`^${pattern_str}$`),
		param_names,
		handler,
	};
}

const ROUTES: RouteDefinition[] = [
	// Authentication
	defineRoute('POST', '/signin/email', signInEmail),
	defineRoute('POST', '/signin/email/magic', signInEmailMagic),
	defineRoute('POST', '/signin/email/code', signInEmailCode),
	defineRoute('POST', '/signin/email/verify', signInEmailVerify),
	defineRoute('POST', '/signin/passkey/options', signInPasskeyOptions),
	defineRoute('POST', '/signin/passkey', signInPasskey),
	defineRoute('POST', '/signup/email', signUpEmail),
	defineRoute('GET', '/signin/:vendor/callback', signInOauthCallback),
	defineRoute('GET', '/signin/:vendor', signInOauth),
	defineRoute('POST', '/signin/:vendor/connect', signInOauthConnect),
	defineRoute('POST', '/signout', signOut),
	defineRoute('GET', '/signout', signOutRedirect),

	// Passkeys (WebAuthn)
	defineRoute('POST', '/passkey/options', passkeyRegisterOptions),
	defineRoute('POST', '/passkey', passkeyRegisterVerify),
	defineRoute('GET', '/passkey', passkeyList),
	defineRoute('PATCH', '/passkey/:id', passkeyUpdate),
	defineRoute('DELETE', '/passkey/:id', passkeyDelete),

	// Session
	defineRoute('GET', '/session', sessionGet),
	defineRoute('POST', '/session/refresh', sessionRefresh),
	defineRoute('GET', '/session/list', sessionList),
	defineRoute('DELETE', '/session/:id', sessionRevoke),

	// Password
	defineRoute('POST', '/password/reset', passwordReset),
	defineRoute('POST', '/password/reset/confirm', passwordResetConfirm),
	defineRoute('PATCH', '/password', passwordChange),
	defineRoute('POST', '/password/check', passwordCheck),

	// Email
	defineRoute('POST', '/email/verify', emailVerify),
	defineRoute('POST', '/email/verify/code', emailVerifyCode),
	defineRoute('POST', '/email/verify/confirm', emailVerifyConfirm),
	defineRoute('GET', '/email/check', emailCheck),

	// User
	defineRoute('GET', '/user', userGet),
	defineRoute('PATCH', '/user', userUpdate),
	defineRoute('DELETE', '/user', userDelete),
	defineRoute('GET', '/user/signin-method', userSignInMethods),
	defineRoute('POST', '/user/signin-method/email', userSignInMethodAddEmail),
	defineRoute('POST', '/user/signin-method/email/confirm', userSignInMethodConfirmEmail),
	defineRoute('DELETE', '/user/signin-method/:id', userSignInMethodRevoke),

	// Preferences
	defineRoute('PATCH', '/preference', preferencesUpdate),

	// Organization
	defineRoute('POST', '/org', orgCreate),
	defineRoute('POST', '/org/switch', orgSwitch),
	defineRoute('PATCH', '/org/:id', orgUpdate),
	defineRoute('DELETE', '/org/:id', orgDelete),
	defineRoute('GET', '/org/:id/user', orgListUsers),
	defineRoute('PATCH', '/org/:id/user/:user_id', orgUpdateUserPermission),
	defineRoute('DELETE', '/org/:id/user/:user_id', orgRemoveUser),
	defineRoute('PATCH', '/org/:id/state', orgStateUpdate),

	// Invitation
	defineRoute('GET', '/invitation', invitationList),
	defineRoute('POST', '/invitation', invitationCreate),
	defineRoute('GET', '/invitation/:id', invitationGet),
	defineRoute('PATCH', '/invitation/:id', invitationUpdate),
	defineRoute('DELETE', '/invitation/:id', invitationDelete),
	defineRoute('POST', '/invitation/:id/accept', invitationAccept),

	// OAuth Account Linking (static routes before :vendor catch-all)
	defineRoute('GET', '/oauth/account', oauthListAccounts),
	defineRoute('DELETE', '/oauth/account/:id', oauthDisconnectAccount),

	// OAuth Application / Provider (static routes before :vendor catch-all)
	defineRoute('GET', '/oauth/authorize', oauthAuthorizeGet),
	defineRoute('POST', '/oauth/authorize', oauthAuthorizePost),
	defineRoute('POST', '/oauth/token', oauthTokenExchange),
	defineRoute('GET', '/oauth/application', oauthAppList),
	defineRoute('POST', '/oauth/application', oauthAppCreate),
	defineRoute('GET', '/oauth/application/:id', oauthAppGet),
	defineRoute('PATCH', '/oauth/application/:id', oauthAppUpdate),
	defineRoute('DELETE', '/oauth/application/:id', oauthAppDelete),
	defineRoute('POST', '/oauth/application/:id/secret', oauthAppCreateSecret),
	defineRoute('DELETE', '/oauth/application/:id/secret/:secret_id', oauthAppDeleteSecret),
	defineRoute('POST', '/oauth/application/:id/revoke', oauthAppRevoke),

	// OAuth :vendor catch-all (MUST be after all static /oauth/* routes)
	defineRoute('GET', '/oauth/:vendor/callback', oauthConnectCallback),
	defineRoute('POST', '/oauth/:vendor/connect', oauthConnect),
];

/** Matches an incoming request to a route handler */
export function matchRoute(method: string, path: string): RouteMatch | null {
	for (const route of ROUTES) {
		if (route.method !== method) continue;
		const match = path.match(route.pattern);
		if (!match) continue;
		const params: Record<string, string> = {};
		route.param_names.forEach((name, i) => {
			params[name] = match[i + 1];
		});
		return { handler: route.handler, params };
	}
	return null;
}

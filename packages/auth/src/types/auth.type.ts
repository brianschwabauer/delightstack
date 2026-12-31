import type { Meta } from './meta.type.js';
import {
	email,
	nullable,
	number,
	object,
	optional,
	string,
	validator,
} from './validate.js';

/** A bitwise encoded permission that the user has */
export type EncodedPermission = number;
export const parseEncodedPermission = validator<EncodedPermission>(
	number({ int: true, min: 0 }),
);

/**
 * Encodes the given permission names into a bitwise integer for storing in the database.
 * The array index of each permission name is its bit position.
 *
 * @param permissions - The full list of permission names (array index = bit position). Append-only: never reorder or remove entries.
 * @param values - The permission names to encode (must be entries from `permissions`)
 */
export function encodePermissions<const T extends readonly string[]>(
	permissions: T,
	values: T[number][],
): EncodedPermission {
	let encoded = 0;
	for (const value of values) {
		const bit = permissions.indexOf(value);
		if (bit !== -1) encoded |= 1 << bit;
	}
	return encoded;
}

/**
 * Decodes a bitwise integer into the permission names it represents.
 * The array index of each permission name is its bit position.
 *
 * @param permissions - The full list of permission names (array index = bit position)
 * @param encoded - The bitwise integer to decode
 */
export function decodePermissions<const T extends readonly string[]>(
	permissions: T,
	encoded: EncodedPermission,
): T[number][] {
	const result: T[number][] = [];
	for (let i = 0; i < permissions.length; i++) {
		if (encoded & (1 << i)) result.push(permissions[i]);
	}
	return result;
}

/** Generic fields added to each JWT */
interface GenericSessionToken {
	/** The 'issuer' of the token */
	iss: string;
	/** The ID of the user's auth method used to sign in */
	sub: string;
	/** The user's ID */
	uid: string;
	/** A unique identifier for the token (can be saved to user_session to revoke the token later) */
	jti: string;
	/** The time the token was issued (in epoch seconds) */
	iat: number;
	/** The time the token expires (in epoch seconds) */
	exp: number;
}

/** A session token that can be used to reset a user's password */
export interface PasswordResetToken extends GenericSessionToken {
	/** The type of token */
	typ: 'password_reset';
}

/** A session token that can be used to verify a user's email */
export interface EmailVerificationToken extends GenericSessionToken {
	/** The type of token */
	typ: 'email_verification';
}

/** A session token that can be used as a "magic link" so the user can sign in via a link sent to their email */
export interface EmailSignInToken extends GenericSessionToken {
	/** The type of token */
	typ: 'email_signin';
}

/** A session token that can be used to verify a user's email */
export interface OauthAuthorizationToken extends GenericSessionToken {
	/** The type of token */
	typ: 'oauth_authorize';
	/** The org_id that will be authorized to use this oauth account */
	org_id?: string;
	/** The list of oauth scopes being requested  */
	scopes?: string[];
	/** The list of capabilities being requested  */
	capabilities?: string[];
	/** The redirect URL (or path) that the user will be redirected to after signing in */
	redirect?: string;
	/** The info that will be used to sign up the user with a new account */
	signup?: {
		/** The name of the user */
		name?: string;
		/** The name of the organization */
		org_name?: string;
		/** The ID of the subscription plan that the user will be signed up to */
		org_subscription_plan_id?: string;
		/** The ID of the invitation the user has accepted and thus will join the organization attached to the invitation */
		invitation_id?: string;
	};
}

/** The main session token for the user's session auth */
export interface AuthSessionToken extends GenericSessionToken {
	/** The type of token. @default auth */
	typ: 'auth';
	/** The name of the user signed in */
	name: string;
	/** The email of the user signed in */
	email: string;
	/**
	 * The user's profile image (`user.image`), so apps can draw an avatar without
	 * a lookup. Absent when the user has none. Changing the image only reaches
	 * this claim when the session is next issued or refreshed.
	 */
	image?: string;
	/** Whether the user's email has been verified */
	verified: boolean;
	/** The record of orgs the user is a part of and their role/permissions */
	org: Record<
		string,
		{
			/** Permissions — bitwise encoded permission the user has in the organization */
			p: EncodedPermission;
			/** Database — the ID of the durable object. Encoded here for fast retrieval */
			d?: string;
			/** Entitlements — bitwise encoded entitlements the organization has */
			e?: EncodedPermission;
			/** Name — the name of the organization */
			n: string;
		}
	>;
}

/**
 * The session token for 3rd party oauth apps (like Zapier).
 * The 'uid' is the user ID of the user that authorized the oauth app.
 * The 'sub' is the ID of the organization that this oauth application has access to.
 */
export interface OauthApplicationSessionToken extends GenericSessionToken {
	/** The type of token. @default auth */
	typ: 'oauth_application';
	/** Permissions — bitwise encoded permissions this token has */
	p: EncodedPermission;
}

/** Every kind of session token */
type AnySessionToken =
	| PasswordResetToken
	| EmailVerificationToken
	| EmailSignInToken
	| AuthSessionToken
	| OauthAuthorizationToken
	| OauthApplicationSessionToken;

/** A JWT session token used to authenticate a user */
export type SessionToken<Type = AnySessionToken['typ']> = AnySessionToken & { typ: Type };

/** The data needed on signin via email and password */
export interface EmailPasswordSignIn {
	/** The email of the account */
	email: string;
	/** The password of the account */
	password: string;
	/** The ID of the invitation the user was sent (to join an organization) */
	invitation_id?: string;
}
export const parseEmailPasswordSignIn = validator<EmailPasswordSignIn>(
	object({
		email: email({ lowercase: true }),
		password: string(),
		invitation_id: optional(string()),
	}),
);

/** The data needed on signin via email magic link */
export interface EmailLinkSignIn {
	/** The JWT extracted from the query params of the link sent to the user's email */
	email_signin_token: string;
	/** The ID of the invitation the user was sent (to join an organization) */
	invitation_id?: string;
}
export const parseEmailLinkSignIn = validator<EmailLinkSignIn>(
	object({
		email_signin_token: string(),
		invitation_id: optional(string()),
	}),
);

/** The data needed on signin via a one-time code sent to the user's email */
export interface EmailCodeSignIn {
	/** The email of the account */
	email: string;
	/** The one-time code from the sign-in email. Checked case-insensitively */
	code: string;
	/** The ID of the invitation the user was sent (to join an organization) */
	invitation_id?: string;
}
export const parseEmailCodeSignIn = validator<EmailCodeSignIn>(
	object({
		email: email({ lowercase: true }),
		code: string({ trim: true, lowercase: true, min: 1, max: 32 }),
		invitation_id: optional(string()),
	}),
);

/** The data needed on signup */
export interface EmailSignUp {
	/** The name of the person signing up */
	name: string;
	/** The email of the account */
	email: string;
	/** The url to the user's profile image */
	image?: string;
	/** The password of the account. This isn't required if using "magic link" signins */
	password?: string;
	/**
	 * The name of the organization that will be created on signup.
	 * This is required for creating a new organization, but not allowed if 'invitation_id' is provided.
	 */
	org_name?: string;
	/** The plan ID of the subscription the organization that will be subscribed to on signup */
	org_subscription_plan_id?: string;
	/** The ID of the invitation the user was sent (to join an organization) */
	invitation_id?: string;
}
export const parseEmailSignUp = validator<EmailSignUp>(
	object({
		name: string({ max: 100 }),
		email: email({ lowercase: true }),
		image: optional(string()),
		password: optional(string()),
		org_name: optional(string()),
		org_subscription_plan_id: optional(string()),
		invitation_id: optional(string()),
	}),
);

/** A person with a login that can belong to one or many organizations */
export interface User extends Meta {
	name: string;
	image?: string;
	/** The timestamp when the organization started to be deleted */
	deleted_at?: number;
}

/** The fields in a user that can be updated. `image: null` (or '') removes the image */
export interface UpdateUser {
	name?: string;
	image?: string | null;
}
export const parseUpdateUser = validator<UpdateUser>(
	object({
		name: optional(string({ max: 100 })),
		image: optional(nullable(string())),
	}),
);

/** Additional metadata information attached to every request from a user */
export interface UserSessionMeta {
	ip_address?: string;
	city?: string;
	country?: string;
	latitude?: string;
	longitude?: string;
	region?: string;
	timezone?: string;
	user_agent?: string;
	/** Read from the user agent, like 'Safari' */
	browser?: string;
	/** Read from the user agent, like 'macOS' */
	os?: string;
	/** Read from the user agent, on phones and tablets only, like 'iPhone' or 'Android tablet' */
	device?: string;
}

/** A record of session data for a signed in user */
export interface UserSession extends UserSessionMeta {
	id: string;
	/** The oauth vendor used to sign in (like 'google') */
	vendor?: string;
	/** The email address used to sign in to this session */
	email?: string;
	/** The epoch timestamp when the session token expires */
	expires_at: number;
	/** The epoch timestamp (in ms) when the user's auth was checked (e.g. when the user signed in) */
	created_at: number;
	/** The epoch timestamp (in ms) when the user's auth was last updated (e.g. when the user signed in or the token was refreshed) */
	updated_at: number;
}

/** A method a user used to sign in */
export interface UserSignInMethod extends Meta {
	/** The email used to sign in (or the email from the oauth vendor) */
	email?: string;
	/** The vendor of the oauth account this sign in method used to sign in */
	vendor?: string;
	/** The ID of the oauth account this sign in method used to sign in */
	vendor_id?: string;
	/** Whether the sign in method has a password associated with it */
	has_password: boolean;
	/** The epoch timestamp (in ms) when the sign in method's jwt was last refreshed */
	refreshed_at?: number;
	/** The epoch timestamp (in ms) when the email was verified. Oauth vendor accounts are always verified */
	verified_at?: number;
}

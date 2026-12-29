import { array, object, oneOf, optional, string, validator } from './validate.js';

/** A passkey (WebAuthn credential) registered to a user account */
export interface Passkey {
	/** The credential ID (base64url) — unique identifier of the passkey */
	id: string;
	/** The ID of the user_auth sign-in method backing this passkey */
	user_auth_id: string;
	/** A user-provided label for the passkey (e.g. "MacBook Touch ID") */
	name?: string;
	/** Whether the credential is synced across devices ('multiDevice') or bound to one ('singleDevice') */
	device_type?: 'singleDevice' | 'multiDevice';
	/** Whether the credential is backed up (e.g. synced to iCloud Keychain / Google Password Manager) */
	backed_up: boolean;
	/** The transports the authenticator supports (e.g. 'internal', 'hybrid', 'usb') */
	transports?: string[];
	/** The epoch timestamp (in ms) when the passkey was last used to sign in */
	last_used_at?: number;
	/** The epoch timestamp (in ms) when the passkey was created */
	created_at: number;
	/** The epoch timestamp (in ms) when the passkey was last updated */
	updated_at: number;
}

/**
 * The JSON-serialized WebAuthn registration response produced by the browser
 * (`navigator.credentials.create()` via `@simplewebauthn/browser`'s `startRegistration()`).
 * Validated loosely here (unknown keys are kept) — full cryptographic verification happens on the server.
 */
export interface PasskeyRegistrationResponse {
	id: string;
	rawId: string;
	type: 'public-key';
	response: {
		clientDataJSON: string;
		attestationObject: string;
		transports?: string[];
		[key: string]: unknown;
	};
	clientExtensionResults: { [key: string]: unknown };
	authenticatorAttachment?: string;
	[key: string]: unknown;
}
export const parsePasskeyRegistrationResponse = validator<PasskeyRegistrationResponse>(
	object(
		{
			id: string(),
			rawId: string(),
			type: oneOf(['public-key']),
			response: object(
				{
					clientDataJSON: string(),
					attestationObject: string(),
					transports: optional(array(string())),
				},
				{ unknown_keys: 'keep' },
			),
			clientExtensionResults: object({}, { unknown_keys: 'keep' }),
			authenticatorAttachment: optional(string()),
		},
		{ unknown_keys: 'keep' },
	),
);

/**
 * The JSON-serialized WebAuthn authentication response produced by the browser
 * (`navigator.credentials.get()` via `@simplewebauthn/browser`'s `startAuthentication()`).
 * Validated loosely here (unknown keys are kept) — full cryptographic verification happens on the server.
 */
export interface PasskeyAuthenticationResponse {
	id: string;
	rawId: string;
	type: 'public-key';
	response: {
		clientDataJSON: string;
		authenticatorData: string;
		signature: string;
		userHandle?: string;
		[key: string]: unknown;
	};
	clientExtensionResults: { [key: string]: unknown };
	authenticatorAttachment?: string;
	[key: string]: unknown;
}
export const parsePasskeyAuthenticationResponse =
	validator<PasskeyAuthenticationResponse>(
		object(
			{
				id: string(),
				rawId: string(),
				type: oneOf(['public-key']),
				response: object(
					{
						clientDataJSON: string(),
						authenticatorData: string(),
						signature: string(),
						userHandle: optional(string()),
					},
					{ unknown_keys: 'keep' },
				),
				clientExtensionResults: object({}, { unknown_keys: 'keep' }),
				authenticatorAttachment: optional(string()),
			},
			{ unknown_keys: 'keep' },
		),
	);

/** The relying party info the server needs to generate & verify WebAuthn ceremonies */
export interface PasskeyRelyingParty {
	/** The relying party ID — the domain passkeys are bound to (e.g. 'example.com') */
	rp_id: string;
	/** The human-readable app name shown in the browser's passkey prompt */
	rp_name: string;
	/** The web origins allowed to complete WebAuthn ceremonies (e.g. 'https://example.com') */
	origins: string[];
}

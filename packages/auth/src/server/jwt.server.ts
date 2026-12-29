import { SessionToken } from '../types/index.js';
import { DelightError, generateID } from '@delightstack/utilities';

/** Tolerance for clock drift between token issuer and verifier when checking exp/iat/nbf */
export const JWT_CLOCK_SKEW_MS = 1000 * 60;

/**
 * Generates & signs a jwt with the given claims
 * To generate a new secret key, use the following code:
 * let key = await crypto.subtle.generateKey({name: 'HMAC', hash: {name: 'SHA-256'}}, true, ['sign', 'verify']);
 * let arrayBuffer = await crypto.subtle.exportKey('raw', key);
 * let uint8 = new Uint8Array(arrayBuffer);
 * let hex = Array.from(uint8)
 *		.map(byte => byte.toString(16).padStart(2, '0'))
 *		.join('')
 * Now save the jwk in the env variable
 * More information can be found here: https://github.com/diafygi/webcrypto-examples#hmac
 */
export async function generateJwt<Type = SessionToken['typ']>(
	secret: string, // jwt key secret in hex format
	claims: Partial<SessionToken> & Record<string, unknown>,
) {
	const iat = claims.iat || Math.floor(new Date().getTime() / 1000);
	const kid = Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(secret))),
	)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
		.slice(0, 10);

	const header = {
		alg: 'HS256',
		typ: 'JWT',
		kid, // Calculated by taking the first 10 characters of the SHA-1 hash of the JWT_KEY_SECRET
	};
	const payload = {
		...claims,
		iss: claims.iss,
		jti: claims.jti || generateID(),
		typ: claims.typ || 'auth',
		iat,
		exp: claims.exp || iat + 3600,
	} as SessionToken<Type>;

	// Import the key from the env variable
	const key = await getSecretKey(secret);

	// Encode the header & payload in JWT format to create the JWT signature
	const encoded = [header, payload].map((val) => base64urlEncodeJson(val)).join('.');

	// Converted the header/payload into a buffer
	const binstr = encodeURIComponent(encoded).replace(/%([0-9A-F]{2})/g, (match, p1) => {
		return String.fromCharCode(parseInt(p1, 16));
	});
	const buffer = new TextEncoder().encode(binstr);

	// Sign the header/payload buffer with the created web crypto key
	const signature = await crypto.subtle.sign({ name: 'HMAC' }, key, buffer).catch(() => {
		throw new DelightError({ message: 'Error signing JWT', status: 500 });
	});

	// Format the signature in the JWT signature format (encoded base64 with period separators)
	let encodedSignature = '';
	new Uint8Array(signature).forEach((code) => {
		encodedSignature += String.fromCharCode(code);
	});
	encodedSignature = btoa(encodedSignature)
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+/g, '');
	const token = `${encoded}.${encodedSignature}`;
	return { jwt: token, decoded_jwt: payload, jwt_id: payload.jti };
}

/** Verifies the validity of the given session JWT. @throws if invalid. @returns the decoded jwt */
export async function decodeJwt<Type = SessionToken['typ']>(
	secret: string,
	jwt: string,
): Promise<SessionToken<Type>> {
	if (!jwt) throw new DelightError({ message: 'JWT not provided', status: 400 });

	let parts: string[],
		header: Record<string, unknown>,
		payload: Record<string, unknown>,
		signature: string;
	try {
		parts = jwt.split('.');
		header = base64urlDecodeJson(parts[0]);
		payload = base64urlDecodeJson(parts[1]);
		signature = atob(parts[2].replace(/_/g, '/').replace(/-/g, '+'));
	} catch {
		throw new DelightError({ message: 'Invalid auth token format', status: 400 });
	}

	// Only HS256 is ever issued by generateJwt(); accepting any other algorithm
	// (or trusting the header to pick one) opens algorithm-confusion attacks
	if (header?.alg !== 'HS256') {
		throw new DelightError({
			message: 'Invalid auth token. Unsupported algorithm',
			status: 401,
		});
	}

	// Check if the key id matches the key in the env variable
	const key_id = Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(secret))),
	)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
		.slice(0, 10);
	if (String(header.kid) !== key_id) {
		throw new DelightError({
			message: 'Invalid auth token. Key ID does not match',
			status: 401,
		});
	}

	// Check if the signature matches the private key
	const signatureArray = new Uint8Array(
		Array.from(signature).map((c) => c.charCodeAt(0)),
	);
	const encoder = new TextEncoder();
	const data = encoder.encode([parts[0], parts[1]].join('.'));
	// Import the key from the env variable
	const key = await getSecretKey(secret);
	const verified = await crypto.subtle
		.verify({ hash: 'SHA-256', name: 'HMAC' }, key, signatureArray, data)
		.catch(() => {
			throw new DelightError({ message: 'Error verifying jwt signature', status: 500 });
		});
	if (!verified) {
		throw new DelightError({
			message: 'Invalid auth token. Signature is invalid',
			status: 401,
		});
	}

	// Check the expiration, not-before & issued date of the token. This MUST come
	// after signature verification: the `auth/expired` error triggers the session
	// refresh path, which trusts the token's `jti` — an unverified token must
	// never be able to reach it
	const expiryDate = (Number(payload?.exp) || 0) * 1000;
	const issuedDate = (Number(payload?.iat) || 0) * 1000;
	const notBeforeDate = (Number(payload?.nbf) || 0) * 1000;
	const currentDate = Date.now();
	if (
		expiryDate <= currentDate - JWT_CLOCK_SKEW_MS ||
		issuedDate > currentDate + JWT_CLOCK_SKEW_MS
	) {
		throw new DelightError({
			message: 'Auth token expired',
			status: 401,
			detail: 'auth/expired',
		});
	}
	if (notBeforeDate > currentDate + JWT_CLOCK_SKEW_MS) {
		throw new DelightError({
			message: 'Auth token not yet valid',
			status: 401,
			detail: 'auth/not_yet_valid',
		});
	}

	// The signature checked out, so the payload is the claims generateJwt() signed
	return payload as unknown as SessionToken<Type>;
}

/** Extracts the refresh token id from the raw jwt without validating the jwt's signature & expiry */
export function extractJwtRefreshToken(jwt: string) {
	let jti: string | undefined;
	try {
		const parts = jwt.split('.');
		const payload = base64urlDecodeJson(parts[1]);
		jti = payload?.jti as string | undefined;
	} catch {
		throw new DelightError({ message: 'Invalid auth token format', status: 400 });
	}
	if (!jti) throw new DelightError({ message: 'Invalid auth token format', status: 400 });
	return jti;
}

/** Creates the crypto key from the hex-encoded secret for HMAC-SHA256 operations */
export async function getSecretKey(secret: string) {
	// Convert the hex key to a Uint8Array for use in the web crypto API
	const keyBytes = new Uint8Array(secret.length / 2);
	for (let i = 0; i < secret.length; i += 2) {
		keyBytes[i / 2] = parseInt(secret.substr(i, 2), 16);
	}

	// Import the key from the env variable
	try {
		const key = await crypto.subtle.importKey(
			'raw',
			keyBytes,
			{ name: 'HMAC', hash: { name: 'SHA-256' } },
			false,
			['sign', 'verify'],
		);
		return key;
	} catch {
		throw new DelightError({ message: 'Error importing private key', status: 500 });
	}
}

/**
 * JSON → UTF-8 → base64url. `btoa` alone only takes Latin-1, so a name like
 * "Łucja" or an emoji in the claims would throw.
 */
function base64urlEncodeJson(value: unknown) {
	const bytes = new TextEncoder().encode(JSON.stringify(value));
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+/g, '');
}

/**
 * base64url → bytes → JSON. Decodes as UTF-8, falling back to Latin-1 for
 * tokens minted before claims were UTF-8 encoded (those used raw `btoa`).
 */
function base64urlDecodeJson(segment: string): Record<string, unknown> {
	const binary = atob(segment.replace(/_/g, '/').replace(/-/g, '+'));
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	let text: string;
	try {
		text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		text = binary;
	}
	return JSON.parse(text) as Record<string, unknown>;
}

/** Returns whether the given query value should be treated as true */
export const isQueryTruthy = (query: string | boolean | null | undefined): boolean => {
	return query === '' || query === '1' || query === 'true' || query === true;
};

/** Returns whether the given query value should be treated as false */
export const isQueryFalsey = (query: string | boolean | null | undefined): boolean => {
	return query === '0' || query === 'false' || query === false;
};

/**
 * Returns the parsed version of the given URL. An explicit scheme (`http://`,
 * `https://`, `ws://`...) is kept; a bare host like `example.com/path` is
 * treated as https.
 */
export function parseUrl(url: string): URL | undefined {
	try {
		const input = (url || '').trim();
		const formatted = /^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`;
		return new URL(formatted);
	} catch {
		return;
	}
}

/**
 * Given a stardard string, this will encode it into a websafe base64 string
 * A websafe base64 string uses '_' instead of '/' and '-' instead of '+'
 * The string is encoded as UTF-8 first, so any Unicode text is accepted.
 */
export function encodeWebsafeBase64(val: string): string {
	const formatted = typeof val === 'string' ? val : '';
	const bytes = new TextEncoder().encode(formatted);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\//g, '_').replace(/\+/g, '-');
}

/**
 * Given a websafe base64 string, this will decode it into the stardard string
 * A websafe base64 string uses '_' instead of '/' and '-' instead of '+'
 * The decoded bytes are read as UTF-8, matching `encodeWebsafeBase64`. Bytes that
 * aren't valid UTF-8 (binary data, or Latin-1 text encoded by earlier versions)
 * come back as a binary string, one character per byte.
 */
export function decodeWebsafeBase64(val: string): string {
	const formatted = typeof val === 'string' ? val : '';
	const binary = atob(formatted.replace(/_/g, '/').replace(/-/g, '+'));
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	try {
		// ignoreBOM keeps a leading U+FEFF that was part of the encoded text
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return binary;
	}
}

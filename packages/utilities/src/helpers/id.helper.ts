import { DelightError } from './error.helper.js';

interface GenerateIdOptions {
	/** The length of the ID @default 20 */
	length?: number;

	/** The string of characters to choose from when creating the ID */
	chars?: string;

	/** Whether the ID should exclude vowel characters @default false */
	excludeVowels?: boolean;

	/** Whether the ID should exclude ambigious characters (like 1/l) @default false */
	excludeAmbigiousChars?: boolean;
}

/**
 * Returns `count` characters picked uniformly from `chars` with a cryptographically
 * secure random source. Values that would make `value % chars.length` favour the
 * first characters are discarded and redrawn (rejection sampling).
 */
function randomChars(chars: string, count: number): string {
	const size = chars.length;
	if (!size || count <= 0) return '';
	const small = size <= 256;
	const range = small ? 256 : 2 ** 32;
	// The largest multiple of `size` that fits in the range; anything at or above it is biased
	const limit = range - (range % size);
	let result = '';
	while (result.length < count) {
		// Over-draw a little so a rejected value rarely costs another call, but
		// stay within getRandomValues' 65,536-byte limit per call
		const draw = Math.min(count - result.length + 8, 16_384);
		const values = small ? new Uint8Array(draw) : new Uint32Array(draw);
		try {
			crypto.getRandomValues(values);
		} catch {
			// Cloudflare Workers refuse to generate secure random values outside a
			// request (module scope, a class field of a module-level singleton).
			// Nothing secret is minted there, so a plain random value is enough to
			// keep such an ID from taking the whole Worker down at startup.
			for (let i = 0; i < draw; i++) values[i] = Math.floor(Math.random() * range);
		}
		for (const value of values) {
			if (value >= limit) continue;
			result += chars.charAt(value % size);
			if (result.length === count) break;
		}
	}
	return result;
}

/** Returns a unique ID based on the given options for database operations */
export function generateID(options?: GenerateIdOptions): string {
	const length = options?.length || 20;
	let chars =
		options?.chars || 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	if (options?.excludeVowels) chars = chars.replace(/[AEIOUaeiou]/g, '');
	if (options?.excludeAmbigiousChars) chars = chars.replace(/[l01]/g, '');
	return randomChars(chars, length);
}

/**
 * The timestamp encoded into the most recent timestamp ID.
 * Every new ID uses at least this value + 1, so IDs generated later always sort
 * after earlier ones in the same process. That matters on Cloudflare, where every
 * Date.now() call in a request returns the same value, and in any burst of IDs
 * within one millisecond: the encoded timestamp runs ahead of the clock by one per
 * ID and the clock catches up once the burst ends.
 */
let lastIdTimestamp = 0;

/** The number of leading characters of a timestamp ID that encode the timestamp */
const TIMESTAMP_ID_PREFIX_LENGTH = 8;

/** The shortest timestamp ID that still has enough random suffix to be useful */
const MIN_TIMESTAMP_ID_LENGTH = 10;

export interface GenerateTimestampIdOptions {
	/**
	 * The total length of the ID. The first 8 characters are always the base62
	 * timestamp; the remainder is random. Must be an integer of at least 10.
	 * @default 20
	 */
	length?: number;
}

/**
 * Generates a random ID based on the current timestamp.
 * It only uses alphanumeric characters and is 20 characters long by default.
 * It provides roughly the same collision resistance as a UUID, but is
 * lexicographically sortable, shorter, and more URL-safe.
 * Modeled after Firebase push IDs.
 *
 * The first 8 characters are the base62 encoded timestamp, so IDs generated at
 * different times sort chronologically regardless of the length used. Shorter
 * IDs trade collision resistance for size — 20 characters (12 random) is the
 * default, and anything below 10 is rejected.
 */
export function generateTimestampID(options?: GenerateTimestampIdOptions): string {
	// The 62 bit characters to use so we don't have to use symbols
	const PUSH_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

	const length = options?.length ?? 20;
	if (!Number.isInteger(length)) {
		throw DelightError.badRequest(
			`Invalid timestamp ID length '${length}' - it must be an integer`,
			{ code: 'INVALID_ID_LENGTH' },
		);
	}
	if (length < MIN_TIMESTAMP_ID_LENGTH) {
		throw DelightError.badRequest(
			`Invalid timestamp ID length '${length}' - it must be at least ${MIN_TIMESTAMP_ID_LENGTH}`,
			{ code: 'INVALID_ID_LENGTH' },
		);
	}

	let now = Math.max(Date.now(), lastIdTimestamp + 1);
	lastIdTimestamp = now;
	const timeStampChars = Array.from({ length: TIMESTAMP_ID_PREFIX_LENGTH });
	const numChars = PUSH_CHARS.length;
	for (let i = TIMESTAMP_ID_PREFIX_LENGTH - 1; i >= 0; i--) {
		timeStampChars[i] = PUSH_CHARS.charAt(now % numChars);
		// NOTE: Can't use << here because javascript will convert to int and lose the upper bits.
		now = Math.floor(now / numChars);
	}
	return (
		timeStampChars.join('') + randomChars(PUSH_CHARS, length - TIMESTAMP_ID_PREFIX_LENGTH)
	);
}

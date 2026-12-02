import { afterEach, describe, expect, it, vi } from 'vitest';
import { DelightError } from './error.helper.js';
import { generateID, generateTimestampID } from './id.helper.js';

const ALPHANUMERIC = /^[0-9A-Za-z]+$/;
const PUSH_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Decodes the base62 timestamp encoded in the first 8 characters of an ID */
function decodeTimestamp(id: string): number {
	let total = 0;
	for (let i = 0; i < 8; i++) total = total * 62 + PUSH_CHARS.indexOf(id.charAt(i));
	return total;
}

describe('generateTimestampID', () => {
	it('should default to 20 characters', () => {
		expect(generateTimestampID()).toHaveLength(20);
		expect(generateTimestampID({})).toHaveLength(20);
		expect(generateTimestampID({ length: undefined })).toHaveLength(20);
	});

	it('should only use alphanumeric characters', () => {
		expect(generateTimestampID()).toMatch(ALPHANUMERIC);
		expect(generateTimestampID({ length: 10 })).toMatch(ALPHANUMERIC);
	});

	it('should honor the requested length', () => {
		for (const length of [10, 11, 14, 20, 21, 64]) {
			expect(generateTimestampID({ length })).toHaveLength(length);
		}
	});

	it('should keep the first 8 characters as the timestamp regardless of length', () => {
		const now = Date.now();
		for (const length of [10, 20, 40]) {
			const id = generateTimestampID({ length });
			expect(decodeTimestamp(id)).toBeGreaterThanOrEqual(now);
			expect(decodeTimestamp(id)).toBeLessThan(now + 1000);
		}
	});

	it('should stay lexicographically sortable at any length', () => {
		// The clock is frozen so the in-request counter (not the wall clock) is
		// what has to keep the IDs ordered.
		vi.useFakeTimers();
		try {
			const ids = Array.from({ length: 500 }, () => generateTimestampID({ length: 14 }));
			expect(ids).toEqual([...ids].sort());
		} finally {
			vi.useRealTimers();
		}
	});

	it('should reject a length below the minimum', () => {
		expect(() => generateTimestampID({ length: 9 })).toThrow(DelightError);
		expect(() => generateTimestampID({ length: 0 })).toThrow(DelightError);
		expect(() => generateTimestampID({ length: -20 })).toThrow(DelightError);
	});

	it('should reject a non-integer length', () => {
		expect(() => generateTimestampID({ length: 20.5 })).toThrow(DelightError);
		expect(() => generateTimestampID({ length: Number.NaN })).toThrow(DelightError);
		expect(() => generateTimestampID({ length: Number.POSITIVE_INFINITY })).toThrow(
			DelightError,
		);
	});

	it('should throw a 400 DelightError with a code', () => {
		try {
			generateTimestampID({ length: 4 });
			expect.unreachable();
		} catch (error) {
			expect(DelightError.is(error)).toBe(true);
			expect((error as DelightError).status).toBe(400);
			expect((error as DelightError).code).toBe('INVALID_ID_LENGTH');
		}
	});

	it('should not collide across many IDs at the default length', () => {
		const ids = new Set(Array.from({ length: 10_000 }, () => generateTimestampID()));
		expect(ids.size).toBe(10_000);
	});
});

describe('generateTimestampID ordering', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('never sorts a later ID before an earlier one across a burst and the next millisecond', () => {
		vi.useFakeTimers();
		// Start well past any timestamp an earlier test could have encoded
		const start = Date.now() + 60_000;
		vi.setSystemTime(start);
		const burst = Array.from({ length: 200 }, () => generateTimestampID());
		vi.setSystemTime(start + 1);
		const next = Array.from({ length: 200 }, () => generateTimestampID());
		const ids = [...burst, ...next];
		for (let i = 1; i < ids.length; i++) {
			expect(ids[i] > ids[i - 1]).toBe(true);
		}
		expect(decodeTimestamp(burst[0])).toBe(start);
	});

	it('stays ordered when the clock goes backwards', () => {
		vi.useFakeTimers();
		const start = Date.now() + 120_000;
		vi.setSystemTime(start);
		const first = generateTimestampID();
		vi.setSystemTime(start - 5_000);
		const second = generateTimestampID();
		expect(second > first).toBe(true);
	});

	it('keeps the timestamp prefix at 8 characters and the rest from the base62 alphabet', () => {
		for (const length of [10, 20, 32]) {
			const id = generateTimestampID({ length });
			expect(id).toHaveLength(length);
			expect(id).toMatch(/^[0-9A-Za-z]+$/);
		}
	});
});

describe('generateID', () => {
	afterEach(() => vi.restoreAllMocks());

	it('defaults to 20 characters from the alphanumeric alphabet', () => {
		const id = generateID();
		expect(id).toHaveLength(20);
		expect(id).toMatch(/^[0-9A-Za-z]+$/);
	});

	it('honours length and custom characters', () => {
		expect(generateID({ length: 7 })).toHaveLength(7);
		expect(generateID({ length: 40, chars: 'ab' })).toMatch(/^[ab]{40}$/);
	});

	it('drops excluded characters', () => {
		for (let i = 0; i < 50; i++) {
			const id = generateID({
				length: 50,
				excludeVowels: true,
				excludeAmbigiousChars: true,
			});
			expect(id).not.toMatch(/[AEIOUaeiou01l]/);
		}
	});

	it('draws from crypto.getRandomValues, not Math.random', () => {
		const math_random = vi.spyOn(Math, 'random');
		const get_random_values = vi.spyOn(crypto, 'getRandomValues');
		generateID();
		generateTimestampID();
		expect(math_random).not.toHaveBeenCalled();
		expect(get_random_values).toHaveBeenCalled();
	});

	it('still returns an ID where secure random values are refused', () => {
		// Cloudflare Workers throw from getRandomValues outside a request
		vi.spyOn(crypto, 'getRandomValues').mockImplementation(() => {
			throw new Error('Disallowed operation called within global scope');
		});
		expect(generateID()).toMatch(/^[A-Za-z0-9]{20}$/);
		expect(generateTimestampID()).toHaveLength(20);
	});

	it('rejects random bytes that would bias the alphabet instead of wrapping them', () => {
		// With 62 characters, bytes 248-255 would map onto the first 8 characters
		// again under a plain modulo, so they must be skipped.
		vi.spyOn(crypto, 'getRandomValues').mockImplementation(
			<T extends Exclude<BufferSource, ArrayBuffer>>(array: T): T => {
				const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
				bytes.fill(0);
				bytes[0] = 255;
				bytes[1] = 248;
				bytes[2] = 61;
				return array;
			},
		);
		// 255 and 248 are rejected; 61 is the last character, then 0s are the first
		expect(generateID({ length: 3 })).toBe('9AA');
	});
});

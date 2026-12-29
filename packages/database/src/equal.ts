/**
 * Structural equality for the values this package stores and compares:
 * JSON-shaped rows (plain objects, arrays, primitives), `Date`, and binary
 * columns (`ArrayBuffer` and typed arrays, compared byte for byte). `NaN`
 * equals `NaN`, and a key holding `undefined` is not the same as a missing
 * key. A Svelte state proxy compares as the object it wraps.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
		// NaN is the only value that differs from itself
		return a !== a && b !== b;
	}

	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!deepEqual(a[i], b[i])) return false;
		}
		return true;
	}

	if (a instanceof Date || b instanceof Date) {
		return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
	}

	const bytes_a = bytesOf(a);
	const bytes_b = bytesOf(b);
	if (bytes_a || bytes_b) {
		if (!bytes_a || !bytes_b || bytes_a.length !== bytes_b.length) return false;
		for (let i = 0; i < bytes_a.length; i++) {
			if (bytes_a[i] !== bytes_b[i]) return false;
		}
		return true;
	}

	const record_a = a as Record<string, unknown>;
	const record_b = b as Record<string, unknown>;
	const keys = Object.keys(record_a);
	if (keys.length !== Object.keys(record_b).length) return false;
	for (const key of keys) {
		if (!Object.hasOwn(record_b, key)) return false;
		if (!deepEqual(record_a[key], record_b[key])) return false;
	}
	return true;
}

function bytesOf(value: object): Uint8Array | null {
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	return null;
}

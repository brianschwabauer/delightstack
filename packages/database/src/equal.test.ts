// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { deepEqual } from './equal.js';

// The client build of Svelte's state proxy, by real path: a bare import
// resolves the server build under node, where `$state` does not proxy.
const here = dirname(fileURLToPath(import.meta.url));
const svelte_root = realpathSync(join(here, '../node_modules/svelte'));
const { proxy } = (await import(join(svelte_root, 'src/internal/client/index.js'))) as {
	proxy: <T>(value: T) => T;
};

describe('deepEqual', () => {
	it('compares primitives by value', () => {
		expect(deepEqual(1, 1)).toBe(true);
		expect(deepEqual('a', 'a')).toBe(true);
		expect(deepEqual(true, true)).toBe(true);
		expect(deepEqual(null, null)).toBe(true);
		expect(deepEqual(undefined, undefined)).toBe(true);
		expect(deepEqual(1, 2)).toBe(false);
		expect(deepEqual(1, '1')).toBe(false);
		expect(deepEqual(null, undefined)).toBe(false);
		expect(deepEqual(0, null)).toBe(false);
		expect(deepEqual({}, null)).toBe(false);
	});

	it('treats NaN as equal to NaN', () => {
		expect(deepEqual(Number.NaN, Number.NaN)).toBe(true);
		expect(deepEqual({ a: Number.NaN }, { a: Number.NaN })).toBe(true);
		expect(deepEqual(Number.NaN, 0)).toBe(false);
	});

	it('compares nested objects and arrays structurally', () => {
		const a = { title: 't', meta: { x: 1, tags: ['a', 'b'] }, list: [{ id: 1 }] };
		const b = { list: [{ id: 1 }], meta: { tags: ['a', 'b'], x: 1 }, title: 't' };
		expect(deepEqual(a, b)).toBe(true);
		expect(deepEqual(a, { ...b, meta: { x: 1, tags: ['a', 'c'] } })).toBe(false);
		expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
		expect(deepEqual([1, 2], [2, 1])).toBe(false);
		// An array is never equal to an object with the same indexes.
		expect(deepEqual([1], { 0: 1 })).toBe(false);
	});

	it('tells a missing key from one holding undefined', () => {
		expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
		expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(false);
		expect(deepEqual({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(false);
		expect(deepEqual({ a: undefined }, { a: undefined })).toBe(true);
	});

	it('compares dates by time', () => {
		expect(deepEqual(new Date(5), new Date(5))).toBe(true);
		expect(deepEqual(new Date(5), new Date(6))).toBe(false);
		expect(deepEqual(new Date(Number.NaN), new Date(Number.NaN))).toBe(true);
		expect(deepEqual(new Date(5), 5)).toBe(false);
		expect(deepEqual(new Date(5), {})).toBe(false);
	});

	it('compares binary values byte for byte', () => {
		expect(deepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
		expect(deepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
		expect(deepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
		expect(deepEqual(new Uint8Array([1, 2]).buffer, new Uint8Array([1, 2]).buffer)).toBe(
			true,
		);
		expect(deepEqual(new Uint8Array([1]).buffer, new Uint8Array([2]).buffer)).toBe(false);
		// The same bytes held as a buffer and as a view are the same value.
		expect(deepEqual(new Uint8Array([7, 8]), new Uint8Array([7, 8]).buffer)).toBe(true);
		// A view compares only its own window of the buffer.
		const shared = new Uint8Array([0, 1, 2, 3]);
		expect(deepEqual(shared.subarray(1, 3), new Uint8Array([1, 2]))).toBe(true);
		expect(deepEqual(new Uint8Array([1]), { 0: 1 })).toBe(false);
	});

	it('compares a $state proxy as the object it wraps', () => {
		const row = { title: 't', meta: { x: 1 }, tags: ['a'], at: new Date(3) };
		const state = proxy(structuredClone(row));
		expect(types.isProxy(state) && types.isProxy(state.meta)).toBe(true);
		expect(deepEqual(state, row)).toBe(true);
		expect(deepEqual(row, state)).toBe(true);
		state.meta.x = 2;
		expect(deepEqual(state, row)).toBe(false);
		state.meta.x = 1;
		state.tags.push('b');
		expect(deepEqual(state, row)).toBe(false);
	});
});

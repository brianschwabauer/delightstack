/**
 * `EMPTY_FRONTIER` is a literal because computing it at module scope called
 * into a `web` wasm build that had not been instantiated yet, and threw on
 * import in every browser. A literal can drift from the encoding it stands
 * for; this is what notices. It runs against the Node build (the Vitest alias),
 * which encodes exactly as the web build does: both are the same wasm-bindgen
 * output.
 */

import { describe, expect, it } from 'vitest';
import { EMPTY_FRONTIER, encodeFrontier } from './frontier.js';
import { loroReady } from '../loro.client.js';

describe('EMPTY_FRONTIER', () => {
	it('is the encoding of an empty frontier', () => {
		expect(EMPTY_FRONTIER).toBe(encodeFrontier([]));
	});
});

describe('loroReady', () => {
	it('resolves where the build is already instantiated', async () => {
		await expect(loroReady()).resolves.toBeUndefined();
	});
});

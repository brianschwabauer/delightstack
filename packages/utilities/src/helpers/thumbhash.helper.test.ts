import { describe, expect, it } from 'vitest';
import { thumbHashToDataURL } from './thumbhash.helper.js';

/** SHA-256 of a string, as hex */
async function sha256(text: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
}

// Hashes encoded from synthetic images with the `thumbhash` npm package (0.1.1); the
// expected values are the SHA-256 and length of that package's `thumbHashToDataURL`
// output for each, so the port must produce the very same PNG bytes.
const CASES = [
	{
		name: 'opaque landscape',
		hash: [
			223, 7, 10, 52, 154, 128, 135, 119, 112, 120, 119, 135, 119, 119, 112, 128, 8, 248,
			135,
		],
		sha256: '5f0ded8c81501c13242553ee36c4b371c568a2acd3ebf17f67eb939dc0b5c5a5',
		length: 3322,
	},
	{
		name: 'opaque portrait',
		hash: [223, 247, 9, 51, 26, 112, 128, 135, 120, 119, 135, 119, 128, 112, 7, 247, 136],
		sha256: '381b03d60e61cce6857686432a2b29bdc1e2d17815dd23af77fd3575ca996f72',
		length: 2754,
	},
	{
		name: 'square with alpha',
		hash: [
			224, 7, 130, 13, 4, 36, 128, 125, 128, 124, 200, 215, 119, 128, 128, 8, 248, 120, 7,
			120, 135, 120, 128, 138, 119,
		],
		sha256: 'eaa208994bfadfbc19112ebb8daafbec98536a4be0a50ef32a3fa11982107f37',
		length: 5826,
	},
	{
		name: 'landscape with alpha',
		hash: [
			223, 7, 134, 26, 140, 55, 131, 122, 128, 123, 136, 115, 128, 56, 248, 119, 7, 120,
			135, 120, 135, 136, 119,
		],
		sha256: 'ab30c8b5d2970db6d38c9c92de7466806ce55a92d20b27d0c479e9a43917cce7',
		length: 2430,
	},
];

describe('thumbHashToDataURL', () => {
	it.each(CASES)(
		'matches the reference decoder for an $name image',
		async (test_case) => {
			const url = thumbHashToDataURL(new Uint8Array(test_case.hash));
			expect(url.startsWith('data:image/png;base64,')).toBe(true);
			expect(url.length).toBe(test_case.length);
			expect(await sha256(url)).toBe(test_case.sha256);
		},
	);
});

import { describe, expect, it } from 'vitest';
import { decodeWebsafeBase64, encodeWebsafeBase64, parseUrl } from './url.helper.js';

describe('websafe base64', () => {
	it('round-trips plain strings', () => {
		const input = 'hello world';
		expect(decodeWebsafeBase64(encodeWebsafeBase64(input))).toBe(input);
	});

	it('round-trips strings whose base64 contains + and / (the websafe substitutions)', () => {
		// '>>>???' encodes to 'Pj4+Pz8/' in standard base64 — exercises both '+' and '/'
		const input = '>>>???';
		const encoded = encodeWebsafeBase64(input);
		expect(encoded).not.toContain('+');
		expect(encoded).not.toContain('/');
		expect(decodeWebsafeBase64(encoded)).toBe(input);
	});

	it('round-trips binary-ish strings', () => {
		const input = String.fromCharCode(...Array.from({ length: 256 }, (_, i) => i % 128));
		expect(decodeWebsafeBase64(encodeWebsafeBase64(input))).toBe(input);
	});
});

describe('websafe base64 with Unicode', () => {
	it('round-trips text outside Latin-1', () => {
		const input = 'héllo wörld — 你好 🎉';
		expect(() => encodeWebsafeBase64(input)).not.toThrow();
		expect(decodeWebsafeBase64(encodeWebsafeBase64(input))).toBe(input);
	});

	it('encodes as UTF-8 bytes', () => {
		// 'é' is C3 A9 in UTF-8, which is 'w6k=' in base64
		expect(encodeWebsafeBase64('é')).toBe('w6k=');
	});

	it('keeps ASCII output unchanged', () => {
		expect(encodeWebsafeBase64('hello world')).toBe(btoa('hello world'));
	});

	it('keeps a leading byte order mark', () => {
		const input = '\uFEFFhello';
		expect(decodeWebsafeBase64(encodeWebsafeBase64(input))).toBe(input);
	});
});

describe('websafe base64 with bytes that are not UTF-8', () => {
	it('returns arbitrary binary data one character per byte', () => {
		const bytes = [0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28, 0x7f];
		const binary = String.fromCharCode(...bytes);
		const encoded = btoa(binary).replace(/\//g, '_').replace(/\+/g, '-');
		const decoded = decodeWebsafeBase64(encoded);
		expect(Array.from(decoded, (char) => char.charCodeAt(0))).toEqual(bytes);
	});

	it('decodes Latin-1 text encoded by the earlier byte-per-character encoder', () => {
		// The previous encodeWebsafeBase64 was btoa() on the string itself
		const legacy = btoa('café déjà vu').replace(/\//g, '_').replace(/\+/g, '-');
		expect(decodeWebsafeBase64(legacy)).toBe('café déjà vu');
	});
});

describe('parseUrl', () => {
	it('keeps an explicit http scheme', () => {
		expect(parseUrl('http://example.com/a?b=1')?.href).toBe('http://example.com/a?b=1');
	});

	it('keeps an explicit https scheme', () => {
		expect(parseUrl('https://example.com')?.href).toBe('https://example.com/');
	});

	it('keeps other explicit schemes', () => {
		expect(parseUrl('wss://example.com/socket')?.protocol).toBe('wss:');
	});

	it('treats a bare host as https', () => {
		expect(parseUrl('example.com/path')?.href).toBe('https://example.com/path');
	});

	it('returns undefined for unparseable input', () => {
		expect(parseUrl('http://')).toBeUndefined();
	});
});

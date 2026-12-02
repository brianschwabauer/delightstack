import { describe, expect, it } from 'vitest';
import { hexToRgb, invertColor, lchToRgb, rgbToHex, rgbToLch } from './color.helper.js';

describe('hexToRgb', () => {
	it('parses the 3 digit form, with and without #', () => {
		expect(hexToRgb('#fff')).toEqual({ r: 1, g: 1, b: 1 });
		expect(hexToRgb('fff')).toEqual({ r: 1, g: 1, b: 1 });
		expect(hexToRgb('#f00')).toEqual({ r: 1, g: 0, b: 0 });
	});

	it('parses the 4 digit form with alpha', () => {
		expect(hexToRgb('#0f08')).toEqual({ r: 0, g: 1, b: 0, a: 0x88 / 255 });
	});

	it('parses the 6 digit form', () => {
		expect(hexToRgb('#336699')).toEqual({ r: 0x33 / 255, g: 0x66 / 255, b: 0x99 / 255 });
		expect(hexToRgb('336699')).toEqual({ r: 0x33 / 255, g: 0x66 / 255, b: 0x99 / 255 });
	});

	it('parses the 8 digit form with alpha', () => {
		expect(hexToRgb('#33669980')).toEqual({
			r: 0x33 / 255,
			g: 0x66 / 255,
			b: 0x99 / 255,
			a: 0x80 / 255,
		});
	});

	it('round-trips through rgbToHex', () => {
		expect(rgbToHex(hexToRgb('#abc'))).toBe('#aabbcc');
		expect(rgbToHex(hexToRgb('#10a6c4'))).toBe('#10a6c4');
	});
});

describe('invertColor', () => {
	it('returns black text for white and white text for black', () => {
		expect(invertColor('#fff')).toBe('#000000');
		expect(invertColor('#ffffff')).toBe('#000000');
		expect(invertColor('#000')).toBe('#FFFFFF');
	});
});

describe('rgbToLch / lchToRgb', () => {
	const samples: [number, number, number][] = [
		[1, 1, 1],
		[0, 0, 0],
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
		[0x10 / 255, 0xa6 / 255, 0xc4 / 255],
		[0.25, 0.5, 0.75],
		[0.9, 0.3, 0.1],
	];

	it('round-trips RGB -> OKLCH -> RGB', () => {
		for (const [r, g, b] of samples) {
			const back = lchToRgb(rgbToLch(r, g, b));
			expect(back.r).toBeCloseTo(r, 4);
			expect(back.g).toBeCloseTo(g, 4);
			expect(back.b).toBeCloseTo(b, 4);
		}
	});

	it('maps white to OKLCH lightness 1 with no chroma', () => {
		const white = rgbToLch(1, 1, 1);
		expect(white.l).toBeCloseTo(1, 4);
		expect(white.c).toBeCloseTo(0, 4);
	});
});

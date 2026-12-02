/**
 * Avatar initials split by grapheme, not UTF-16 code unit: a name ending in an
 * emoji showed "F�" (the first half of a surrogate pair).
 */
import { describe, expect, it } from 'vitest';
import { getInitials } from './avatar-initials.js';

describe('getInitials', () => {
	it('takes the first and last word', () => {
		expect(getInitials('Ada Lovelace')).toBe('AL');
		expect(getInitials('ada king lovelace')).toBe('AL');
		expect(getInitials('Cher')).toBe('C');
		expect(getInitials('  ')).toBe('');
	});

	it('skips words that start with an emoji or punctuation', () => {
		expect(getInitials('Fred 🎉')).toBe('F');
		expect(getInitials('🎉 Fred Smith')).toBe('FS');
		expect(getInitials('Ana (Ops) Lee')).toBe('AL');
		expect(getInitials('Ana Lee (Ops)')).toBe('AL');
	});

	it('counts numbers as initials', () => {
		expect(getInitials('Team 42')).toBe('T4');
	});

	it('keeps an accented or combined letter whole', () => {
		// "É" written as E + a combining acute accent
		expect(getInitials('Émile Zola')).toBe('ÉZ');
		expect(getInitials('Łucja Ōta')).toBe('ŁŌ');
		expect(getInitials('王 小明')).toBe('王小');
	});

	it('falls back to the first grapheme when no word starts with a letter', () => {
		expect(getInitials('🎉')).toBe('🎉');
		expect(getInitials('👨‍👩‍👧 🎉')).toBe('👨‍👩‍👧');
		expect(getInitials('🇺🇸')).toBe('🇺🇸');
	});

	it('never returns half a surrogate pair', () => {
		for (const name of ['Fred 🎉', '𝒜lice 𝒝ob', '🎉🎉 x']) {
			expect(getInitials(name)).not.toMatch(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])/u);
		}
	});
});

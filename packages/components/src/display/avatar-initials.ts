/**
 * Initials for Avatar. Built from grapheme clusters, so an accented letter,
 * a flag or a family emoji is one character, never half a surrogate pair.
 * Only words that start with a letter or number count ("Fred 🎉" is "F",
 * "Ana (Ops) Lee" is "AL"); a name with no such word falls back to its first
 * grapheme, so "🎉" is still "🎉".
 */

let segmenter: Intl.Segmenter | undefined;

/** The first user-perceived character of `text`. */
function firstGrapheme(text: string): string {
	if (typeof Intl === 'undefined' || !('Segmenter' in Intl))
		return Array.from(text)[0] ?? '';
	segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
	for (const { segment } of segmenter.segment(text)) return segment;
	return '';
}

const STARTS_WITH_LETTER_OR_NUMBER = /^[\p{L}\p{N}]/u;

/** The first and last initials of `name` (one if it has one usable word). */
export function getInitials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return '';
	const usable = words.filter((word) => STARTS_WITH_LETTER_OR_NUMBER.test(word));
	if (usable.length === 0) return firstGrapheme(words[0]);
	const first = firstGrapheme(usable[0]);
	if (usable.length === 1) return first.toUpperCase();
	return (first + firstGrapheme(usable[usable.length - 1])).toUpperCase();
}

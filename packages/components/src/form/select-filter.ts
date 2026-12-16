/**
 * Search filtering for Select. An option is kept when every word of the query
 * appears in its label, in any order ("mabel ald" → "Mabel Alderman"), with
 * case and accents ignored ("jose" → "José"). Kept options are ranked so the
 * best matches come first:
 *
 * 1. the label starts with the query ("Kan" → "Kansas")
 * 2. every query word starts a word of the label ("York" → "New York")
 * 3. the words only appear inside other words ("kan" → "Arkansas")
 *
 * Within a rank the options keep their given order.
 */

/** Lowercased with accents dropped, so "José" and "jose" compare equal. */
function fold(text: string): string {
	return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Does `word` appear in `text` at the start of a word? */
function startsWord(text: string, word: string): boolean {
	// A later occurrence may be the one that starts a word ("ark" in "Park Ark").
	for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
		if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1])) return true;
	}
	return false;
}

/** How well a label matches a query; lower is better, -1 is no match. */
export function matchRank(label: string, query: string): number {
	const words = fold(query).split(/\s+/).filter(Boolean);
	if (!words.length) return 0;
	const text = fold(label);
	if (!words.every((word) => text.includes(word))) return -1;
	if (text.startsWith(words.join(' '))) return 0;
	if (words.every((word) => startsWord(text, word))) return 1;
	return 2;
}

/** The options whose label has every word of `query`, best matches first. */
export function filterOptions<T extends { label: string }>(
	options: T[],
	query: string,
): T[] {
	if (!query.trim()) return options;
	const ranked: { option: T; rank: number; index: number }[] = [];
	options.forEach((option, index) => {
		const rank = matchRank(option.label, query);
		if (rank !== -1) ranked.push({ option, rank, index });
	});
	ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
	return ranked.map((r) => r.option);
}

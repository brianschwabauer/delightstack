/**
 * Search filtering for Select. Options whose label contains the query are kept,
 * ranked so that the best matches come first:
 *
 * 1. the label starts with the query ("Kan" → "Kansas")
 * 2. a word inside the label starts with it ("York" → "New York")
 * 3. the query appears anywhere else ("kan" → "Arkansas")
 *
 * Within a rank the options keep their given order. Matching ignores case.
 */

/** How well a label matches a lowercased query; lower is better, -1 is no match. */
export function matchRank(label: string, query: string): number {
	const text = label.toLowerCase();
	const at = text.indexOf(query);
	if (at === -1) return -1;
	if (at === 0) return 0;
	// A later occurrence may be the one that starts a word ("ark" in "Park Ark").
	for (let i = at; i !== -1; i = text.indexOf(query, i + 1)) {
		if (!/[\p{L}\p{N}]/u.test(text[i - 1])) return 1;
	}
	return 2;
}

/** The options whose label contains `query`, best matches first. */
export function filterOptions<T extends { label: string }>(
	options: T[],
	query: string,
): T[] {
	const q = query.trim().toLowerCase();
	if (!q) return options;
	const ranked: { option: T; rank: number; index: number }[] = [];
	options.forEach((option, index) => {
		const rank = matchRank(option.label, q);
		if (rank !== -1) ranked.push({ option, rank, index });
	});
	ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
	return ranked.map((r) => r.option);
}

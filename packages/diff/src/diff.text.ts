/**
 * Word-level and line-level Myers diff over text.
 *
 * Zero runtime dependencies.
 *
 * Design notes live in README.md; the short version:
 *   - Tokenization is lossless: `tokenizeWords(t).join('') === t` for every input, and the
 *     same holds for `tokenizeLines`.
 *   - The diff is the greedy O(ND) Myers algorithm in its linear-space (divide & conquer
 *     middle-snake) refinement, so memory is O(n + m) rather than O(n * m).
 *   - A `max_edit_distance` guard bounds the cost of each search (see `DEFAULT_MAX_EDIT_DISTANCE`),
 *     and a budget of a few such searches bounds the whole diff (see `SEARCH_BUDGET_MULTIPLE`).
 *   - `diffWords` folds short equal spans between changes into the changes, so a rewritten
 *     sentence reads as phrases instead of alternating single words.
 */

/** What a single span of the diff represents. */
export type DiffOpType = 'equal' | 'insert' | 'delete';

/**
 * One contiguous span of the diff.
 *
 * - `equal`  — present in both texts.
 * - `delete` — present in the old text only.
 * - `insert` — present in the new text only.
 *
 * Invariants (asserted by the round-trip property test):
 *   ops.filter(equal|delete).map(text).join('') === old_text
 *   ops.filter(equal|insert).map(text).join('') === new_text
 *
 * Adjacent ops always differ in `type`, and no op has an empty `text`.
 * Within a changed region, the `delete` op is emitted before the `insert` op.
 */
export interface DiffOp {
	type: DiffOpType;
	text: string;
}

export interface DiffOptions {
	/**
	 * How many edits each direction of one middle-snake search may spend, so a
	 * search gives up past an edit distance of about twice this. A search that gives
	 * up cuts its region at the furthest points it reached and diffs the parts
	 * separately: still correct and still fine-grained, just no longer guaranteed
	 * minimal. The whole diff may spend three capped searches' worth of work, which
	 * keeps it fine-grained up to an edit distance of about three times this; once that
	 * is gone, the region being searched and each region not yet diffed has its common
	 * start and end reported as equal and the rest as one delete plus one insert. The
	 * result round-trips either way. Defaults to `DEFAULT_MAX_EDIT_DISTANCE`.
	 */
	max_edit_distance?: number;
}

/**
 * Default per-direction search ceiling. A region whose edit distance stays under about
 * twice this (16,384 token insertions plus deletions) gets a minimal diff; a larger
 * one is cut into parts at the furthest points the search reached.
 */
export const DEFAULT_MAX_EDIT_DISTANCE = 8192;

/**
 * Search steps one whole diff may spend, as a multiple of what one search that hits
 * `max_edit_distance` costs (about cap² steps for its two directions). Once a search
 * gives up, its parts are searched again, so without a total limit two unrelated texts
 * cost about their length times the cap, all of it wasted: the result still folds back
 * into one replace. The multiple is the smallest of 3 to 6 that keeps a 50,000-word
 * document with one word in five changed fine-grained (at least 60% of its unchanged
 * text reported as equal) at the default cap: that diff spends about 2.1× and comes out
 * fully fine-grained at 3, while 2 already leaves a fifth of it in replaces. Unrelated
 * texts then cost under 4× a single capped search.
 */
const SEARCH_BUDGET_MULTIPLE = 3;

/**
 * Characters that are written without spaces between them, so a run of them must be
 * split per character or the whole paragraph becomes one token.
 */
const CJK_CLASS = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}';

/**
 * Scripts the pattern alone gets wrong, handed to `Intl.Segmenter` where it exists:
 * Thai, Lao, Khmer and Myanmar put no spaces between words (so a run of them would
 * be one token per phrase), and Korean does put spaces between words (so splitting
 * Hangul per character over-splits it). The segmenter knows each script's word
 * boundaries; everything else keeps the pattern, so Latin text tokenizes exactly as
 * it always has.
 */
const SEGMENTED_CLASS =
	'\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}\\p{sc=Hangul}';

/** Han and Kana, which stay per character even when a segmenter is available. */
const HAN_KANA_CLASS = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}';

/**
 * Code points that belong to the character before them: combining marks (which include
 * every variation selector, U+FE00-FE0F and U+E0100-E01EF) and tag characters
 * (U+E0020-E007F, which spell out subdivision flags such as England's after 🏴).
 */
const EXTEND = '[\\p{M}\\u{E0020}-\\u{E007F}]';

/**
 * Ordered alternation, first match wins:
 *   1. a run of whitespace
 *   2. a regional-indicator pair (flag emoji)
 *   3. a pictographic grapheme cluster (emoji + variation selectors, ZWJ joins, skin
 *      tones, tag sequences)
 *   4. (with a segmenter) a run of Thai / Lao / Khmer / Myanmar / Hangul, split afterwards
 *   5. a single CJK / Kana character with its marks and selectors (and Hangul, without a
 *      segmenter)
 *   6. a run of word characters (letters, marks, digits, `_`, intra-word apostrophes)
 *   7. any other single code point (punctuation, symbols, stray surrogates) with its
 *      marks and selectors
 */
function tokenPattern(segmented: boolean): RegExp {
	const per_character = segmented ? HAN_KANA_CLASS : CJK_CLASS;
	const not_word = segmented ? `${per_character}${SEGMENTED_CLASS}` : per_character;
	const word_character = `(?:(?![${not_word}])[\\p{L}\\p{M}\\p{N}_])`;
	return new RegExp(
		[
			'\\s+',
			'\\p{RI}\\p{RI}',
			'\\p{Extended_Pictographic}(?:[\\uFE0E\\uFE0F\\p{Mn}\\p{Me}\\u{E0020}-\\u{E007F}]|\\u200D\\p{Extended_Pictographic}[\\uFE0E\\uFE0F]?|[\\u{1F3FB}-\\u{1F3FF}])*',
			...(segmented ? [`[${SEGMENTED_CLASS}]+`] : []),
			`[${per_character}]${EXTEND}*`,
			`${word_character}+(?:['\\u2019]${word_character}+)*`,
			`[\\s\\S]${EXTEND}*`,
		].join('|'),
		'gu',
	);
}

const WORD_SEGMENTER: Intl.Segmenter | null =
	typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
		? new Intl.Segmenter(undefined, { granularity: 'word' })
		: null;

const TOKEN_PATTERN = tokenPattern(WORD_SEGMENTER !== null);
const SEGMENTED_RUN = new RegExp(`^[${SEGMENTED_CLASS}]`, 'u');

/**
 * Split text into diff tokens. Lossless: `tokenizeWords(text).join('') === text`.
 *
 * Latin-script words are one token each (whitespace and punctuation are their own
 * tokens, so prose reflow does not register as a change). Han and Kana are tokenized
 * **per character** because they are written without word separators. Thai, Lao,
 * Khmer, Myanmar and Korean are split at word boundaries by `Intl.Segmenter` where
 * the runtime has it; without it, Hangul falls back to per character and the other
 * four to one token per space-separated run. Emoji are tokenized per grapheme
 * cluster, so a ZWJ family sequence or a skin-toned emoji stays a single indivisible
 * token.
 */
export function tokenizeWords(text: string): string[] {
	if (text === '') return [];
	TOKEN_PATTERN.lastIndex = 0;
	const tokens: string[] = [];
	let match: RegExpExecArray | null;
	while ((match = TOKEN_PATTERN.exec(text)) !== null) {
		const token = match[0];
		if (WORD_SEGMENTER && SEGMENTED_RUN.test(token)) {
			// Segments cover their input end to end, so this stays lossless.
			for (const { segment } of WORD_SEGMENTER.segment(token)) tokens.push(segment);
		} else {
			tokens.push(token);
		}
		// Defensive: a zero-length match would spin forever. The pattern cannot
		// produce one, but the cost of the guard is nil.
		if (token.length === 0) TOKEN_PATTERN.lastIndex += 1;
	}
	return tokens;
}

/**
 * Split text into lines, each keeping its own terminator.
 *
 * Lossless: `tokenizeLines(text).join('') === text` for every input, so a line diff
 * round-trips byte for byte. `\r\n`, `\n` and a lone `\r` all terminate a line, and a
 * trailing fragment with no terminator is its own token. Because the terminator is part
 * of the token, converting a file from LF to CRLF changes every line — which is the
 * honest answer for a line diff; use `diffWords` if you want line endings ignored.
 */
export function tokenizeLines(text: string): string[] {
	if (text === '') return [];
	const lines: string[] = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const character = text[i];
		if (character === '\n') {
			lines.push(text.slice(start, i + 1));
			start = i + 1;
		} else if (character === '\r') {
			if (text[i + 1] === '\n') i++;
			lines.push(text.slice(start, i + 1));
			start = i + 1;
		}
	}
	if (start < text.length) lines.push(text.slice(start));
	return lines;
}

/**
 * Word-level diff of two strings.
 *
 * Returns a merged list of `DiffOp`s covering both texts in order. Word-level rather than
 * line-level because prose reflows: rewrapping a paragraph moves whitespace tokens, not
 * word tokens, so it produces a tiny local diff instead of two entirely changed lines.
 *
 * Short equal spans between changes are folded into the changes (see
 * {@link cleanupSemantic}), so a rewritten sentence reads as one replaced phrase rather
 * than single words alternating with the spaces they still share.
 */
export function diffWords(
	old_text: string,
	new_text: string,
	options: DiffOptions = {},
): DiffOp[] {
	return cleanupSemantic(diffWithTokenizer(old_text, new_text, tokenizeWords, options));
}

/**
 * Line-level diff of two strings.
 *
 * The same Myers core as {@link diffWords}, tokenized by line instead of by word. Use it
 * for code, logs, configuration, or anything where the line is the unit a reader thinks in.
 * For prose, prefer {@link diffWords}.
 */
export function diffLines(
	old_text: string,
	new_text: string,
	options: DiffOptions = {},
): DiffOp[] {
	return diffWithTokenizer(old_text, new_text, tokenizeLines, options);
}

/** Shared body of `diffWords` / `diffLines`, parameterized by the tokenizer. */
function diffWithTokenizer(
	old_text: string,
	new_text: string,
	tokenize: (text: string) => string[],
	options: DiffOptions,
): DiffOp[] {
	if (old_text === new_text)
		return old_text === '' ? [] : [{ type: 'equal', text: old_text }];
	if (old_text === '') return [{ type: 'insert', text: new_text }];
	if (new_text === '') return [{ type: 'delete', text: old_text }];
	return diffTokens(tokenize(old_text), tokenize(new_text), options);
}

/**
 * Diff two arrays of string tokens directly.
 *
 * The engine underneath {@link diffWords} and {@link diffLines}, exported for callers that
 * bring their own tokenizer. `DiffOp.text` values are the tokens joined back together, so
 * the round-trip guarantee holds exactly as far as the tokenizer is lossless.
 */
export function diffTokens(
	old_tokens: string[],
	new_tokens: string[],
	options: DiffOptions = {},
): DiffOp[] {
	const max_edit_distance = Math.max(
		1,
		Math.floor(options.max_edit_distance ?? DEFAULT_MAX_EDIT_DISTANCE),
	);

	if (old_tokens.length === 0 && new_tokens.length === 0) return [];
	if (old_tokens.length === 0) return [{ type: 'insert', text: new_tokens.join('') }];
	if (new_tokens.length === 0) return [{ type: 'delete', text: old_tokens.join('') }];

	// Map tokens to integers once so the inner loops compare numbers, not strings.
	const token_ids = new Map<string, number>();
	const old_ids = encodeTokens(old_tokens, token_ids);
	const new_ids = encodeTokens(new_tokens, token_ids);

	const spans: DiffSpan[] = [];
	const budget: SearchBudget = {
		steps_left: SEARCH_BUDGET_MULTIPLE * max_edit_distance * max_edit_distance,
	};
	diffRange(old_ids, new_ids, max_edit_distance, budget, spans);
	return materializeSpans(spans, old_tokens, new_tokens);
}

/** A span of token indices, before it is turned back into text. */
interface DiffSpan {
	type: DiffOpType;
	/** Start index into the old token array (for `equal` and `delete`). */
	old_start: number;
	old_end: number;
	/** Start index into the new token array (for `equal` and `insert`). */
	new_start: number;
	new_end: number;
}

function encodeTokens(tokens: string[], token_ids: Map<string, number>): Int32Array {
	const ids = new Int32Array(tokens.length);
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		let id = token_ids.get(token);
		if (id === undefined) {
			id = token_ids.size;
			token_ids.set(token, id);
		}
		ids[i] = id;
	}
	return ids;
}

/** A region `a[a_lo, a_hi)` × `b[b_lo, b_hi)` still waiting to be diffed. */
interface DiffRangeTask {
	type: 'range';
	a_lo: number;
	a_hi: number;
	b_lo: number;
	b_hi: number;
}

/** Search steps (diagonals visited) the rest of one diff may still spend. */
interface SearchBudget {
	steps_left: number;
}

/**
 * Diff all of `a` against all of `b`, appending spans in order.
 *
 * Each region has its common prefix and suffix trimmed, then is split at the middle
 * snake and both halves are diffed the same way. The work is an explicit stack rather
 * than recursion: when the edit-distance guard trips, the split lands at the edge of
 * what the search reached, so one half can be almost the whole region again, and a
 * long chain of such splits would otherwise grow the call stack with the input.
 *
 * Once the budget runs out, the region being searched and every region still on the
 * stack is trimmed and reported as one delete plus one insert.
 */
function diffRange(
	a: Int32Array,
	b: Int32Array,
	max_edit_distance: number,
	budget: SearchBudget,
	out: DiffSpan[],
): void {
	// Last in, first out: a split pushes the held-back suffix, then the right half,
	// then the left half, so they come off the stack in document order.
	const stack: (DiffSpan | DiffRangeTask)[] = [
		{ type: 'range', a_lo: 0, a_hi: a.length, b_lo: 0, b_hi: b.length },
	];
	for (let task = stack.pop(); task !== undefined; task = stack.pop()) {
		if (task.type !== 'range') {
			out.push(task);
			continue;
		}
		let { a_lo, a_hi, b_lo, b_hi } = task;

		// Common prefix.
		let prefix = 0;
		while (
			a_lo + prefix < a_hi &&
			b_lo + prefix < b_hi &&
			a[a_lo + prefix] === b[b_lo + prefix]
		) {
			prefix++;
		}
		if (prefix > 0) {
			out.push({
				type: 'equal',
				old_start: a_lo,
				old_end: a_lo + prefix,
				new_start: b_lo,
				new_end: b_lo + prefix,
			});
			a_lo += prefix;
			b_lo += prefix;
		}

		// Common suffix — held back and emitted after the middle.
		let suffix = 0;
		while (
			a_hi - suffix > a_lo &&
			b_hi - suffix > b_lo &&
			a[a_hi - suffix - 1] === b[b_hi - suffix - 1]
		) {
			suffix++;
		}
		a_hi -= suffix;
		b_hi -= suffix;
		const suffix_span: DiffSpan | null =
			suffix > 0
				? {
						type: 'equal',
						old_start: a_hi,
						old_end: a_hi + suffix,
						new_start: b_hi,
						new_end: b_hi + suffix,
					}
				: null;

		const n = a_hi - a_lo;
		const m = b_hi - b_lo;

		const split =
			n > 0 && m > 0 && budget.steps_left > 0
				? findMiddleSnake(a, b, a_lo, a_hi, b_lo, b_hi, max_edit_distance, budget)
				: null;
		// A search that could not finish has spent the budget: nothing after it searches.
		if (split === null && n > 0 && m > 0) budget.steps_left = 0;
		if (split !== null) {
			if (suffix_span !== null) stack.push(suffix_span);
			stack.push({ type: 'range', a_lo: split.right_a, a_hi, b_lo: split.right_b, b_hi });
			if (split.right_a > split.left_a || split.right_b > split.left_b) {
				stack.push({
					type: 'range',
					a_lo: split.left_a,
					a_hi: split.right_a,
					b_lo: split.left_b,
					b_hi: split.right_b,
				});
			}
			stack.push({ type: 'range', a_lo, a_hi: split.left_a, b_lo, b_hi: split.left_b });
			continue;
		}
		if (n > 0) {
			out.push({
				type: 'delete',
				old_start: a_lo,
				old_end: a_hi,
				new_start: b_lo,
				new_end: b_lo,
			});
		}
		if (m > 0) {
			out.push({
				type: 'insert',
				old_start: a_lo,
				old_end: a_lo,
				new_start: b_lo,
				new_end: b_hi,
			});
		}
		if (suffix_span !== null) out.push(suffix_span);
	}
}

/**
 * Where a region is cut. The left part ends at `(left_a, left_b)` and the right part
 * starts at `(right_a, right_b)`; when the two points differ, the stretch between them
 * is a third region diffed on its own.
 */
interface SnakeSplit {
	left_a: number;
	left_b: number;
	right_a: number;
	right_b: number;
}

/**
 * Myers' linear-space refinement: run the greedy edit-graph search forwards from the
 * top-left and backwards from the bottom-right simultaneously, and return the first
 * point where the two searches overlap. Only two 1-D frontier arrays are held, so
 * space is O(n + m).
 *
 * If each search has spent `max_edit_distance` edits without meeting, cut at the
 * furthest points they reached instead (the ends of the snakes covering the most of
 * both texts): at both, when the forward point lies before the backward one, otherwise
 * at whichever reached further. Those cuts are valid, just not provably minimal, and
 * every part they leave is strictly smaller than the region.
 *
 * Every diagonal visited is charged to the diff-wide `budget`. Returns `null`, having
 * charged nothing for the level it could not afford, when the budget runs out first.
 */
function findMiddleSnake(
	a: Int32Array,
	b: Int32Array,
	a_lo: number,
	a_hi: number,
	b_lo: number,
	b_hi: number,
	max_edit_distance: number,
	budget: SearchBudget,
): SnakeSplit | null {
	const n = a_hi - a_lo;
	const m = b_hi - b_lo;
	const max_d = Math.min(Math.ceil((n + m) / 2), max_edit_distance);
	const offset = max_d;
	const width = 2 * max_d + 2;

	const forward = new Int32Array(width).fill(-1);
	const reverse = new Int32Array(width).fill(-1);
	forward[offset + 1] = 0;
	reverse[offset + 1] = 0;

	const delta = n - m;
	// When delta is odd the forward search is the one that can first detect an overlap.
	const check_forward = (delta & 1) !== 0;

	// Shrink the explored band once a diagonal runs off the edge of the graph.
	let f_start = 0;
	let f_end = 0;
	let r_start = 0;
	let r_end = 0;

	// Furthest in-bounds point each search has reached, measured as x + y from its own
	// corner. Used only when the guard trips.
	let best_forward_x = 0;
	let best_forward_y = 0;
	let best_reverse_x = 0;
	let best_reverse_y = 0;

	for (let d = 0; d <= max_d; d++) {
		// Charge the whole level up front, one step per diagonal, so running out lands
		// on the same level every time.
		const forward_steps = Math.max(0, (2 * d - f_start - f_end) / 2 + 1);
		if (forward_steps > budget.steps_left) return null;
		budget.steps_left -= forward_steps;
		for (let k = -d + f_start; k <= d - f_end; k += 2) {
			const k_index = offset + k;
			let x: number;
			if (k === -d || (k !== d && forward[k_index - 1] < forward[k_index + 1])) {
				x = forward[k_index + 1];
			} else x = forward[k_index - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[a_lo + x] === b[b_lo + y]) {
				x++;
				y++;
			}
			forward[k_index] = x;
			if (x > n) {
				f_end += 2;
			} else if (y > m) {
				f_start += 2;
			} else {
				if (x + y > best_forward_x + best_forward_y) {
					best_forward_x = x;
					best_forward_y = y;
				}
				if (check_forward) {
					const mirror = offset + delta - k;
					if (mirror >= 0 && mirror < width && reverse[mirror] !== -1) {
						const reverse_x = n - reverse[mirror];
						if (x >= reverse_x) return cutAt(a_lo + x, b_lo + y);
					}
				}
			}
		}

		const reverse_steps = Math.max(0, (2 * d - r_start - r_end) / 2 + 1);
		if (reverse_steps > budget.steps_left) return null;
		budget.steps_left -= reverse_steps;
		for (let k = -d + r_start; k <= d - r_end; k += 2) {
			const k_index = offset + k;
			let x: number;
			if (k === -d || (k !== d && reverse[k_index - 1] < reverse[k_index + 1])) {
				x = reverse[k_index + 1];
			} else x = reverse[k_index - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[a_hi - x - 1] === b[b_hi - y - 1]) {
				x++;
				y++;
			}
			reverse[k_index] = x;
			if (x > n) {
				r_end += 2;
			} else if (y > m) {
				r_start += 2;
			} else {
				if (x + y > best_reverse_x + best_reverse_y) {
					best_reverse_x = x;
					best_reverse_y = y;
				}
				if (!check_forward) {
					const mirror = offset + delta - k;
					if (mirror >= 0 && mirror < width && forward[mirror] !== -1) {
						const forward_x = forward[mirror];
						const forward_y = forward_x - (delta - k);
						if (forward_x >= n - x) return cutAt(a_lo + forward_x, b_lo + forward_y);
					}
				}
			}
		}
	}

	// Guard tripped. Neither search can have reached the far corner (the searches would
	// have met first), and each has taken at least one step, so 0 < x + y < n + m for
	// both points and every part is strictly smaller than this region.
	const forward_a = a_lo + best_forward_x;
	const forward_b = b_lo + best_forward_y;
	const reverse_a = a_hi - best_reverse_x;
	const reverse_b = b_hi - best_reverse_y;
	if (forward_a <= reverse_a && forward_b <= reverse_b) {
		return {
			left_a: forward_a,
			left_b: forward_b,
			right_a: reverse_a,
			right_b: reverse_b,
		};
	}
	if (best_forward_x + best_forward_y >= best_reverse_x + best_reverse_y) {
		return cutAt(forward_a, forward_b);
	}
	return cutAt(reverse_a, reverse_b);
}

function cutAt(a: number, b: number): SnakeSplit {
	return { left_a: a, left_b: b, right_a: a, right_b: b };
}

/**
 * Turn index spans back into merged text ops.
 *
 * Within a run of consecutive changed spans (no `equal` between them) all deletions are
 * emitted before all insertions — the recursion can produce them in either order
 * depending on which side of a middle snake they landed on, and reordering a delete
 * against an insert changes neither projection, since a delete contributes only to the
 * old text and an insert only to the new.
 */
function materializeSpans(
	spans: DiffSpan[],
	old_tokens: string[],
	new_tokens: string[],
): DiffOp[] {
	const ops: DiffOp[] = [];
	let pending_delete = '';
	let pending_insert = '';

	const push = (type: DiffOpType, text: string): void => {
		if (text === '') return;
		const previous = ops[ops.length - 1];
		if (previous !== undefined && previous.type === type) previous.text += text;
		else ops.push({ type, text });
	};

	const flush = (): void => {
		push('delete', pending_delete);
		push('insert', pending_insert);
		pending_delete = '';
		pending_insert = '';
	};

	for (const span of spans) {
		if (span.type === 'equal') {
			flush();
			push('equal', old_tokens.slice(span.old_start, span.old_end).join(''));
		} else if (span.type === 'delete') {
			pending_delete += old_tokens.slice(span.old_start, span.old_end).join('');
		} else {
			pending_insert += new_tokens.slice(span.new_start, span.new_end).join('');
		}
	}
	flush();

	return ops;
}

/** Everything deleted and everything inserted between two equal spans. */
interface ChangeRun {
	type: 'change';
	deleted: string;
	inserted: string;
}

interface EqualRun {
	type: 'equal';
	text: string;
}

const WHITESPACE_ONLY = /^\s+$/;

/**
 * Fold equal spans that only break up a change into that change.
 *
 * Whitespace tokens almost always match, so a rewritten sentence otherwise comes out as
 * one-word deletes and inserts alternating with the spaces between them. An equal span
 * that sits between two changes is folded in when it is whitespace only, or when it is
 * no longer than the larger side (deleted or inserted) of the change on each side of it,
 * which is the rule diff-match-patch's `cleanupSemantic` uses. A folded span is deleted
 * and inserted again, so both projections still rebuild the original texts, and the
 * merged change keeps its delete before its insert.
 */
function cleanupSemantic(ops: DiffOp[]): DiffOp[] {
	const runs: (ChangeRun | EqualRun)[] = [];

	// Called once the change at the top of the stack is complete. Folding grows that
	// change, which can make the equal span before it foldable too, hence the loop.
	const foldBack = (): void => {
		while (runs.length >= 3) {
			const right = runs[runs.length - 1];
			const equal = runs[runs.length - 2];
			const left = runs[runs.length - 3];
			if (right.type !== 'change' || equal.type !== 'equal' || left.type !== 'change')
				return;
			const length = equal.text.length;
			const foldable =
				WHITESPACE_ONLY.test(equal.text) ||
				(length <= Math.max(left.deleted.length, left.inserted.length) &&
					length <= Math.max(right.deleted.length, right.inserted.length));
			if (!foldable) return;
			runs.length -= 2;
			left.deleted += equal.text + right.deleted;
			left.inserted += equal.text + right.inserted;
		}
	};

	for (const op of ops) {
		if (op.type === 'equal') {
			foldBack();
			runs.push({ type: 'equal', text: op.text });
			continue;
		}
		let change = runs[runs.length - 1];
		if (change === undefined || change.type !== 'change') {
			change = { type: 'change', deleted: '', inserted: '' };
			runs.push(change);
		}
		if (op.type === 'delete') change.deleted += op.text;
		else change.inserted += op.text;
	}
	foldBack();

	const cleaned: DiffOp[] = [];
	for (const run of runs) {
		if (run.type === 'equal') {
			cleaned.push({ type: 'equal', text: run.text });
			continue;
		}
		if (run.deleted !== '') cleaned.push({ type: 'delete', text: run.deleted });
		if (run.inserted !== '') cleaned.push({ type: 'insert', text: run.inserted });
	}
	return cleaned;
}

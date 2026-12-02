import { describe, expect, it } from 'vitest';
import { diffStructured } from './diff.structured.js';
import { diffLines, diffWords, type DiffOp } from './diff.text.js';

/** Deterministic PRNG (mulberry32) — no Math.random anywhere in this suite. */
function makeRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const VOCABULARY = [
	'harbour',
	'morning',
	'boats',
	'pier',
	'boardwalk',
	'coffee',
	'diesel',
	'argued',
	'room',
	'light',
	'salt',
	'window',
	'letter',
	'engine',
	'rope',
	'gull',
	'tide',
	'lantern',
	'ledger',
	'crate',
	'quiet',
	'slow',
	'grey',
	'warm',
	'narrow',
];

/** A pseudo-document of `word_count` words, broken into sentences and paragraphs. */
function makeDocument(random: () => number, word_count: number): string[] {
	const words: string[] = [];
	for (let i = 0; i < word_count; i++) {
		words.push(VOCABULARY[Math.floor(random() * VOCABULARY.length)]);
		if (i % 14 === 13) words.push('.');
		if (i % 120 === 119) words.push('\n\n');
	}
	return words;
}

/** Apply `edit_count` scattered single-word edits. */
function scatterEdits(
	random: () => number,
	words: string[],
	edit_count: number,
): string[] {
	const edited = words.slice();
	for (let i = 0; i < edit_count; i++) {
		const index = Math.floor(random() * edited.length);
		const roll = random();
		if (roll < 0.34) edited.splice(index, 1);
		else if (roll < 0.67)
			edited.splice(index, 0, VOCABULARY[Math.floor(random() * VOCABULARY.length)]);
		else edited[index] = VOCABULARY[Math.floor(random() * VOCABULARY.length)];
	}
	return edited;
}

function expectRoundTrip(ops: DiffOp[], old_text: string, new_text: string): void {
	expect(
		ops
			.filter((op) => op.type !== 'insert')
			.map((op) => op.text)
			.join(''),
	).toBe(old_text);
	expect(
		ops
			.filter((op) => op.type !== 'delete')
			.map((op) => op.text)
			.join(''),
	).toBe(new_text);
}

/**
 * Absolute wall-clock budgets, asserted only off CI.
 *
 * The algorithm on an idle development machine (measured 2026-08): diffWords
 * 50k words ~58ms, diffLines ~9ms, diffStructured 20k blocks ~26ms. A shared CI
 * runner is routinely 5-8x slower — the same suite measured 408ms / 121ms /
 * 334ms on GitHub Actions — so asserting a budget there tests the runner's
 * hardware, not this package. And a development machine running every package's
 * suite at once is contended too: diffWords measured 121ms that way.
 *
 * So each budget is a guard against an order-of-magnitude blow-up, not a
 * benchmark: `BUDGET_MS` is several times the idle numbers, and each budgeted
 * function is timed {@link BUDGET_ROUNDS} times with the fastest round counted,
 * since contention only ever adds time. An accidental quadratic body takes
 * seconds at these sizes, far past it. The finer regression (a slower constant,
 * or a step towards quadratic) is caught by `expectSubQuadratic` below, on any
 * hardware, because a ratio cancels out machine speed.
 *
 * Set `DIFF_BENCH=1` to assert the budgets on CI as well.
 */
const BUDGET_MS = 300;

/** Timed rounds per budget test. The fastest one counts. */
const BUDGET_ROUNDS = 5;

function expectWithinBudget(elapsed_ms: number, budget_ms: number): void {
	if (process.env.CI && !process.env.DIFF_BENCH) return;
	expect(elapsed_ms).toBeLessThan(budget_ms);
}

/** Run `work` {@link BUDGET_ROUNDS} times; return the fastest time and the last result. */
function fastestOf<T>(work: () => T): {
	fastest_ms: number;
	timings: number[];
	result: T;
} {
	const timings: number[] = [];
	let result!: T;
	for (let round = 0; round < BUDGET_ROUNDS; round++) {
		const started_at = performance.now();
		result = work();
		timings.push(performance.now() - started_at);
	}
	return { fastest_ms: Math.min(...timings), timings, result };
}

/** Timed rounds per size, per attempt. The fastest one wins. */
const SCALING_ROUNDS = 7;

/**
 * How many times a measurement may disagree before it is believed.
 *
 * A contended machine can inflate a ratio past any bound — measured at 4.23x
 * for honest code with every core saturated, higher than the 3.95x a
 * deliberately quadratic body produces. No fixed threshold separates those two
 * numbers, so a single measurement cannot be trusted to fail a build. What
 * separates them is *repeatability*: contention produced one bad window in
 * six, while a genuine regression exceeds the bound on every attempt. So the
 * test re-measures and only fails if every attempt agrees.
 */
const SCALING_ATTEMPTS = 3;

/**
 * Ratio at which doubling the input counts as a regression.
 *
 * These algorithms are O(n log n), not linear, so the honest ratio is
 * `2 * log(2n)/log(n)` — about 2.15 at these sizes, never 2.0. Measured across
 * ten idle runs it spans 2.0-2.7, and it does not tighten at larger sizes
 * (checked at 20k and 40k). A deliberately quadratic body measures 3.95. So
 * 3.4 sits clear of the honest spread with room for a slower machine, and
 * still fails a regression to quadratic, whose ratio only grows with n.
 */
const SCALING_BOUND = 3.4;

/**
 * Assert that doubling the input does not roughly quadruple the time.
 *
 * `prepare(size)` builds the inputs and returns a thunk that does only the
 * work being measured. Building the inputs **once per size** rather than once
 * per round is what makes this stable: the doubled size allocates twice the
 * garbage, so a per-round rebuild lands collections inside the timed region
 * disproportionately often at the larger size — which reads as super-linear
 * scaling when nothing about the algorithm changed. That is a measurement
 * artefact, and on a memory-constrained CI runner it is a large one.
 *
 * The two sizes are measured **interleaved**, one round of each per pass,
 * rather than all of one and then all of the other. A CI runner's load drifts
 * over seconds as sibling test files start and finish, so measuring the sizes
 * in separate windows lets that drift land entirely on one of them — and a
 * ratio of two numbers taken under different conditions is not a ratio of
 * anything. Interleaving puts both sizes under the same conditions.
 *
 * The **fastest** of several rounds is used rather than the median: scheduler
 * noise only ever adds time, so the minimum is the least-biased estimate of
 * the true cost and the most stable thing to take a ratio of. One untimed
 * warm-up of each first, so JIT compilation is not billed to the measurement.
 */
function expectSubQuadratic(
	prepare: (size: number) => () => void,
	base_size: number,
): void {
	const run_small = prepare(base_size);
	const run_large = prepare(base_size * 2);
	run_small(); // warm-up: JIT, and first-touch of the freshly built inputs
	run_large();

	const measure = (): number => {
		let small_ms = Number.POSITIVE_INFINITY;
		let large_ms = Number.POSITIVE_INFINITY;
		for (let round = 0; round < SCALING_ROUNDS; round++) {
			let started_at = performance.now();
			run_small();
			small_ms = Math.min(small_ms, performance.now() - started_at);
			started_at = performance.now();
			run_large();
			large_ms = Math.min(large_ms, performance.now() - started_at);
		}
		const ratio = large_ms / Math.max(small_ms, 0.001);
		console.log(
			`scaling ${base_size} -> ${base_size * 2}: ` +
				`${small_ms.toFixed(1)}ms -> ${large_ms.toFixed(1)}ms (${ratio.toFixed(2)}x)`,
		);
		return ratio;
	};

	const ratios: number[] = [];
	for (let attempt = 0; attempt < SCALING_ATTEMPTS; attempt++) {
		const ratio = measure();
		ratios.push(ratio);
		// One clean attempt is proof enough: noise only ever inflates a ratio.
		if (ratio < SCALING_BOUND) return;
	}
	expect(
		Math.min(...ratios),
		`every attempt scaled worse than ${SCALING_BOUND}x: ` +
			`${ratios.map((value) => value.toFixed(2)).join(', ')}`,
	).toBeLessThan(SCALING_BOUND);
}

describe('performance', () => {
	it('diffs two 50,000-word documents within budget', () => {
		const random = makeRandom(0xa11ce);
		const words = makeDocument(random, 50_000);
		const old_text = words.join(' ');
		const new_text = scatterEdits(random, words, 100).join(' ');

		// Warm the JIT on a smaller pair first: the numbers below should measure the
		// algorithm, not V8's first-call compilation of it.
		const warm_words = makeDocument(makeRandom(0xfeed), 5_000);
		diffWords(warm_words.join(' '), scatterEdits(random, warm_words, 20).join(' '));

		const {
			fastest_ms,
			timings,
			result: ops,
		} = fastestOf(() => diffWords(old_text, new_text));

		expectRoundTrip(ops, old_text, new_text);
		console.log(
			`diffWords 50k words: ${timings.map((ms) => `${ms.toFixed(1)}ms`).join(' / ')} ` +
				`(fastest ${fastest_ms.toFixed(1)}ms), ${ops.length} ops`,
		);
		expectWithinBudget(fastest_ms, BUDGET_MS);
		// A hundred scattered edits should not produce thousands of ops.
		expect(ops.length).toBeLessThan(800);
	});

	it('line-diffs a 50,000-word document within budget', () => {
		const random = makeRandom(0x11e5);
		const words = makeDocument(random, 50_000);
		const lines: string[] = [];
		for (let i = 0; i < words.length; i += 12)
			lines.push(`${words.slice(i, i + 12).join(' ')}\n`);
		const old_text = lines.join('');

		const edited = lines.slice();
		for (let i = 0; i < 100; i++) {
			edited[Math.floor(random() * edited.length)] =
				`${VOCABULARY[i % VOCABULARY.length]} edited\n`;
		}
		const new_text = edited.join('');

		diffLines(old_text.slice(0, 2000), new_text.slice(0, 2000));

		const { fastest_ms, result: ops } = fastestOf(() => diffLines(old_text, new_text));

		expectRoundTrip(ops, old_text, new_text);
		console.log(`diffLines 50k words: ${fastest_ms.toFixed(1)}ms, ${ops.length} ops`);
		expectWithinBudget(fastest_ms, BUDGET_MS);
	});

	it('structurally diffs 20,000 blocks within budget', () => {
		const random = makeRandom(0xb10c);
		const old_blocks = Array.from({ length: 20_000 }, (_unused, index) => ({
			id: `block-${index}`,
		}));

		// Shuffle 200 blocks to the front, drop 100, and add 100 new ones.
		const new_blocks = old_blocks.slice();
		for (let i = 0; i < 200; i++) {
			const from = Math.floor(random() * new_blocks.length);
			const [block] = new_blocks.splice(from, 1);
			new_blocks.unshift(block);
		}
		for (let i = 0; i < 100; i++)
			new_blocks.splice(Math.floor(random() * new_blocks.length), 1);
		for (let i = 0; i < 100; i++) {
			new_blocks.splice(Math.floor(random() * new_blocks.length), 0, {
				id: `added-${i}`,
			});
		}

		const key = (block: { id: string }): string => block.id;
		diffStructured(old_blocks.slice(0, 100), new_blocks.slice(0, 100), key);

		const { fastest_ms, result } = fastestOf(() =>
			diffStructured(old_blocks, new_blocks, key),
		);

		console.log(
			`diffStructured 20k blocks: ${fastest_ms.toFixed(1)}ms, ` +
				`${result.counts.moved} moved, ${result.counts.inserted} inserted, ` +
				`${result.counts.deleted} deleted`,
		);
		expectWithinBudget(fastest_ms, BUDGET_MS);
		expect(result.counts.inserted).toBe(100);
		expect(result.counts.deleted).toBeGreaterThan(0);
		expect(result.counts.moved).toBeGreaterThan(0);
	});

	// The regression these budgets were really guarding against. Unlike a
	// millisecond count, a ratio is portable: it holds on a laptop and on a
	// throttled CI runner, so this one is asserted everywhere.
	it('diffWords stays sub-quadratic as the document doubles', () => {
		const random = makeRandom(0x5ca1e);
		expectSubQuadratic((size) => {
			const words = makeDocument(random, size);
			const old_text = words.join(' ');
			const new_text = scatterEdits(random, words, 100).join(' ');
			return () => void diffWords(old_text, new_text);
		}, 20_000);
	});

	it('diffLines stays sub-quadratic as the document doubles', () => {
		const random = makeRandom(0x5ca3e);
		expectSubQuadratic((size) => {
			const words = makeDocument(random, size);
			const lines: string[] = [];
			for (let i = 0; i < words.length; i += 12)
				lines.push(`${words.slice(i, i + 12).join(' ')}\n`);
			const edited = lines.slice();
			for (let i = 0; i < 100; i++) {
				edited[Math.floor(random() * edited.length)] =
					`${VOCABULARY[i % VOCABULARY.length]} edited\n`;
			}
			const old_text = lines.join('');
			const new_text = edited.join('');
			return () => void diffLines(old_text, new_text);
		}, 50_000);
	});

	it('diffStructured stays sub-quadratic as the block count doubles', () => {
		const random = makeRandom(0x5ca2e);
		expectSubQuadratic((size) => {
			const old_blocks = Array.from({ length: size }, (_unused, index) => ({
				id: `block-${index}`,
			}));
			const new_blocks = old_blocks.slice();
			for (let i = 0; i < 200; i++) {
				const from = Math.floor(random() * new_blocks.length);
				const [block] = new_blocks.splice(from, 1);
				new_blocks.unshift(block);
			}
			const key = (block: { id: string }): string => block.id;
			return () => void diffStructured(old_blocks, new_blocks, key);
		}, 10_000);
	});
});

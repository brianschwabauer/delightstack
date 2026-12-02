import { describe, expect, it } from 'vitest';
import { compareValues, sortRows } from './table-sort.js';

const keys = <R extends Record<string, unknown>>(rows: R[], key = 'v') =>
	rows.map((r) => r[key]);

describe('sortRows', () => {
	it('sorts dates by time, not by their text', () => {
		// As text these sort by weekday name: "Fri", "Mon", "Wed"
		const mon = new Date(2026, 0, 5);
		const wed = new Date(2026, 0, 7);
		const fri = new Date(2026, 0, 2);
		const rows = [{ v: mon }, { v: wed }, { v: fri }];
		expect(keys(sortRows(rows, 'v', 'asc'))).toEqual([fri, mon, wed]);
		expect(keys(sortRows(rows, 'v', 'desc'))).toEqual([wed, mon, fri]);
	});

	it('sorts numbers numerically and numeric strings naturally', () => {
		expect(keys(sortRows([{ v: 10 }, { v: 9 }, { v: 100 }], 'v', 'asc'))).toEqual([
			9, 10, 100,
		]);
		expect(
			keys(sortRows([{ v: 'item 10' }, { v: 'item 9' }, { v: 'item 100' }], 'v', 'asc')),
		).toEqual(['item 9', 'item 10', 'item 100']);
		expect(keys(sortRows([{ v: '10' }, { v: '9' }, { v: '1' }], 'v', 'asc'))).toEqual([
			'1',
			'9',
			'10',
		]);
	});

	it('puts false before true', () => {
		expect(keys(sortRows([{ v: true }, { v: false }, { v: true }], 'v', 'asc'))).toEqual([
			false,
			true,
			true,
		]);
		expect(keys(sortRows([{ v: false }, { v: true }], 'v', 'desc'))).toEqual([
			true,
			false,
		]);
	});

	it('ignores case and accents in text', () => {
		expect(
			keys(sortRows([{ v: 'b' }, { v: 'Á' }, { v: 'a' }, { v: 'B' }], 'v', 'asc')),
		).toEqual(['Á', 'a', 'b', 'B']);
	});

	it('keeps missing values last in both directions', () => {
		const rows = [
			{ v: 2 },
			{ v: null },
			{ v: 1 },
			{ v: undefined },
			{ v: NaN },
			{ v: 3 },
		];
		expect(keys(sortRows(rows, 'v', 'asc')).slice(0, 3)).toEqual([1, 2, 3]);
		expect(keys(sortRows(rows, 'v', 'desc')).slice(0, 3)).toEqual([3, 2, 1]);
		for (const direction of ['asc', 'desc'] as const) {
			const tail = keys(sortRows(rows, 'v', direction)).slice(3);
			expect(tail.every((v) => v == null || Number.isNaN(v))).toBe(true);
		}
		const bad_date = new Date('nope');
		const good_date = new Date(2026, 0, 1);
		expect(keys(sortRows([{ v: bad_date }, { v: good_date }], 'v', 'asc'))).toEqual([
			good_date,
			bad_date,
		]);
	});

	it('is stable for equal values', () => {
		const rows = [
			{ v: 1, id: 'a' },
			{ v: 0, id: 'b' },
			{ v: 1, id: 'c' },
			{ v: 0, id: 'd' },
		];
		expect(keys(sortRows(rows, 'v', 'asc'), 'id')).toEqual(['b', 'd', 'a', 'c']);
	});

	it('uses a column comparator on whole rows, reversed for descending', () => {
		const rows = [
			{ first: 'Ada', last: 'Lovelace' },
			{ first: 'Alan', last: 'Turing' },
			{ first: 'Grace', last: 'Hopper' },
		];
		const by_last = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
			a.last.localeCompare(b.last);
		expect(keys(sortRows(rows, 'first', 'asc', by_last), 'last')).toEqual([
			'Hopper',
			'Lovelace',
			'Turing',
		]);
		expect(keys(sortRows(rows, 'first', 'desc', by_last), 'last')).toEqual([
			'Turing',
			'Lovelace',
			'Hopper',
		]);
	});

	it('does not mutate the input', () => {
		const rows = [{ v: 2 }, { v: 1 }];
		sortRows(rows, 'v', 'asc');
		expect(keys(rows)).toEqual([2, 1]);
	});
});

describe('compareValues', () => {
	it('compares mixed types by their text', () => {
		expect(Math.sign(compareValues(2, '10'))).toBe(-1);
		expect(Math.sign(compareValues('b', 1))).toBe(1);
	});

	it('compares bigints', () => {
		expect(Math.sign(compareValues(2n, 10n))).toBe(-1);
		expect(compareValues(5n, 5n)).toBe(0);
	});
});

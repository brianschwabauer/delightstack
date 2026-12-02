/**
 * Client-side sorting for `Table`. Pure, so the ordering rules can be tested
 * without mounting anything.
 */

/** Numeric collation sorts "item 2" before "item 10"; base sensitivity ignores case and accents */
const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Values that sort last whatever the direction */
function isMissing(value: unknown): boolean {
	if (value == null) return true;
	if (typeof value === 'number') return Number.isNaN(value);
	if (value instanceof Date) return Number.isNaN(value.getTime());
	return false;
}

/**
 * Ascending comparison of two present cell values: dates by time, booleans
 * false before true, numbers numerically, everything else as text with
 * numeric collation. Mixed types fall back to comparing their text.
 */
export function compareValues(a: unknown, b: unknown): number {
	if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
	if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
	return COLLATOR.compare(String(a), String(b));
}

/**
 * Returns a sorted copy of `rows`. A `compare` function (a column's `sort`)
 * replaces the built-in rules and gets whole rows; otherwise `key` is read
 * from each row and missing values (null, undefined, NaN, invalid dates) go
 * last in both directions. The sort is stable.
 */
export function sortRows<Row extends Record<string, unknown>>(
	rows: readonly Row[],
	key: string,
	direction: 'asc' | 'desc',
	compare?: (a: Row, b: Row) => number,
): Row[] {
	const dir = direction === 'asc' ? 1 : -1;
	if (compare) return [...rows].sort((a, b) => compare(a, b) * dir);
	return [...rows].sort((a, b) => {
		const a_value = a[key];
		const b_value = b[key];
		const a_missing = isMissing(a_value);
		const b_missing = isMissing(b_value);
		if (a_missing || b_missing) return Number(a_missing) - Number(b_missing);
		return compareValues(a_value, b_value) * dir;
	});
}

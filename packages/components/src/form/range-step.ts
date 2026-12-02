/**
 * Step arithmetic for Range. Steps count from `min` (as a native range input
 * does), and results are rounded to the decimal precision of `step` and `min`
 * so binary floating point never leaks out as `0.30000000000000004`.
 */

/** The number of decimal places a number is written with (handles `1e-7`). */
function decimals(n: number): number {
	if (!Number.isFinite(n)) return 0;
	const [mantissa, exponent] = String(n).split('e');
	const fraction = mantissa.split('.')[1]?.length ?? 0;
	return Math.max(0, fraction - Number(exponent ?? 0));
}

/** Decimal places that every value on the `min + k * step` grid fits in. */
export function stepPrecision(min: number, step: number): number {
	return Math.max(decimals(min), decimals(step));
}

/** Rounds away floating-point noise to the grid's precision. */
export function roundToStep(value: number, min: number, step: number): number {
	return Number(value.toFixed(Math.min(100, stepPrecision(min, step))));
}

/**
 * Snaps a raw value to the nearest step counted from `min`, kept within
 * `[min, max]`. When `max` is off the grid, the highest reachable value is
 * the last step below it, as with a native range input.
 */
export function snapToStep(raw: number, min: number, max: number, step: number): number {
	if (!(step > 0) || !(max > min)) return Math.min(max, Math.max(min, raw));
	const clamped = Math.min(max, Math.max(min, raw));
	const steps = Math.round((clamped - min) / step);
	const snapped = roundToStep(min + steps * step, min, step);
	return snapped > max ? roundToStep(min + (steps - 1) * step, min, step) : snapped;
}

/** The number of whole steps between `min` and `max` (ticks are this plus one). */
export function stepCount(min: number, max: number, step: number): number {
	if (!(step > 0) || !(max > min)) return 0;
	// Round the quotient before flooring, so 1 / 0.1 = 9.999999999999998
	// still counts ten steps.
	return Math.floor(Number(((max - min) / step).toFixed(9)));
}

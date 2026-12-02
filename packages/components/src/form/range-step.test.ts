/**
 * Range snaps pointer positions to its step grid. The grid counts from `min`
 * (as a native range input does), and the arithmetic must not leak binary
 * floating point into the value a consumer receives.
 */
import { describe, expect, it } from 'vitest';
import { roundToStep, snapToStep, stepCount } from './range-step.js';

describe('snapToStep', () => {
	it('counts steps from min, not from zero', () => {
		// min 1, step 2: the grid is 1, 3, 5, … so 4 is not a valid value
		expect(snapToStep(4.2, 1, 9, 2)).toBe(5);
		expect(snapToStep(3.9, 1, 9, 2)).toBe(3);
		expect(snapToStep(1, 1, 9, 2)).toBe(1);
	});

	it('returns clean decimals for fractional steps', () => {
		expect(snapToStep(0.31, 0, 1, 0.1)).toBe(0.3);
		expect(snapToStep(0.7, 0, 1, 0.1)).toBe(0.7);
		expect(snapToStep(0.29, 0, 1, 0.01)).toBe(0.29);
	});

	it('keeps the precision of an off-grid min', () => {
		expect(snapToStep(0.2, 0.05, 1, 0.1)).toBe(0.25);
	});

	it('clamps to the range, and stops on the last step below an off-grid max', () => {
		expect(snapToStep(-5, 0, 10, 1)).toBe(0);
		expect(snapToStep(50, 0, 10, 1)).toBe(10);
		// max 10, step 3: the grid ends at 9
		expect(snapToStep(10, 0, 10, 3)).toBe(9);
	});

	it('reaches max when it sits on a fractional grid', () => {
		expect(snapToStep(0.3, 0, 0.3, 0.1)).toBe(0.3);
		expect(snapToStep(1, 0, 1, 0.1)).toBe(1);
	});
});

describe('stepCount', () => {
	it('counts every step, including the last one floating point would drop', () => {
		// (1 - 0) / 0.1 is 9.999999999999998 in binary floating point
		expect(stepCount(0, 1, 0.1)).toBe(10);
		expect(stepCount(0, 0.3, 0.1)).toBe(3);
		expect(stepCount(0, 100, 1)).toBe(100);
		expect(stepCount(1, 9, 2)).toBe(4);
	});

	it('counts whole steps only when max is off the grid', () => {
		expect(stepCount(0, 10, 3)).toBe(3);
	});
});

describe('roundToStep', () => {
	it('strips floating-point noise from tick values', () => {
		expect(roundToStep(0 + 3 * 0.1, 0, 0.1)).toBe(0.3);
		expect(roundToStep(0.05 + 2 * 0.1, 0.05, 0.1)).toBe(0.25);
	});
});

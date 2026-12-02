import { describe, expect, it } from 'vitest';
import { addMonthsClamped } from './calendar-dates.js';

const ymd = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()];

describe('addMonthsClamped (Calendar PageUp / PageDown)', () => {
	it('clamps to the end of a shorter month instead of overflowing', () => {
		// new Date(2026, 1, 31) is March 3, which is where PageUp used to land
		expect(ymd(addMonthsClamped(new Date(2026, 2, 31), -1))).toEqual([2026, 2, 28]);
		expect(ymd(addMonthsClamped(new Date(2026, 2, 31), 1))).toEqual([2026, 4, 30]);
		expect(ymd(addMonthsClamped(new Date(2028, 0, 31), 1))).toEqual([2028, 2, 29]);
	});

	it('keeps the day when the target month is long enough', () => {
		expect(ymd(addMonthsClamped(new Date(2026, 4, 15), -1))).toEqual([2026, 4, 15]);
		expect(ymd(addMonthsClamped(new Date(2026, 0, 31), 2))).toEqual([2026, 3, 31]);
	});

	it('crosses year boundaries both ways', () => {
		expect(ymd(addMonthsClamped(new Date(2026, 0, 10), -1))).toEqual([2025, 12, 10]);
		expect(ymd(addMonthsClamped(new Date(2025, 11, 31), 2))).toEqual([2026, 2, 28]);
	});

	it('moves a year at a time for Shift+PageUp / PageDown, clamping Feb 29', () => {
		expect(ymd(addMonthsClamped(new Date(2028, 1, 29), 12))).toEqual([2029, 2, 28]);
		expect(ymd(addMonthsClamped(new Date(2028, 1, 29), -12))).toEqual([2027, 2, 28]);
		expect(ymd(addMonthsClamped(new Date(2026, 6, 4), 12))).toEqual([2027, 7, 4]);
	});
});

/**
 * Moves a date by whole months, keeping the day of the month but clamping it
 * to the target month's length. `new Date(y, m + 1, 31)` overflows into the
 * month after (Mar 31 + 1 month = May 1); this lands on Apr 30 instead.
 */
export function addMonthsClamped(date: Date, months: number): Date {
	const target_month = date.getMonth() + months;
	// Day 0 of the following month is the last day of the target month
	const last_day = new Date(date.getFullYear(), target_month + 1, 0).getDate();
	return new Date(date.getFullYear(), target_month, Math.min(date.getDate(), last_day));
}

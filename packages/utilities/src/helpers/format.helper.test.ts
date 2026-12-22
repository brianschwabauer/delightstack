import { describe, expect, it } from 'vitest';
import {
	clamp,
	escapeHtml,
	formatBytes,
	formatDate,
	formatDuration,
	formatMoney,
	plural,
	relativeTime,
	slugify,
} from './format.helper.js';

const locale = 'en-US';

describe('formatDate', () => {
	it('shows month, day and year by default', () => {
		expect(formatDate(new Date(2026, 10, 3, 14), { locale })).toBe('Nov 3, 2026');
	});

	it('reads a date-only string as that calendar day, whatever the time zone', () => {
		expect(formatDate('2026-11-03', { locale })).toBe('Nov 3, 2026');
	});

	it('keeps the default format when only a time zone is given', () => {
		const at = Date.UTC(2026, 10, 3, 2);
		expect(formatDate(at, { locale, timeZone: 'America/New_York' })).toBe('Nov 2, 2026');
	});

	it('takes Intl options', () => {
		expect(formatDate('2026-11-03', { locale, month: 'long', day: 'numeric' })).toBe(
			'November 3',
		);
	});

	it('is empty for a missing or invalid date', () => {
		expect(formatDate(null)).toBe('');
		expect(formatDate('not a date')).toBe('');
	});
});

describe('relativeTime', () => {
	const now = new Date(2026, 10, 3, 12).getTime();
	const at = (ms: number, style?: Intl.RelativeTimeFormatStyle) =>
		relativeTime(now + ms, { now, locale, style });

	it('counts back and ahead', () => {
		expect(at(-20_000)).toBe('just now');
		expect(at(-5 * 60_000)).toBe('5 minutes ago');
		expect(at(-5 * 60_000, 'narrow')).toBe('5m ago');
		expect(at(3 * 3_600_000)).toBe('in 3 hours');
	});

	it('counts days on the calendar', () => {
		expect(relativeTime('2026-11-02', { now, locale })).toBe('yesterday');
		expect(relativeTime('2026-11-03', { now, locale })).toBe('today');
		expect(relativeTime(new Date(2026, 10, 1, 13), { now, locale })).toBe('2 days ago');
	});

	it('is the date after 30 days', () => {
		expect(relativeTime('2026-03-09', { now, locale })).toBe('Mar 9, 2026');
	});
});

describe('formatDuration', () => {
	it('shows the two largest units', () => {
		expect(formatDuration(0)).toBe('0s');
		expect(formatDuration(41_000)).toBe('41s');
		expect(formatDuration(8_040_000)).toBe('2h 14m');
		expect(formatDuration(7_200_000)).toBe('2h');
		expect(formatDuration(86_405_000)).toBe('1d');
	});

	it('shows a clock', () => {
		expect(formatDuration(102_000, { clock: true })).toBe('1:42');
		expect(formatDuration(8_045_000, { clock: true })).toBe('2:14:05');
	});
});

describe('formatBytes', () => {
	it('picks the unit', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(999)).toBe('999 B');
		expect(formatBytes(5 * 1024 * 1024, { locale })).toBe('5 MB');
		expect(formatBytes(1.5 * 1024 * 1024, { locale })).toBe('1.5 MB');
		expect(formatBytes(412 * 1024, { locale })).toBe('412 KB');
	});

	it('moves up a unit rather than showing 1000 of one', () => {
		expect(formatBytes(1020 * 1024, { locale })).toBe('1 MB');
	});
});

describe('formatMoney', () => {
	it('drops empty cents', () => {
		expect(formatMoney(20, { locale })).toBe('$20');
		expect(formatMoney(19.5, { locale })).toBe('$19.50');
		expect(formatMoney(5, { locale, currency: 'EUR' })).toBe('€5');
	});
});

describe('plural, slugify, clamp and escapeHtml', () => {
	it('agrees with the count', () => {
		expect(plural(1, 'file')).toBe('1 file');
		expect(plural(0, 'file')).toBe('0 files');
		expect(plural(2, 'person', 'people')).toBe('2 people');
	});

	it('makes a slug', () => {
		expect(slugify("Sundae's Best Café!")).toBe('sundaes-best-cafe');
		expect(slugify('  --a  b--  ')).toBe('a-b');
		expect(slugify('one two three', 8)).toBe('one-two');
	});

	it('clamps', () => {
		expect([clamp(5, 0, 3), clamp(-1, 0, 3), clamp(2, 0, 3)]).toEqual([3, 0, 2]);
	});

	it('escapes HTML', () => {
		expect(escapeHtml(`<a href="x">Tom & 'Jo'</a>`)).toBe(
			'&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jo&#39;&lt;/a&gt;',
		);
	});
});

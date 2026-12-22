/** A moment in time: a Date, epoch milliseconds, or an ISO string */
export type DateValue = Date | number | string;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Reads a date. A `YYYY-MM-DD` string is that calendar day where the reader is, not
 * midnight UTC (which is the day before in the Americas) */
function readDate(value: DateValue | null | undefined): Date | undefined {
	if (value === null || value === undefined || value === '') return undefined;
	const day = typeof value === 'string' ? DATE_ONLY.exec(value) : null;
	const date = day ? new Date(+day[1], +day[2] - 1, +day[3]) : new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * A date as text: "Nov 3, 2026" unless the options ask for something else. Empty for a
 * missing or invalid date.
 *
 * On a server-rendered page pass `locale` and `timeZone`, or the server formats with its
 * own and the text changes on hydration.
 * @example formatDate(post.created_at, { month: 'long', day: 'numeric' }) // "November 3"
 */
export function formatDate(
	value: DateValue | null | undefined,
	options: Intl.DateTimeFormatOptions & { locale?: string } = {},
): string {
	const date = readDate(value);
	if (!date) return '';
	const { locale, ...format } = options;
	// A time zone on its own says where, not what to show
	const has_format = Object.keys(format).some((key) => key !== 'timeZone');
	return new Intl.DateTimeFormat(
		locale,
		has_format ? format : { ...format, dateStyle: 'medium' },
	).format(date);
}

/**
 * How long ago, or how far ahead: "just now", "5 minutes ago", "yesterday", "in 3 days".
 * Past 30 days it's the date. Empty for a missing or invalid date.
 * @example relativeTime(message.sent_at, { style: 'narrow' }) // "5m ago"
 */
export function relativeTime(
	value: DateValue | null | undefined,
	options: {
		/** The time to measure from. Pass `nowDate()` to keep the text fresh. @default now */
		now?: Date | number;
		/** "5 minutes ago", "5 min. ago" or "5m ago". @default 'long' */
		style?: Intl.RelativeTimeFormatStyle;
		locale?: string;
	} = {},
): string {
	const date = readDate(value);
	if (!date) return '';
	const now = new Date(options.now ?? Date.now());
	const delta = date.getTime() - now.getTime();
	const elapsed = Math.abs(delta);
	const is_day = typeof value === 'string' && DATE_ONLY.test(value);
	const format = new Intl.RelativeTimeFormat(options.locale, {
		numeric: 'auto',
		style: options.style ?? 'long',
	});
	if (!is_day) {
		if (elapsed < MINUTE) return delta > 0 ? 'in a moment' : 'just now';
		if (elapsed < HOUR) return format.format(Math.trunc(delta / MINUTE), 'minute');
		if (elapsed < DAY) return format.format(Math.trunc(delta / HOUR), 'hour');
	}
	// Days are calendar days: 11 pm last night is "yesterday" at 11:30 pm tonight
	const days = calendarDay(date) - calendarDay(now);
	if (Math.abs(days) <= 30) return format.format(days, 'day');
	return formatDate(date, { locale: options.locale });
}

/** The number of the calendar day in the reader's time zone, safe across clock changes */
function calendarDay(date: Date): number {
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}

/**
 * A length of time in ms: "2h 14m", "3d 6h", "41s", or "1:42" / "2:14:05" with `clock`.
 * Shows the two largest units.
 */
export function formatDuration(ms: number, options: { clock?: boolean } = {}): string {
	const total = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
	const seconds = total % 60;
	const minutes = Math.floor(total / 60) % 60;
	const hours = Math.floor(total / 3600);
	if (options.clock) {
		const pad = (part: number) => String(part).padStart(2, '0');
		return hours
			? `${hours}:${pad(minutes)}:${pad(seconds)}`
			: `${minutes}:${pad(seconds)}`;
	}
	const days = Math.floor(hours / 24);
	const parts: [number, string][] = [
		[days, 'd'],
		[hours % 24, 'h'],
		[minutes, 'm'],
		[seconds, 's'],
	];
	const first = parts.findIndex(([amount]) => amount > 0);
	if (first === -1) return '0s';
	return parts
		.slice(first, first + 2)
		.filter(([amount]) => amount > 0)
		.map(([amount, unit]) => amount + unit)
		.join(' ');
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** A file size: "0 B", "412 KB", "1.5 MB". Units of 1024, so a `5 * 1024 * 1024` limit
 * reads "5 MB" */
export function formatBytes(bytes: number, options: { locale?: string } = {}): string {
	let amount = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
	let unit = 0;
	// 1000 to 1023 of a unit moves up too, so the number never needs a fourth digit
	while (Math.round(amount) >= 1000 && unit < BYTE_UNITS.length - 1) {
		amount /= 1024;
		unit++;
	}
	const text = new Intl.NumberFormat(options.locale, {
		maximumFractionDigits: unit > 0 && amount < 10 ? 1 : 0,
	}).format(amount);
	return `${text} ${BYTE_UNITS[unit]}`;
}

/** An amount of money, without the cents when there are none: "$20", "$19.99" */
export function formatMoney(
	amount: number,
	options: { currency?: string; locale?: string } = {},
): string {
	return new Intl.NumberFormat(options.locale, {
		style: 'currency',
		currency: options.currency ?? 'USD',
		trailingZeroDisplay: 'stripIfInteger',
	} as Intl.NumberFormatOptions).format(amount);
}

/**
 * A count with its noun: "1 file", "3 files", "1,204 people"
 * @example plural(count, 'person', 'people')
 */
export function plural(count: number, one: string, many = `${one}s`): string {
	return `${new Intl.NumberFormat().format(count)} ${count === 1 ? one : many}`;
}

/** Text as part of a URL: "Sundae's Best Café!" becomes "sundaes-best-cafe" */
export function slugify(text: string, max_length = 80): string {
	return text
		.normalize('NFKD')
		.replace(/[\p{M}'’]/gu, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+/, '')
		.slice(0, max_length)
		.replace(/-+$/, '');
}

/** `value`, kept between `min` and `max` */
export function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

const HTML_ENTITIES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
};

/** Text made safe to put inside HTML, in content or in a quoted attribute */
export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]);
}

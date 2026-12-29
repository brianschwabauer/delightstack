import { DelightError } from '@delightstack/utilities';

/**
 * Checks for untrusted input (request bodies, Durable Object RPC arguments). Internal to
 * the package: the types modules build each type's validator from these, and the routes
 * check their bodies with them.
 *
 * Issues are collected rather than thrown one at a time, so a body with three bad fields
 * answers with all three, worded and coded the way zod worded them before.
 */

/** Where a value sits inside the checked input, e.g. `['response', 'id']` */
export type Path = (string | number)[];

/** One broken rule */
export interface Issue {
	path: Path;
	/** zod's issue code (`invalid_type`, `too_big`, ...), sent as each error's `detail` */
	code: string;
	message: string;
}

/**
 * Checks one value: pushes what is wrong with it onto `issues` and returns the value to
 * keep (trimmed, lowercased, defaulted). The return value is meaningless once an issue
 * was pushed: `parse()` throws before anyone reads it.
 */
export type Check<T> = (value: unknown, path: Path, issues: Issue[]) => T;

/** The type a check returns */
export type Checked<C> = C extends Check<infer T> ? T : never;

/** Runs a check and returns the value, or throws a 400 listing every broken rule */
export function parse<T>(check: Check<T>, value: unknown): T {
	const issues: Issue[] = [];
	const result = check(value, [], issues);
	if (issues.length) {
		const errors = issues.map((issue) => ({
			status: 400,
			detail: issue.code,
			message: `Invalid value for '${issue.path.map(String).join('.')}'. ${issue.message}.`,
		}));
		throw new DelightError({ message: errors[0].message, status: 400, errors });
	}
	return result;
}

/** An exported type's validator: call it to get the value back typed, or a 400 */
export interface Validator<T> {
	(value: unknown): T;
	/** The check itself, to nest this type inside another object's check */
	check: Check<T>;
}

export function validator<T>(check: Check<T>): Validator<T> {
	return Object.assign((value: unknown) => parse(check, value), { check });
}

/** The type name zod put in "received ..." */
function typeName(value: unknown): string {
	if (typeof value === 'number') return Number.isNaN(value) ? 'NaN' : 'number';
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	return typeof value;
}

function wrongType(expected: string, value: unknown, path: Path, issues: Issue[]) {
	issues.push({
		path,
		code: 'invalid_type',
		message: `Invalid input: expected ${expected}, received ${typeName(value)}`,
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Sets an own property even when the key is `__proto__`, which a plain assignment would treat as the prototype */
function setKey(target: Record<string, unknown>, key: string, value: unknown) {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

interface StringRules {
	/** Trim before the length rules (zod's `.trim()` placed before `.min()`/`.max()`) */
	trim?: boolean;
	/** Lowercase before the length rules */
	lowercase?: boolean;
	/** Minimum length in UTF-16 code units, as `String.length` counts */
	min?: number;
	/** Maximum length in UTF-16 code units, as `String.length` counts */
	max?: number;
	pattern?: RegExp;
}

export function string(rules: StringRules = {}): Check<string> {
	return (value, path, issues) => {
		if (typeof value !== 'string') {
			wrongType('string', value, path, issues);
			return '';
		}
		let text = value;
		if (rules.trim) text = text.trim();
		if (rules.lowercase) text = text.toLowerCase();
		if (rules.min !== undefined && text.length < rules.min) {
			issues.push({
				path,
				code: 'too_small',
				message: `Too small: expected string to have >=${rules.min} characters`,
			});
		}
		if (rules.max !== undefined && text.length > rules.max) {
			issues.push({
				path,
				code: 'too_big',
				message: `Too big: expected string to have <=${rules.max} characters`,
			});
		}
		if (rules.pattern && !rules.pattern.test(text)) {
			issues.push({
				path,
				code: 'invalid_format',
				message: `Invalid string: must match pattern ${rules.pattern}`,
			});
		}
		return text;
	};
}

/**
 * zod's default `z.email()` pattern, copied so the same addresses pass as before: one `@`,
 * no spaces or quotes, no leading dot or `..` in the local part, and a domain of dotted
 * labels ending in a TLD of two or more letters.
 */
const EMAIL_PATTERN =
	/^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

/** An email address. The format is checked as sent, then `lowercase` applies */
export function email(rules: { lowercase?: boolean } = {}): Check<string> {
	return (value, path, issues) => {
		if (typeof value !== 'string') {
			wrongType('string', value, path, issues);
			return '';
		}
		if (!EMAIL_PATTERN.test(value)) {
			issues.push({ path, code: 'invalid_format', message: 'Invalid email address' });
		}
		return rules.lowercase ? value.toLowerCase() : value;
	};
}

interface NumberRules {
	/** A safe integer only */
	int?: boolean;
	/** Inclusive minimum */
	min?: number;
	/** Exclusive minimum (zod's `.positive()` is `gt: 0`) */
	gt?: number;
}

/** A finite number: NaN and Infinity are refused, as zod refused them */
export function number(rules: NumberRules = {}): Check<number> {
	return (value, path, issues) => {
		if (typeof value !== 'number' || !Number.isFinite(value)) {
			wrongType('number', value, path, issues);
			return 0;
		}
		if (rules.int) {
			// Like zod, a fraction stops here; an integer past the safe range is only too big
			if (!Number.isInteger(value)) {
				wrongType('int', value, path, issues);
				return value;
			}
			if (value > Number.MAX_SAFE_INTEGER) {
				issues.push({
					path,
					code: 'too_big',
					message: `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`,
				});
			}
			if (value < Number.MIN_SAFE_INTEGER) {
				issues.push({
					path,
					code: 'too_small',
					message: `Too small: expected int to be >=${Number.MIN_SAFE_INTEGER}`,
				});
			}
		}
		if (rules.min !== undefined && value < rules.min) {
			issues.push({
				path,
				code: 'too_small',
				message: `Too small: expected number to be >=${rules.min}`,
			});
		}
		if (rules.gt !== undefined && value <= rules.gt) {
			issues.push({
				path,
				code: 'too_small',
				message: `Too small: expected number to be >${rules.gt}`,
			});
		}
		return value;
	};
}

/** One of the given strings */
export function oneOf<const T extends readonly string[]>(values: T): Check<T[number]> {
	return (value, path, issues) => {
		if (typeof value === 'string' && values.includes(value)) return value;
		const listed = values.map((option) => JSON.stringify(option));
		issues.push({
			path,
			code: 'invalid_value',
			message:
				listed.length === 1
					? `Invalid input: expected ${listed[0]}`
					: `Invalid option: expected one of ${listed.join('|')}`,
		});
		return values[0];
	};
}

/** Absent (`undefined`) is fine; anything else must pass `check` */
export function optional<T>(check: Check<T>): Check<T | undefined> {
	return (value, path, issues) =>
		value === undefined ? undefined : check(value, path, issues);
}

/** `null` is fine; anything else must pass `check` */
export function nullable<T>(check: Check<T>): Check<T | null> {
	return (value, path, issues) => (value === null ? null : check(value, path, issues));
}

export function array<T>(check: Check<T>): Check<T[]> {
	return (value, path, issues) => {
		if (!Array.isArray(value)) {
			wrongType('array', value, path, issues);
			return [];
		}
		return value.map((item: unknown, index) => check(item, [...path, index], issues));
	};
}

/** Issues about a value of the right type, which zod's unions still report as the answer */
const SOFT_CODES = new Set(['too_small', 'too_big', 'invalid_format']);

/**
 * The first check that passes wins. When none does and exactly one failed only on
 * `SOFT_CODES` (the value had that option's type, just out of range), its issues are the
 * answer; otherwise one `invalid_union` issue, as zod reported it.
 */
export function union<const C extends readonly Check<unknown>[]>(
	...checks: C
): Check<Checked<C[number]>> {
	return (value, path, issues) => {
		const near_misses: Issue[][] = [];
		for (const check of checks) {
			const own: Issue[] = [];
			const result = check(value, path, own);
			if (!own.length) return result as Checked<C[number]>;
			if (own.every((issue) => SOFT_CODES.has(issue.code))) near_misses.push(own);
		}
		if (near_misses.length === 1) issues.push(...near_misses[0]);
		else issues.push({ path, code: 'invalid_union', message: 'Invalid input' });
		return value as Checked<C[number]>;
	};
}

/** The checks for each known key of an object */
export type Shape = Record<string, Check<unknown>>;

/** The object type a shape produces */
export type ShapeOutput<S extends Shape> = { [K in keyof S]: Checked<S[K]> };

interface ObjectOptions {
	/**
	 * What happens to keys the shape doesn't name. `strip` (the default, as zod's
	 * `z.object()`) drops them, `keep` passes them through untouched (zod's
	 * `z.looseObject()`), and a check validates and keeps each one (zod's `.catchall()`).
	 */
	unknown_keys?: 'strip' | 'keep' | Check<unknown>;
}

/**
 * A plain object with the keys in `shape`. A key the shape marks optional that the input
 * leaves out stays out of the result, so spreading the result never writes `undefined`
 * over a stored value.
 */
export function object<S extends Shape>(
	shape: S,
	options: ObjectOptions = {},
): Check<ShapeOutput<S>> {
	return (value, path, issues) => {
		if (!isRecord(value)) {
			wrongType('object', value, path, issues);
			return {} as ShapeOutput<S>;
		}
		const unknown_keys = options.unknown_keys ?? 'strip';
		const result: Record<string, unknown> = unknown_keys === 'keep' ? { ...value } : {};
		for (const [key, check] of Object.entries(shape)) {
			const item = check(value[key], [...path, key], issues);
			if (item !== undefined || Object.hasOwn(value, key)) setKey(result, key, item);
		}
		if (typeof unknown_keys === 'function') {
			for (const [key, item] of Object.entries(value)) {
				if (!Object.hasOwn(shape, key)) {
					setKey(result, key, unknown_keys(item, [...path, key], issues));
				}
			}
		}
		return result as ShapeOutput<S>;
	};
}

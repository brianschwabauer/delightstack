import { describe, it, expect } from 'vitest';
import { DelightError } from '@delightstack/utilities';
import {
	array,
	email,
	nullable,
	number,
	object,
	oneOf,
	optional,
	parse,
	string,
	union,
	validator,
	type Check,
	type Issue,
} from './validate.js';

/** The issues a check finds in `value`, as `[path, code, message]` */
function issuesOf(check: Check<unknown>, value: unknown) {
	const issues: Issue[] = [];
	check(value, [], issues);
	return issues.map((issue) => [issue.path.join('.'), issue.code, issue.message]);
}

/** What a check returns for a value it accepts */
function valueOf<T>(check: Check<T>, value: unknown): T {
	const issues: Issue[] = [];
	const result = check(value, [], issues);
	expect(issues).toEqual([]);
	return result;
}

describe('string', () => {
	it('refuses anything but a string, naming what it got', () => {
		expect(issuesOf(string(), undefined)).toEqual([
			['', 'invalid_type', 'Invalid input: expected string, received undefined'],
		]);
		expect(issuesOf(string(), 5)[0][2]).toBe(
			'Invalid input: expected string, received number',
		);
		expect(issuesOf(string(), null)[0][2]).toBe(
			'Invalid input: expected string, received null',
		);
		expect(issuesOf(string(), [])[0][2]).toBe(
			'Invalid input: expected string, received array',
		);
		expect(issuesOf(string(), NaN)[0][2]).toBe(
			'Invalid input: expected string, received NaN',
		);
	});

	it('checks min and max length', () => {
		expect(issuesOf(string({ min: 1 }), '')).toEqual([
			['', 'too_small', 'Too small: expected string to have >=1 characters'],
		]);
		expect(issuesOf(string({ max: 3 }), 'abcd')).toEqual([
			['', 'too_big', 'Too big: expected string to have <=3 characters'],
		]);
		expect(valueOf(string({ min: 1, max: 3 }), 'abc')).toBe('abc');
	});

	it('trims and lowercases before the length rules', () => {
		expect(valueOf(string({ trim: true, lowercase: true, max: 3 }), '  AbC  ')).toBe(
			'abc',
		);
		expect(issuesOf(string({ trim: true, min: 1 }), '   ')[0][1]).toBe('too_small');
	});

	it('checks a pattern', () => {
		expect(issuesOf(string({ pattern: /^a+$/ }), 'b')).toEqual([
			['', 'invalid_format', 'Invalid string: must match pattern /^a+$/'],
		]);
	});
});

describe('email', () => {
	it.each(['a@b.co', 'A.B+tag@sub.example.org', "o'neil_1-x@mail-host.io"])(
		'accepts %s',
		(value) => {
			expect(valueOf(email(), value)).toBe(value);
		},
	);

	it.each([
		'a@b',
		'a b@c.co',
		'a@@b.co',
		'.a@b.co',
		'a..b@c.co',
		'a@b.c',
		' a@b.co',
		'ab.co',
	])('refuses %s', (value) => {
		expect(issuesOf(email(), value)).toEqual([
			['', 'invalid_format', 'Invalid email address'],
		]);
	});

	it('lowercases after checking the format', () => {
		expect(valueOf(email({ lowercase: true }), 'Me@Example.COM')).toBe('me@example.com');
	});
});

describe('number', () => {
	it('refuses NaN and Infinity', () => {
		expect(issuesOf(number(), Infinity)[0][1]).toBe('invalid_type');
		expect(issuesOf(number(), NaN)[0][2]).toBe(
			'Invalid input: expected number, received NaN',
		);
		expect(issuesOf(number(), '1')[0][1]).toBe('invalid_type');
	});

	it('checks integers, stopping at a fraction', () => {
		expect(issuesOf(number({ int: true, min: 0 }), -1.5)).toEqual([
			['', 'invalid_type', 'Invalid input: expected int, received number'],
		]);
		expect(issuesOf(number({ int: true }), 2 ** 60)).toEqual([
			['', 'too_big', `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`],
		]);
		expect(valueOf(number({ int: true }), 7)).toBe(7);
	});

	it('checks inclusive and exclusive minimums', () => {
		expect(issuesOf(number({ min: 0 }), -1)).toEqual([
			['', 'too_small', 'Too small: expected number to be >=0'],
		]);
		expect(issuesOf(number({ gt: 0 }), 0)).toEqual([
			['', 'too_small', 'Too small: expected number to be >0'],
		]);
		expect(valueOf(number({ min: 0 }), 0)).toBe(0);
	});
});

describe('oneOf', () => {
	it('takes only the listed strings', () => {
		expect(valueOf(oneOf(['a', 'b']), 'b')).toBe('b');
		expect(issuesOf(oneOf(['a', 'b']), 'c')).toEqual([
			['', 'invalid_value', 'Invalid option: expected one of "a"|"b"'],
		]);
		expect(issuesOf(oneOf(['public-key']), 'x')).toEqual([
			['', 'invalid_value', 'Invalid input: expected "public-key"'],
		]);
	});
});

describe('optional and nullable', () => {
	it('lets undefined through optional, but not null', () => {
		expect(valueOf(optional(string()), undefined)).toBeUndefined();
		expect(issuesOf(optional(string()), null)[0][1]).toBe('invalid_type');
	});

	it('lets null through nullable', () => {
		expect(valueOf(nullable(string()), null)).toBeNull();
		expect(issuesOf(nullable(string()), 1)[0][1]).toBe('invalid_type');
	});
});

describe('array', () => {
	it('checks each item, with its index in the path', () => {
		expect(valueOf(array(string()), ['a'])).toEqual(['a']);
		expect(issuesOf(array(string()), ['a', 2])).toEqual([
			['1', 'invalid_type', 'Invalid input: expected string, received number'],
		]);
		expect(issuesOf(array(string()), 'a')[0][2]).toBe(
			'Invalid input: expected array, received string',
		);
	});
});

describe('union', () => {
	const permission = union(number({ int: true, min: 0 }), array(string()));

	it('returns the first option that passes', () => {
		expect(valueOf(permission, 3)).toEqual(3);
		expect(valueOf(permission, ['a'])).toEqual(['a']);
	});

	it("reports the one option the value had the type of, when it's only out of range", () => {
		expect(issuesOf(permission, -1)).toEqual([
			['', 'too_small', 'Too small: expected number to be >=0'],
		]);
	});

	it('otherwise reports one invalid_union', () => {
		expect(issuesOf(permission, 'x')).toEqual([['', 'invalid_union', 'Invalid input']]);
		expect(issuesOf(permission, 1.5)).toEqual([['', 'invalid_union', 'Invalid input']]);
	});
});

describe('object', () => {
	const shape = { name: string(), nick: optional(string()) };

	it('strips keys the shape does not name', () => {
		expect(valueOf(object(shape), { name: 'a', admin: true })).toEqual({ name: 'a' });
	});

	it('leaves an absent optional key out of the result', () => {
		expect(Object.keys(valueOf(object(shape), { name: 'a' }))).toEqual(['name']);
	});

	it("keeps unknown keys with 'keep'", () => {
		expect(
			valueOf(object(shape, { unknown_keys: 'keep' }), { name: 'a', extra: 1 }),
		).toEqual({
			name: 'a',
			extra: 1,
		});
	});

	it('checks unknown keys with a check, after the known ones', () => {
		const loose = object(shape, { unknown_keys: optional(string()) });
		expect(valueOf(loose, { name: 'a', extra: 'b' })).toEqual({ name: 'a', extra: 'b' });
		expect(issuesOf(loose, { name: 1, extra: 2 }).map(([path]) => path)).toEqual([
			'name',
			'extra',
		]);
	});

	it('keeps an unknown __proto__ key as data, not as the prototype', () => {
		const result = valueOf(
			object({}, { unknown_keys: optional(object({ polluted: number() })) }),
			JSON.parse('{"__proto__": {"polluted": 1}}'),
		);
		expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
		expect(Object.keys(result)).toEqual(['__proto__']);
	});

	it('reports every bad field, nested paths joined by dots', () => {
		const nested = object({ a: string(), inner: object({ b: number() }) });
		expect(issuesOf(nested, { inner: {} })).toEqual([
			['a', 'invalid_type', 'Invalid input: expected string, received undefined'],
			['inner.b', 'invalid_type', 'Invalid input: expected number, received undefined'],
		]);
	});

	it('refuses anything but a plain object', () => {
		for (const value of [null, [], 'x', 1]) {
			expect(issuesOf(object(shape), value)[0][1]).toBe('invalid_type');
		}
	});
});

describe('parse and validator', () => {
	const check = object({ email: email(), name: string({ max: 3 }) });

	it('returns the checked value', () => {
		expect(parse(check, { email: 'a@b.co', name: 'Ada', extra: 1 })).toEqual({
			email: 'a@b.co',
			name: 'Ada',
		});
	});

	it('throws a 400 with every broken rule, the first as the message', () => {
		let thrown: unknown;
		try {
			parse(check, { email: 'nope', name: 'Adalyn' });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(DelightError);
		expect((thrown as DelightError).toJSON()).toEqual({
			status: 400,
			message: "Invalid value for 'email'. Invalid email address.",
			errors: [
				{
					status: 400,
					detail: 'invalid_format',
					message: "Invalid value for 'email'. Invalid email address.",
				},
				{
					status: 400,
					detail: 'too_big',
					message:
						"Invalid value for 'name'. Too big: expected string to have <=3 characters.",
				},
			],
		});
	});

	it('makes a callable validator that also nests by its check', () => {
		const Name = validator(string({ max: 3 }));
		expect(Name('Ada')).toBe('Ada');
		expect(() => Name('Adalyn')).toThrow(DelightError);
		expect(valueOf(object({ name: Name.check }), { name: 'Ada' })).toEqual({
			name: 'Ada',
		});
	});
});

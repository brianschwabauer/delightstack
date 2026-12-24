import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	DelightError,
	parseSchema,
	publicError,
	readJson,
	SERVER_ERROR_MESSAGE,
} from './error.helper.js';

/**
 * What a DelightError looks like after a Workers RPC hop (a Durable Object
 * method call, a service binding): workerd rebuilds it as a plain Error and
 * copies its own enumerable properties, but not its prototype.
 */
function afterRpc(options: {
	message: string;
	status: number;
	code?: string;
	detail?: string;
}) {
	const error = new Error(options.message);
	error.name = 'DelightError';
	Object.assign(error, {
		status: options.status,
		code: options.code,
		detail: options.detail,
		errors: [],
	});
	return error;
}

describe('DelightError.from', () => {
	it('keeps the status, code and detail of an error that crossed an RPC boundary', () => {
		const err = DelightError.from(
			afterRpc({
				message: 'Incorrect email or password',
				status: 401,
				code: 'invalid_credentials',
			}),
		);
		expect(err.status).toBe(401);
		expect(err.code).toBe('invalid_credentials');
		expect(err.message).toBe('Incorrect email or password');
	});

	it('still defaults a plain Error to 500', () => {
		expect(DelightError.from(new Error('boom')).status).toBe(500);
	});

	it('lets a transferable() JSON envelope win over own properties', () => {
		const envelope = DelightError.transferable({
			message: 'Nope',
			status: 409,
			code: 'conflict',
		});
		const crossed = new Error(envelope.message);
		Object.assign(crossed, { status: 500 });
		const err = DelightError.from(crossed);
		expect(err.status).toBe(409);
		expect(err.code).toBe('conflict');
		expect(err.message).toBe('Nope');
	});

	it('returns the same instance for a real DelightError', () => {
		const original = DelightError.notFound('Missing');
		expect(DelightError.from(original)).toBe(original);
	});
});

/**
 * The shape zod 4 gives a validation error: an Error named 'ZodError' whose
 * `issues` carry a code, a path and a message. Built by hand so the test does
 * not depend on zod.
 */
function zodLikeError(issues: { code: string; path: PropertyKey[]; message: string }[]) {
	const error = new Error(JSON.stringify(issues, null, 2));
	error.name = 'ZodError';
	Object.assign(error, { issues });
	return error;
}

describe('DelightError.from with a Zod error', () => {
	it('turns each issue into a 400 field error', () => {
		const err = DelightError.from(
			zodLikeError([
				{
					code: 'invalid_type',
					path: ['email'],
					message: 'Invalid input: expected string',
				},
				{ code: 'too_small', path: ['profile', 'age', 0], message: 'Too small' },
			]),
		);
		expect(err.status).toBe(400);
		expect(err.message).toBe(
			"Invalid value for 'email'. Invalid input: expected string.",
		);
		expect(err.errors).toEqual([
			{
				status: 400,
				detail: 'invalid_type',
				message: "Invalid value for 'email'. Invalid input: expected string.",
			},
			{
				status: 400,
				detail: 'too_small',
				message: "Invalid value for 'profile.age.0'. Too small.",
			},
		]);
	});

	it('does not treat an arbitrary error named ZodError without issues as one', () => {
		const error = new Error('boom');
		error.name = 'ZodError';
		const err = DelightError.from(error);
		expect(err.status).toBe(500);
		expect(err.message).toBe('boom');
	});
});

describe('parseSchema', () => {
	it('returns the parsed value', () => {
		const schema = { parse: (value: unknown) => ({ id: String(value) }) };
		expect(parseSchema(schema, 5)).toEqual({ id: '5' });
	});

	it('rethrows a validation error as a 400 DelightError', () => {
		const schema = {
			parse: (): never => {
				throw zodLikeError([{ code: 'invalid_type', path: ['id'], message: 'Required' }]);
			},
		};
		expect(() => parseSchema(schema, {})).toThrow(DelightError);
		try {
			parseSchema(schema, {});
		} catch (error) {
			expect((error as DelightError).status).toBe(400);
			expect((error as DelightError).message).toBe("Invalid value for 'id'. Required.");
		}
	});
});

describe('publicError', () => {
	afterEach(() => vi.restoreAllMocks());

	it('replaces a server failure and logs the original', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new DelightError({
			message: 'no such column: secret_total',
			status: 503,
			code: 'db_down',
			detail: 'SELECT secret_total FROM post',
			errors: [{ message: 'inner', status: 500 }],
		});

		expect(publicError(failure, 'test').toJSON()).toEqual({
			message: SERVER_ERROR_MESSAGE,
			status: 503,
			code: 'db_down',
		});
		expect(log).toHaveBeenCalledWith('[test]', failure);
	});

	it('treats an error with no status as a server failure', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(publicError(new TypeError('x is undefined'), 'test').toJSON()).toEqual({
			message: SERVER_ERROR_MESSAGE,
			status: 500,
		});
	});

	it("leaves the caller's own mistakes alone and logs nothing", () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const err = DelightError.badRequest('Name is required', {
			code: 'name',
			detail: 'd',
		});
		expect(publicError(err, 'test')).toBe(err);
		expect(log).not.toHaveBeenCalled();
	});
});

describe('readJson', () => {
	const request = (body: string) =>
		new Request('https://app.test/', { method: 'POST', body });

	it('returns the parsed body', async () => {
		expect(await readJson(request('{"a":1}'))).toEqual({ a: 1 });
	});

	it.each(['{"a":', '', 'a=1'])('answers a 400 for %j', async (body) => {
		await expect(readJson(request(body))).rejects.toMatchObject({
			status: 400,
			code: 'invalid_json',
			message: "The request couldn't be read.",
		});
	});
});

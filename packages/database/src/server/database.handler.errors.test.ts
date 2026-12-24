import { describe, it, expect, vi, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { DelightError, SERVER_ERROR_MESSAGE } from '@delightstack/utilities';
import { createDatabaseHandle } from './database.handler.js';
import { Database } from '../schema/schema.js';

// What the CRUD and sync routes answer when something goes wrong: a failure of the
// server never sends its own text, a mistake of the caller keeps its message.

const tables = {
	doc: Database.table('doc', (s) => ({ id: s.primaryKey(), title: s.string() })),
};

async function send(
	database: Record<string, unknown> | undefined,
	method: string,
	path: string,
	body?: string,
) {
	const handle = createDatabaseHandle({ getDatabase: () => database as never, tables });
	const event = {
		url: new URL(`http://localhost${path}`),
		request: new Request(`http://localhost${path}`, { method, body }),
		locals: { session: {} },
	} as unknown as RequestEvent;
	const response = await handle({ event, resolve: () => new Response() } as never);
	return { status: response.status, body: (await response.json()) as unknown };
}

afterEach(() => vi.restoreAllMocks());

describe('createDatabaseHandle — errors', () => {
	const failure = new Error('no such column: doc.secret: SQLITE_ERROR');
	const fail = () => {
		throw failure;
	};

	it.each([
		['GET', '/api/doc', undefined],
		['GET', '/api/doc/1', undefined],
		['POST', '/api/doc', '{"title":"a"}'],
		['PATCH', '/api/doc/1', '{"title":"a"}'],
		['DELETE', '/api/doc/1', undefined],
		['POST', '/api/sync', '{}'],
	])('%s %s keeps a failure of the server to itself', async (method, path, body) => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const database = {
			list: fail,
			get: fail,
			create: fail,
			update: fail,
			delete: fail,
			sync: fail,
		};
		const result = await send(database, method, path, body);
		expect(result).toEqual({
			status: 500,
			body: { status: 500, message: SERVER_ERROR_MESSAGE },
		});
		expect(log).toHaveBeenCalledWith('[@delightstack/database]', failure);
	});

	it('answers the same when there is no database', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect((await send(undefined, 'GET', '/api/doc')).body).toEqual({
			status: 500,
			message: SERVER_ERROR_MESSAGE,
		});
	});

	it("keeps the message and code of the caller's mistake", async () => {
		const get = () => {
			throw DelightError.notFound('doc not found', { code: 'missing' });
		};
		expect(await send({ get }, 'GET', '/api/doc/1')).toEqual({
			status: 404,
			body: { status: 404, message: 'doc not found', code: 'missing' },
		});
	});

	it.each([
		['POST', '/api/doc'],
		['PATCH', '/api/doc/1'],
		['POST', '/api/sync'],
	])('%s %s with broken JSON is a 400', async (method, path) => {
		const database = { get: vi.fn(), create: vi.fn(), update: vi.fn(), sync: vi.fn() };
		expect(await send(database, method, path, '{"title":')).toEqual({
			status: 400,
			body: {
				status: 400,
				code: 'invalid_json',
				message: "The request couldn't be read.",
			},
		});
		expect(database.create).not.toHaveBeenCalled();
		expect(database.update).not.toHaveBeenCalled();
		expect(database.sync).not.toHaveBeenCalled();
	});

	it('an update body that is a list is a 400', async () => {
		const update = vi.fn();
		const result = await send({ get: vi.fn(), update }, 'PATCH', '/api/doc/1', '[1]');
		expect(result.status).toBe(400);
		expect(update).not.toHaveBeenCalled();
	});
});

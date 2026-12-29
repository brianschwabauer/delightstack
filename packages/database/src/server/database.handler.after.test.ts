import { describe, it, expect, vi, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDatabaseHandle } from './database.handler.js';
import { Database } from '../schema/schema.js';

// An `after*` hook runs once the database has committed. If it throws, the client
// must still hear that the write happened, or its outbox retries the write.

const tables = {
	doc: Database.table('doc', (s) => ({ id: s.primaryKey(), title: s.string() })),
};

afterEach(() => vi.restoreAllMocks());

async function send(
	handle: ReturnType<typeof createDatabaseHandle>,
	method: string,
	path: string,
	body?: string,
) {
	const event = {
		url: new URL(`http://localhost${path}`),
		request: new Request(`http://localhost${path}`, { method, body }),
		locals: { session: { user_id: 'user_1' } },
	} as unknown as RequestEvent;
	const response = await handle({ event, resolve: () => new Response() } as never);
	const text = await response.text();
	return { status: response.status, body: text ? (JSON.parse(text) as unknown) : null };
}

describe('createDatabaseHandle — a throwing after hook', () => {
	const failure = new Error('notification service down');
	const fail = () => {
		throw failure;
	};
	const database = {
		list: vi.fn(),
		get: vi.fn(),
		create: vi.fn(async () => ({ id: '1', title: 'a' })),
		update: vi.fn(async () => ({ id: '1', title: 'b' })),
		delete: vi.fn(async () => {}),
	};
	const handle = createDatabaseHandle({
		getDatabase: () => database,
		tables,
		hooks: { doc: { afterCreate: fail, afterUpdate: fail, afterDelete: fail } },
	});

	it.each([
		['afterCreate', 'POST', '/api/doc', '{"title":"a"}', 200, { id: '1', title: 'a' }],
		['afterUpdate', 'PATCH', '/api/doc/1', '{"title":"b"}', 200, { id: '1', title: 'b' }],
		['afterDelete', 'DELETE', '/api/doc/1', undefined, 204, null],
	])(
		'%s: the committed result still goes back, and the error is logged',
		async (hook, method, path, body, status, result) => {
			const log = vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await send(handle, method, path, body)).toEqual({ status, body: result });
			expect(log).toHaveBeenCalledWith(
				`[@delightstack/database] ${hook} failed for 'doc'`,
				failure,
			);
		},
	);
});

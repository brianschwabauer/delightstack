import { describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDatabaseHandle } from './database.handler.js';
import { Database } from '../schema/schema.js';

// `requireAuth` (the default) covers reads too: a list or a get returns whole rows,
// so without a session it is refused before any hook or database call.

const tables = {
	doc: Database.table('doc', (s) => ({ id: s.primaryKey(), title: s.string() })),
};

function database() {
	return {
		list: vi.fn(async () => ({ items: [{ id: '1', title: 'a' }] })),
		get: vi.fn(async () => ({ id: '1', title: 'a' })),
		create: vi.fn(),
		update: vi.fn(),
		delete: vi.fn(),
	};
}

async function read(
	handle: ReturnType<typeof createDatabaseHandle>,
	path: string,
	session: unknown,
) {
	const event = {
		url: new URL(`http://localhost${path}`),
		request: new Request(`http://localhost${path}`),
		locals: session ? { session } : {},
	} as unknown as RequestEvent;
	const response = await handle({ event, resolve: () => new Response() } as never);
	return { status: response.status, body: (await response.json()) as unknown };
}

describe('createDatabaseHandle — requireAuth on reads', () => {
	it.each(['/api/doc', '/api/doc?sparse=false', '/api/doc/1'])(
		'GET %s without a session is a 401 before any hook runs',
		async (path) => {
			const db = database();
			const beforeList = vi.fn();
			const beforeGet = vi.fn();
			const handle = createDatabaseHandle({
				getDatabase: () => db,
				tables,
				hooks: { doc: { beforeList, beforeGet } },
			});
			expect(await read(handle, path, undefined)).toEqual({
				status: 401,
				body: { status: 401, message: 'Unauthorized', code: 'unauthorized' },
			});
			expect(beforeList).not.toHaveBeenCalled();
			expect(beforeGet).not.toHaveBeenCalled();
			expect(db.list).not.toHaveBeenCalled();
			expect(db.get).not.toHaveBeenCalled();
		},
	);

	it('GET list and get with a session succeed', async () => {
		const db = database();
		const handle = createDatabaseHandle({ getDatabase: () => db, tables });
		const session = { user_id: 'user_1' };
		expect(await read(handle, '/api/doc', session)).toEqual({
			status: 200,
			body: { items: [{ id: '1', title: 'a' }] },
		});
		expect(await read(handle, '/api/doc/1', session)).toEqual({
			status: 200,
			body: { id: '1', title: 'a' },
		});
	});

	it('with requireAuth: false reads are public', async () => {
		const db = database();
		const handle = createDatabaseHandle({
			getDatabase: () => db,
			tables,
			requireAuth: false,
		});
		expect((await read(handle, '/api/doc', undefined)).status).toBe(200);
		expect((await read(handle, '/api/doc/1', undefined)).status).toBe(200);
	});
});

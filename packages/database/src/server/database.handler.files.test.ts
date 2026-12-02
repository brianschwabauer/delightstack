import { describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDatabaseHandle } from './database.handler.js';
import { Database } from '../schema/schema.js';

// Client-written file references over the HTTP routes. The database RPC is a
// stub: what is under test is whether a write naming a store or key the field
// does not allow ever reaches `db.create()` / `db.update()`.

const docTable = Database.table('doc', (s) => ({
	id: s.primaryKey(),
	title: s.string(),
	// No `stores`: a client may not name a store at all
	cover: s.file({ store: 'MEDIA' }).optional(),
	attachment: s
		.file({ store: 'MEDIA', stores: ['MEDIA', 'ARCHIVE'], key_prefix: 'uploads/' })
		.optional(),
	meta: s
		.object({
			scan: s.file({ store: 'MEDIA', key_prefix: 'scans/' }).optional(),
		})
		.optional(),
	gallery: s
		.array(s.file({ store: 'MEDIA', stores: ['MEDIA'], key_prefix: 'gallery/' }))
		.optional(),
}));

const tables = { doc: docTable as unknown as Database.Table };

function createDatabase() {
	return {
		create: vi.fn((_type: string, data: unknown) => ({
			id: 'doc_1',
			...(data as object),
		})),
		get: vi.fn(() => ({ id: 'doc_1', title: 'Existing' })),
		list: vi.fn(),
		update: vi.fn((_type: string, id: string, data: unknown) => ({
			id,
			...(data as object),
		})),
		delete: vi.fn(),
	};
}

function requestEvent(
	method: 'POST' | 'PATCH',
	path: string,
	body: unknown,
): RequestEvent {
	return {
		url: new URL(`http://localhost${path}`),
		request: new Request(`http://localhost${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
		locals: { session: { user_id: 'user_1' } },
	} as unknown as RequestEvent;
}

async function send(
	handle: ReturnType<typeof createDatabaseHandle>,
	method: 'POST' | 'PATCH',
	path: string,
	body: unknown,
) {
	const response = await handle({
		event: requestEvent(method, path, body),
		resolve: async () => new Response(null, { status: 404 }),
	} as never);
	return {
		status: response.status,
		body: (await response.json()) as Record<string, unknown>,
	};
}

const ref = (key: string, store?: string) => ({
	key,
	size: 10,
	mime: 'image/png',
	...(store ? { store } : {}),
});

describe('createDatabaseHandle — client file references', () => {
	it('carries `stores` and `key_prefix` into the table’s file-field config', () => {
		expect(docTable.config.file_fields.attachment).toEqual({
			store: 'MEDIA',
			stores: ['MEDIA', 'ARCHIVE'],
			key_prefix: 'uploads/',
		});
		expect(docTable.config.file_fields['meta.scan']).toEqual({
			store: 'MEDIA',
			key_prefix: 'scans/',
		});
	});
	it('rejects a create whose reference names a store when the field lists none', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		const result = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			cover: ref('cover.png', 'OTHER_TENANT'),
		});

		expect(result.status).toBe(400);
		expect(result.body.code).toBe('file_store_not_allowed');
		expect(database.create).not.toHaveBeenCalled();
	});

	it('rejects a store outside `stores` and accepts one inside it', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		const rejected = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			attachment: ref('uploads/a.pdf', 'SECRETS'),
		});
		expect(rejected.status).toBe(400);
		expect(rejected.body.code).toBe('file_store_not_allowed');
		expect(database.create).not.toHaveBeenCalled();

		const accepted = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			attachment: ref('uploads/a.pdf', 'ARCHIVE'),
		});
		expect(accepted.status).toBe(200);
		expect(database.create).toHaveBeenCalledTimes(1);
	});

	it('accepts the field’s own default store, as a round-tripped reference carries it', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		const created = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			cover: ref('cover.png', 'MEDIA'),
			meta: { scan: ref('scans/scan.png', 'MEDIA') },
		});
		expect(created.status).toBe(200);

		const updated = await send(handle, 'PATCH', '/api/doc/doc_1', {
			cover: ref('cover2.png', 'MEDIA'),
		});
		expect(updated.status).toBe(200);
	});

	it('rejects a key outside `key_prefix`', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		const result = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			attachment: ref('tenant_b/private.pdf'),
		});

		expect(result.status).toBe(400);
		expect(result.body.code).toBe('file_key_not_allowed');
		expect(database.create).not.toHaveBeenCalled();
	});

	it('leaves a reference without a store override and with an allowed key alone', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		const result = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			cover: ref('anything/at/all.png'),
			attachment: ref('uploads/a.pdf'),
		});

		expect(result.status).toBe(200);
		expect(database.create).toHaveBeenCalledTimes(1);
	});

	it('checks references nested in objects and arrays', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		const nested = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			meta: { scan: ref('elsewhere/scan.png') },
		});
		expect(nested.status).toBe(400);
		expect(nested.body.code).toBe('file_key_not_allowed');

		const in_array = await send(handle, 'POST', '/api/doc', {
			title: 'A',
			gallery: [ref('gallery/1.png'), ref('gallery/2.png', 'ARCHIVE')],
		});
		expect(in_array.status).toBe(400);
		expect(in_array.body.code).toBe('file_store_not_allowed');

		expect(database.create).not.toHaveBeenCalled();
	});

	it('rejects an update that names a disallowed store or key, even as a partial reference', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({ getDatabase: () => database, tables });

		// An update merges a partial reference into the stored one, so a lone
		// `store` or `key` is enough to repoint the row.
		const store_only = await send(handle, 'PATCH', '/api/doc/doc_1', {
			cover: { store: 'OTHER_TENANT' },
		});
		expect(store_only.status).toBe(400);
		expect(store_only.body.code).toBe('file_store_not_allowed');

		const key_only = await send(handle, 'PATCH', '/api/doc/doc_1', {
			attachment: { key: 'tenant_b/private.pdf' },
		});
		expect(key_only.status).toBe(400);
		expect(key_only.body.code).toBe('file_key_not_allowed');

		const nested = await send(handle, 'PATCH', '/api/doc/doc_1', {
			meta: { scan: { key: 'elsewhere/scan.png' } },
		});
		expect(nested.status).toBe(400);
		expect(nested.body.code).toBe('file_key_not_allowed');

		expect(database.update).not.toHaveBeenCalled();

		const allowed = await send(handle, 'PATCH', '/api/doc/doc_1', {
			attachment: ref('uploads/b.pdf', 'MEDIA'),
		});
		expect(allowed.status).toBe(200);
		expect(database.update).toHaveBeenCalledTimes(1);
	});

	it('does not restrict what a beforeCreate or beforeUpdate hook writes', async () => {
		const database = createDatabase();
		const handle = createDatabaseHandle({
			getDatabase: () => database,
			tables,
			hooks: {
				doc: {
					beforeCreate: ({ data }) => ({
						...data,
						cover: ref('tenant_a/c.png', 'TENANT_A'),
					}),
					beforeUpdate: ({ data }) => ({
						...data,
						cover: ref('tenant_a/c.png', 'TENANT_A'),
					}),
				},
			},
		});

		const created = await send(handle, 'POST', '/api/doc', { title: 'A' });
		expect(created.status).toBe(200);
		expect(database.create.mock.calls[0]?.[1]).toMatchObject({
			cover: { store: 'TENANT_A' },
		});

		const updated = await send(handle, 'PATCH', '/api/doc/doc_1', { title: 'B' });
		expect(updated.status).toBe(200);
		expect(database.update.mock.calls[0]?.[2]).toMatchObject({
			cover: { store: 'TENANT_A' },
		});
	});
});

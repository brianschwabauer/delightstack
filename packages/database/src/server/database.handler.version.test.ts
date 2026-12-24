// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { DelightError } from '@delightstack/utilities';
import { createDatabaseHandle } from './database.handler.js';
import { DatabaseServer } from './db.server.js';
import { Database } from '../schema/schema.js';
import { createDurableObjectState } from '../search/__tests__/sqlite_harness.js';

// Two saves made from the same version of a row, over the real HTTP handler and real
// SQLite. The hook reads the row in one call and the write happens in another, so both
// saves can pass the hook; `version_fields` makes the second write notice.

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	},
}));

const tables = {
	document: Database.table('document', (s) => ({
		id: s.primaryKey(),
		title: s.string(),
		rev: s.number().optional(),
	})),
};

const open_states: ReturnType<typeof createDurableObjectState>[] = [];
afterEach(() => {
	while (open_states.length) open_states.pop()?.close();
	vi.restoreAllMocks();
});

function createServer() {
	const state = createDurableObjectState();
	open_states.push(state);
	return new DatabaseServer(
		tables as never,
		() => undefined,
		state.ctx as never,
		{} as never,
	) as unknown as DatabaseServer<typeof tables>;
}

/** Holds every caller until `count` of them have arrived */
function meetingPoint(count: number) {
	let open = () => {};
	const opened = new Promise<void>((resolve) => (open = resolve));
	return () => {
		if (--count === 0) open();
		return opened;
	};
}

/** The app's check: a save names the version it was made from, and raises it */
function beforeUpdate(both_read: () => Promise<void>) {
	return async (ctx: { data: Record<string, unknown>; existing: unknown }) => {
		const stored_rev = (ctx.existing as { rev?: number }).rev ?? 0;
		if (ctx.data.rev !== stored_rev) {
			throw new DelightError({ message: 'conflict', status: 409, code: 'app_conflict' });
		}
		await both_read();
		return { ...ctx.data, rev: stored_rev + 1 };
	};
}

async function save(
	handle: ReturnType<typeof createDatabaseHandle>,
	id: unknown,
	data: Record<string, unknown>,
) {
	const url = `http://localhost/api/document/${String(id)}`;
	const event = {
		url: new URL(url),
		request: new Request(url, { method: 'PATCH', body: JSON.stringify(data) }),
		locals: { session: {} },
	} as unknown as RequestEvent;
	const response = await handle({ event, resolve: () => new Response() } as never);
	return {
		status: response.status,
		body: (await response.json()) as Record<string, unknown>,
	};
}

describe('update with `expected`', () => {
	it('writes while the values still match, and refuses once they do not', () => {
		const db = createServer();
		const { id } = db.create('document', { title: 'a', rev: 1 });
		db.update('document', id, { title: 'b', rev: 2 }, { expected: { rev: 1 } });

		expect(() =>
			db.update('document', id, { title: 'c', rev: 2 }, { expected: { rev: 1 } }),
		).toThrow(
			expect.objectContaining({ status: 409, code: 'entity_changed', detail: 'rev' }),
		);
		expect(db.get('document', id)).toMatchObject({ title: 'b', rev: 2 });
	});

	it('reads a missing value as null', () => {
		const db = createServer();
		const { id } = db.create('document', { title: 'a' });
		db.update('document', id, { rev: 1 }, { expected: { rev: null } });
		expect(() =>
			db.update('document', id, { rev: 1 }, { expected: { rev: undefined } }),
		).toThrow(expect.objectContaining({ code: 'entity_changed' }));
	});

	it('undoes the other operations of the transaction', () => {
		const db = createServer();
		const { id } = db.create('document', { title: 'a', rev: 1 });
		expect(() =>
			db.transaction([
				{ create: { type: 'document', data: { title: 'other' } } },
				{ update: { type: 'document', id, data: { title: 'b' }, expected: { rev: 0 } } },
			]),
		).toThrow(expect.objectContaining({ code: 'entity_changed' }));
		expect(db.list('document', { limit: 10 }).count).toBe(1);
	});
});

describe('createDatabaseHandle — version_fields', () => {
	async function twoSaves(version_fields?: { document: 'rev' | 'updated_at' }) {
		const db = createServer();
		const { id } = db.create('document', { title: 'a', rev: 1 });
		const handle = createDatabaseHandle({
			getDatabase: () => db as never,
			tables,
			hooks: { document: { beforeUpdate: beforeUpdate(meetingPoint(2)) as never } },
			version_fields,
		});
		const answers = await Promise.all([
			save(handle, id, { title: 'first', rev: 1 }),
			save(handle, id, { title: 'second', rev: 1 }),
		]);
		return { db, id, answers };
	}

	it.each(['rev', 'updated_at'] as const)(
		'refuses the second of two saves made from the same version (%s)',
		async (document) => {
			const { db, id, answers } = await twoSaves({ document });
			expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
			const won = answers.find((answer) => answer.status === 200)!;
			const lost = answers.find((answer) => answer.status === 409)!;
			expect(lost.body.code).toBe('entity_changed');
			expect(db.get('document', id)).toMatchObject({ title: won.body.title, rev: 2 });
		},
	);

	it('lets saves made one after the other through', async () => {
		const db = createServer();
		const { id } = db.create('document', { title: 'a' });
		const handle = createDatabaseHandle({
			getDatabase: () => db as never,
			tables,
			hooks: {
				document: { beforeUpdate: beforeUpdate(async () => {}) as never },
			},
			version_fields: { document: 'rev' },
		});
		expect((await save(handle, id, { title: 'b', rev: 0 })).status).toBe(200);
		expect((await save(handle, id, { title: 'c', rev: 1 })).status).toBe(200);
		expect((await save(handle, id, { title: 'd', rev: 1 })).body.code).toBe(
			'app_conflict',
		);
	});

	it('takes any field name for tables whose types were erased', () => {
		const erased = tables as unknown as Record<string, Database.Table>;
		expect(() =>
			createDatabaseHandle({
				getDatabase: () => undefined,
				tables: erased,
				version_fields: { document: 'rev' },
			}),
		).not.toThrow();
	});

	it('refuses a field the table does not have', () => {
		expect(() =>
			createDatabaseHandle({
				getDatabase: () => undefined,
				tables,
				// @ts-expect-error 'revision' is not a field of document
				version_fields: { document: 'revision' },
			}),
		).toThrow(/no field 'revision'/);
	});
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DatabaseServer, BLOB_OMITTED } from './db.server.js';
import { Database } from '../schema/schema.js';
import { createDurableObjectState } from '../search/__tests__/sqlite_harness.js';

// `{ op_id }` dedupe, against real SQLite. What is under test is that a
// replayed mutation writes nothing and returns what the first one returned —
// the contract the offline outbox is built on.

vi.mock('cloudflare:workers', () => {
	class DurableObject {
		constructor(
			public ctx: any,
			public env: any,
		) {}
	}
	return { DurableObject };
});

const itemTable = Database.table('item', (s) => ({
	id: s.primaryKey(),
	name: s.string().searchable(),
	count: s.number().optional(),
}));

const fileTable = Database.table('doc', (s) => ({
	id: s.primaryKey(),
	title: s.string().searchable(),
	bytes: s.blob({ max_bytes: 1_000_000 }).optional(),
}));

const tables = {
	item: itemTable as unknown as Database.Table,
	doc: fileTable as unknown as Database.Table,
};

const open_states: ReturnType<typeof createDurableObjectState>[] = [];

function createServer(state?: ReturnType<typeof createDurableObjectState>) {
	const durable = state ?? createDurableObjectState();
	if (!state) open_states.push(durable);
	const db = new DatabaseServer(
		tables,
		() => undefined,
		durable.ctx as any,
		{
			DEV: true,
		} as any,
	);
	return { db, state: durable };
}

/** Every row currently in the internal dedupe table. */
function opLogRows(state: ReturnType<typeof createDurableObjectState>) {
	try {
		return state.db.prepare('SELECT * FROM _op_log ORDER BY created_at').all() as Record<
			string,
			unknown
		>[];
	} catch {
		return [];
	}
}

function tableExists(
	state: ReturnType<typeof createDurableObjectState>,
	name: string,
): boolean {
	return (
		(
			state.db
				.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`)
				.all(name) as unknown[]
		).length > 0
	);
}

afterEach(() => {
	while (open_states.length) open_states.pop()?.close();
});

const T0 = 1_750_000_000_000;

describe('op_id dedupe', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(T0);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('does not create the op log at all until a write carries an op_id', () => {
		const { db, state } = createServer();
		db.create('item', { name: 'plain' });
		expect(tableExists(state, '_op_log')).toBe(false);

		db.create('item', { name: 'tracked' }, { op_id: 'op-1' });
		expect(tableExists(state, '_op_log')).toBe(true);
	});

	it('applies a create once and returns the original entity on replay', () => {
		const { db, state } = createServer();
		const first = db.create('item', { name: 'hello' }, { op_id: 'op-create' });
		const second = db.create('item', { name: 'hello' }, { op_id: 'op-create' });

		expect(second).toEqual(first);
		expect(db.list('item', { limit: 10 }).count).toBe(1);
		expect(opLogRows(state).length).toBe(1);
	});

	it('applies an update once — a replay does not re-apply the patch', () => {
		const { db } = createServer();
		const created = db.create('item', { name: 'a', count: 1 });
		const id = created.id as string;

		const first = db.update('item', id, { count: 5 }, { op_id: 'op-update' });
		// Something else moved the row in between; the replay must not clobber it.
		db.update('item', id, { count: 9 });
		const replay = db.update('item', id, { count: 5 }, { op_id: 'op-update' });

		expect(first.count).toBe(5);
		expect(replay).toEqual(first);
		expect(db.get('item', id).count).toBe(9);
	});

	it('replays a delete as a no-op instead of a 404', () => {
		const { db } = createServer();
		const created = db.create('item', { name: 'doomed' });
		const id = created.id as string;

		db.delete('item', id, { op_id: 'op-delete' });
		// Without dedupe this throws 404 and the outbox row fails forever.
		expect(() => db.delete('item', id, { op_id: 'op-delete' })).not.toThrow();
		expect(db.list('item', { limit: 10 }).count).toBe(0);

		// A DIFFERENT op_id against the same missing row still 404s — dedupe is
		// keyed on the operation, not on the row's absence.
		expect(() => db.delete('item', id, { op_id: 'op-other' })).toThrow();
	});

	it('deduplicates a transaction and returns its original results', () => {
		const { db } = createServer();
		const first = db.transaction(
			[
				{ create: { type: 'item', data: { name: 'one' } } },
				{ create: { type: 'item', data: { name: 'two' } } },
			],
			{ op_id: 'op-txn' },
		);
		const second = db.transaction(
			[
				{ create: { type: 'item', data: { name: 'one' } } },
				{ create: { type: 'item', data: { name: 'two' } } },
			],
			{ op_id: 'op-txn' },
		);

		expect(db.list('item', { limit: 10 }).count).toBe(2);
		expect(second).toEqual(first);
	});

	it('records a transaction one row per operation, so its size is bounded by a row', () => {
		const { db, state } = createServer();
		const operations = Array.from({ length: 3 }, (_, i) => ({
			create: { type: 'item' as const, data: { name: `row ${i}` } },
		}));
		const first = db.transaction(operations, { op_id: 'op-split' });

		const rows = opLogRows(state);
		// The parent, and one part per operation.
		expect(rows).toHaveLength(4);
		const parent = rows.find((row) => row.op_id === 'op-split')!;
		expect(JSON.parse(String(parent.result_json))).toEqual({ $parts: 3 });
		const parts = rows.filter((row) => row.kind === 'transaction_part');
		expect(parts.map((row) => row.entity_id).sort()).toEqual(
			first.map((one) => String('entity' in one ? one.entity.id : '')).sort(),
		);

		// A replay — and `appliedOperation` — reassemble them in order.
		expect(db.transaction(operations, { op_id: 'op-split' })).toEqual(first);
		expect(db.appliedOperation('op-split')?.result).toEqual(first);
		expect(db.list('item', { limit: 10 }).count).toBe(3);
		// A part is not an operation anyone can ask about.
		expect(db.appliedOperation('op-split\u001f0')).toBeUndefined();
	});

	it('commits a transaction whose results would not fit in one SQLite value', () => {
		const { db, state } = createServer();
		// SQLite's default ceiling for one value is 1e9 bytes; a Durable Object's
		// is ~2MB. Lowered here to the same order, so this fails the way the
		// Durable Object did (`SQLITE_TOOBIG`) if the log goes back to one value.
		// Enforced at the binding, because Node 22's `node:sqlite` cannot set
		// SQLite's own limit.
		const MAX_VALUE_BYTES = 256 * 1024;
		const sql = state.ctx.storage.sql;
		const exec = sql.exec.bind(sql);
		sql.exec = (query, ...bindings) => {
			if (
				bindings.some(
					(value) => typeof value === 'string' && value.length > MAX_VALUE_BYTES,
				)
			) {
				throw new Error('string or blob too big: SQLITE_TOOBIG');
			}
			return exec(query, ...bindings);
		};
		const name = 'x'.repeat(20_000);
		const operations = Array.from({ length: 40 }, () => ({
			create: { type: 'item' as const, data: { name } },
		}));
		// 40 × 20KB is 800KB of results: past the limit as one value, well
		// under it as forty.
		const first = db.transaction(operations, { op_id: 'op-big' });
		expect(first).toHaveLength(40);
		expect(db.transaction(operations, { op_id: 'op-big' })).toEqual(first);
		expect(db.list('item', { limit: 100 }).count).toBe(40);
	});

	it('treats a transaction whose parts were half-swept as expired', () => {
		const { db, state } = createServer();
		const operations = [
			{ create: { type: 'item' as const, data: { name: 'a' } } },
			{ create: { type: 'item' as const, data: { name: 'b' } } },
		];
		db.transaction(operations, { op_id: 'op-half' });
		state.db.prepare(`DELETE FROM _op_log WHERE op_id = ?`).run('op-half\u001f1');

		expect(db.appliedOperation('op-half')).toBeUndefined();
		// And the leftovers are gone, so the id can be recorded again.
		expect(opLogRows(state)).toHaveLength(0);
	});

	it('refuses an op_id containing the part separator', () => {
		const { db } = createServer();
		expect(() => db.create('item', { name: 'x' }, { op_id: 'op\u001f0' })).toThrowError(
			/unit separator/,
		);
	});

	it('records nothing when the write throws, so a real retry still applies', () => {
		const { db, state } = createServer();
		expect(() =>
			db.update('item', 'does-not-exist', { name: 'x' }, { op_id: 'op-fail' }),
		).toThrow();
		expect(opLogRows(state).length).toBe(0);

		const created = db.create('item', { name: 'now-exists' });
		// Same op_id, now against a row that exists — it must actually apply.
		const applied = db.update(
			'item',
			created.id as string,
			{ name: 'retried' },
			{ op_id: 'op-fail' },
		);
		expect(applied.name).toBe('retried');
	});

	it('honours a client-supplied primary key, and rejects a second one', () => {
		const { db } = createServer();
		const created = db.create('item', { id: 'client-minted', name: 'offline' } as never, {
			preserve_id: true,
		});
		expect(created.id).toBe('client-minted');

		expect(() =>
			db.create('item', { id: 'client-minted', name: 'again' } as never, {
				preserve_id: true,
			}),
		).toThrowError(/already exists/);
	});

	it('records blob columns as omitted rather than as JSON-expanded bytes', () => {
		const { db, state } = createServer();
		const bytes = new Uint8Array([1, 2, 3, 4, 5]);
		const first = db.create('doc', { title: 'binary', bytes }, { op_id: 'op-blob' });
		expect(first.title).toBe('binary');

		const stored = opLogRows(state)[0];
		const recorded = JSON.parse(String(stored.result_json)) as Record<string, unknown>;
		expect(recorded.bytes).toEqual({ [BLOB_OMITTED]: true });
		expect(recorded.title).toBe('binary');

		// The replay therefore reports the omission rather than inventing bytes.
		const replay = db.create('doc', { title: 'binary', bytes }, { op_id: 'op-blob' });
		expect((replay as Record<string, unknown>).bytes).toEqual({ [BLOB_OMITTED]: true });
		expect(db.list('doc', { limit: 10 }).count).toBe(1);
	});

	it('refuses a known op_id on a different write with a 409, applying nothing', () => {
		const { db } = createServer();
		const mine = db.create('item', { name: 'mine', count: 1 });
		const theirs = db.create('item', { name: 'theirs', count: 1 });
		const applied = db.update(
			'item',
			mine.id as string,
			{ count: 2 },
			{ op_id: 'op-shared' },
		);
		expect(applied.count).toBe(2);

		const conflict = expect.objectContaining({
			status: 409,
			code: 'operation_id_conflict',
		});
		// Another row: not a replay, and must not hand back `mine`.
		expect(() =>
			db.update('item', theirs.id as string, { count: 7 }, { op_id: 'op-shared' }),
		).toThrowError(conflict);
		expect(db.get('item', theirs.id as string).count).toBe(1);
		// Another kind of write.
		expect(() =>
			db.delete('item', mine.id as string, { op_id: 'op-shared' }),
		).toThrowError(conflict);
		expect(db.get('item', mine.id as string).count).toBe(2);
		// Another table.
		expect(() => db.create('doc', { title: 'x' }, { op_id: 'op-shared' })).toThrowError(
			conflict,
		);
		expect(db.list('doc', { limit: 10 }).count).toBe(0);
		// A client-minted create under an id another key already used.
		db.create('item', { id: 'k1', name: 'one' } as never, {
			preserve_id: true,
			op_id: 'op-minted',
		});
		expect(() =>
			db.create('item', { id: 'k2', name: 'two' } as never, {
				preserve_id: true,
				op_id: 'op-minted',
			}),
		).toThrowError(conflict);

		// The real replay still returns the recorded result.
		expect(
			db.update('item', mine.id as string, { count: 2 }, { op_id: 'op-shared' }),
		).toEqual(applied);
	});

	it('refuses an op_id on batch(), whose return value cannot be recorded', () => {
		const { db } = createServer();
		expect(() =>
			db.batch(() => db.create('item', { name: 'x' }), { op_id: 'op-batch' }),
		).toThrowError(/cannot carry an .op_id./);
	});

	it('appliedOperation answers what landed, and nothing for an unknown id', () => {
		const { db } = createServer();
		const created = db.create('item', { name: 'tracked' }, { op_id: 'op-known' });

		const applied = db.appliedOperation('op-known');
		expect(applied).toMatchObject({
			op_id: 'op-known',
			kind: 'create',
			table: 'item',
			entity_id: String(created.id),
		});
		expect((applied!.result as Record<string, unknown>).name).toBe('tracked');
		expect(db.appliedOperation('never-sent')).toBeUndefined();
	});

	it('survives a Durable Object restart — the log is on disk, not in memory', () => {
		const state = createDurableObjectState();
		open_states.push(state);
		const { db: first } = createServer(state);
		const created = first.create('item', { name: 'before' }, { op_id: 'op-restart' });

		// A cold start over the same storage.
		const { db: second } = createServer(state);
		const replay = second.create('item', { name: 'before' }, { op_id: 'op-restart' });
		expect(replay).toEqual(created);
		expect(second.list('item', { limit: 10 }).count).toBe(1);
	});
});

describe('op log retention', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(T0);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('sweeps rows older than seven days and keeps newer ones', async () => {
		const { db, state } = createServer();
		db.create('item', { name: 'old' }, { op_id: 'op-old' });

		vi.setSystemTime(T0 + 8 * 24 * 60 * 60 * 1000);
		db.create('item', { name: 'new' }, { op_id: 'op-new' });

		expect(opLogRows(state).length).toBe(2);
		await db.alarm();

		expect(opLogRows(state).map((r) => r.op_id)).toEqual(['op-new']);
	});

	it('arms the sweeper on a cold start when the log already exists', async () => {
		const state = createDurableObjectState();
		open_states.push(state);
		const { db: first } = createServer(state);
		first.create('item', { name: 'old' }, { op_id: 'op-old' });

		vi.setSystemTime(T0 + 8 * 24 * 60 * 60 * 1000);
		// A restart with NO op_id write — the constructor's probe is the only
		// thing that can arm the sweep here.
		const { db: second } = createServer(state);
		await second.alarm();
		expect(opLogRows(state).length).toBe(0);
	});
});

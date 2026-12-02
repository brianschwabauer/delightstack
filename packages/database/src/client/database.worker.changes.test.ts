// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DelightError } from '@delightstack/utilities';
import { Database } from '../schema/schema.js';
import type {
	DatabaseWorker,
	EntityChangeBatch,
	WorkerSearchResult,
} from './database.worker.js';

// How the worker keeps its local mirror honest when server changes reach it by
// more than one road (sync pages, websocket pushes, a scope switch mid-flight).
// The server side is hand-written responses rather than a real DatabaseServer:
// these tests are about ordering and ownership, so each one spells out exactly
// which page or row arrives when.

vi.mock('comlink', () => ({ expose: vi.fn() }));

const itemTable = Database.table('item', (s) => ({
	id: s.primaryKey(),
	name: s.string().searchable(),
}));

type Doc = { id: string; name: string; created_at: number; updated_at: number };

let database_counter = 0;
let db_name = 'changes-test-0';

function openRaw(name = db_name): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(name);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/** Every key of one store, as strings. */
async function storeKeys(store: string, name = db_name): Promise<string[]> {
	const db = await openRaw(name);
	if (!db.objectStoreNames.contains(store)) {
		db.close();
		return [];
	}
	const txn = db.transaction(store, 'readonly');
	const request = txn.objectStore(store).getAllKeys();
	const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
		txn.oncomplete = () => resolve(request.result);
		txn.onerror = () => reject(txn.error);
	});
	db.close();
	return keys.map((key) => (Array.isArray(key) ? key.join('/') : String(key))).sort();
}

/** The docs indexed for `item`, read straight from the `docs` store. */
async function indexedDocs(
	name = db_name,
): Promise<Map<string, Record<string, unknown>>> {
	const db = await openRaw(name);
	const docs = new Map<string, Record<string, unknown>>();
	if (!db.objectStoreNames.contains('docs')) {
		db.close();
		return docs;
	}
	const txn = db.transaction('docs', 'readonly');
	const request = txn.objectStore('docs').getAll();
	const rows = await new Promise<
		{ entity_type: string; doc_id: string; sparse_doc: Record<string, unknown> }[]
	>((resolve, reject) => {
		txn.oncomplete = () => resolve(request.result);
		txn.onerror = () => reject(txn.error);
	});
	db.close();
	for (const row of rows)
		if (row.entity_type === 'item') docs.set(row.doc_id, row.sparse_doc);
	return docs;
}

async function cacheEntity(id: string, data: Record<string, unknown>): Promise<void> {
	const db = await openRaw();
	const txn = db.transaction('entities', 'readwrite');
	txn
		.objectStore('entities')
		.put({ entity_type: 'item', id, data, updated_at: Date.now() }, `item/${id}`);
	await new Promise<void>((resolve, reject) => {
		txn.oncomplete = () => resolve();
		txn.onerror = () => reject(txn.error);
	});
	db.close();
}

/** One sync response for `item`, covering `[start, end]`. */
function syncPage(
	changes: { created?: Doc[]; updated?: Doc[]; deleted?: string[] },
	start: number,
	end: number,
) {
	const page = {
		config_version: 0,
		created: changes.created ?? [],
		updated: changes.updated ?? [],
		deleted: changes.deleted ?? [],
		start_updated_at: start,
		end_updated_at: end,
		first_updated_at: start,
		last_updated_at: end,
		total_count: 10,
	};
	return {
		start_updated_at: start,
		end_updated_at: end,
		first_updated_at: start,
		last_updated_at: end,
		entity: { item: page },
	};
}

function json(
	body: unknown,
	status = 200,
	headers: Record<string, string> = {},
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers },
	});
}

/** A fetch whose answer the test scripts per call. */
function scriptedFetch(
	answer: (url: string, init?: RequestInit) => Promise<Response> | Response,
) {
	const fn = vi.fn(async (input: string | URL, init?: RequestInit) =>
		answer(String(input), init),
	);
	vi.stubGlobal('fetch', fn);
	return fn;
}

function gate() {
	let open!: () => void;
	const promise = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { promise, open };
}

function tick(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

const open_workers: DatabaseWorker[] = [];

async function createWorker(name = db_name): Promise<DatabaseWorker> {
	(globalThis as { self?: unknown }).self = { addEventListener: vi.fn() };
	const { DatabaseWorker } = await import('./database.worker.js');
	const worker = new DatabaseWorker();
	await worker.init({
		tables: {
			item: { index_schema: itemTable.config.index_schema as never, primary_key: 'id' },
		},
		// Local answers regardless of coverage: these tests read the index.
		entities: { item: { search_mode: 'client' } },
		db_name: name,
	});
	open_workers.push(worker);
	return worker;
}

async function switchScope(worker: DatabaseWorker, name: string): Promise<void> {
	await worker.init({
		tables: {
			item: { index_schema: itemTable.config.index_schema as never, primary_key: 'id' },
		},
		entities: { item: { search_mode: 'client' } },
		db_name: name,
	});
}

const T0 = 1_750_000_000_000;

function doc(id: string, name: string, updated_at: number): Doc {
	return { id, name, created_at: T0, updated_at };
}

describe('DatabaseWorker — a scope switch mid-flight', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(T0);
		database_counter += 1;
		db_name = `changes-test-${database_counter}`;
	});

	afterEach(async () => {
		while (open_workers.length) await open_workers.pop()?.destroy();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('a sync page that lands after the switch is written to neither database', async () => {
		const org_b = `${db_name}-b`;
		const page_gate = gate();
		let first = true;
		scriptedFetch(async () => {
			if (first) {
				first = false;
				await page_gate.promise;
				return json(
					syncPage({ created: [doc('a1', 'org a secret', T0 + 1)] }, T0 + 1, T0 + 1),
				);
			}
			return json(syncPage({}, 0, 0));
		});

		const worker = await createWorker();
		const in_flight = worker.sync();
		await tick();
		await switchScope(worker, org_b);
		page_gate.open();
		await in_flight;

		expect([...(await indexedDocs(org_b)).keys()]).toEqual([]);
		expect(await storeKeys('sync_meta', org_b)).toEqual([]);
		// The old scope did not get it either: the page was abandoned, not
		// redirected, and its cursor did not move.
		expect([...(await indexedDocs(db_name)).keys()]).toEqual([]);

		// The new scope's own first sync is not held behind the abandoned one.
		scriptedFetch(() =>
			json(syncPage({ created: [doc('b1', 'org b row', T0 + 2)] }, T0 + 2, T0 + 2)),
		);
		await worker.sync();
		expect([...(await indexedDocs(org_b)).keys()]).toEqual(['b1']);
	});

	it('a create answered after the switch returns the row but indexes nothing', async () => {
		const org_b = `${db_name}-b`;
		const post_gate = gate();
		scriptedFetch(async (url, init) => {
			if (init?.method === 'POST' && url === '/api/item') {
				await post_gate.promise;
				return json(doc('created', 'made in org a', T0 + 3));
			}
			return json(syncPage({}, 0, 0));
		});
		const worker = await createWorker();
		const creating = worker.create('item', { name: 'made in org a' });
		await tick();
		await switchScope(worker, org_b);
		post_gate.open();

		await expect(creating).resolves.toMatchObject({ id: 'created' });
		expect([...(await indexedDocs(org_b)).keys()]).toEqual([]);
		expect(await storeKeys('entities', org_b)).toEqual([]);
	});

	it('a background refresh answered after the switch is not handed to the caller', async () => {
		const org_b = `${db_name}-b`;
		const row_gate = gate();
		const fetch = scriptedFetch(async (url) => {
			if (url === '/api/item/x') {
				await row_gate.promise;
				return json(doc('x', 'org a row', T0 + 1));
			}
			return json(syncPage({}, 0, 0));
		});
		const worker = await createWorker();
		await cacheEntity('x', doc('x', 'org a cached', T0));
		// Stale, so the read starts a background refresh.
		vi.setSystemTime(T0 + 60_000);

		const refreshed: Record<string, unknown>[] = [];
		await expect(
			worker.get('item', 'x', false, (data) => refreshed.push(data)),
		).resolves.toMatchObject({ name: 'org a cached' });
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/item/x'));

		// The handle that asked survives the switch and now shows org b's row.
		await switchScope(worker, org_b);
		row_gate.open();
		await tick();
		await tick();

		expect(refreshed).toEqual([]);
		expect(await storeKeys('entities', org_b)).toEqual([]);
	});

	it('drops the old scope’s list subscribers and listeners', async () => {
		scriptedFetch(() => json(syncPage({}, 0, 0)));
		const worker = await createWorker();
		const results: WorkerSearchResult[] = [];
		await worker.subscribe('item', { limit: 10 }, (result) => results.push(result));
		const changes: EntityChangeBatch[][] = [];
		await worker.subscribeEntityChanges((batch) => changes.push(batch));
		const delivered = results.length;

		await switchScope(worker, `${db_name}-b`);
		scriptedFetch(() =>
			json(syncPage({ created: [doc('b1', 'org b row', T0 + 2)] }, T0 + 2, T0 + 2)),
		);
		await worker.sync();
		await tick();

		expect(results.length).toBe(delivered);
		expect(changes).toEqual([]);
	});
});

describe('DatabaseWorker — server changes reach the entity cache', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(T0);
		database_counter += 1;
		db_name = `changes-test-${database_counter}`;
	});

	afterEach(async () => {
		while (open_workers.length) await open_workers.pop()?.destroy();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('a synced update drops the cached row and reports the id', async () => {
		let page = syncPage({ created: [doc('x', 'first', T0 + 1)] }, T0 + 1, T0 + 1);
		let row = doc('x', 'first', T0 + 1);
		scriptedFetch((url) => (url === '/api/sync' ? json(page) : json(row)));
		const worker = await createWorker();
		await worker.sync();
		// A previous read put the row in the entity cache.
		expect(await worker.get('item', 'x')).toMatchObject({ name: 'first' });
		expect(await storeKeys('entities')).toEqual(['item/x']);

		const changes: EntityChangeBatch[][] = [];
		await worker.subscribeEntityChanges((batch) => changes.push(batch));
		row = doc('x', 'second', T0 + 5);
		page = syncPage({ updated: [row] }, T0 + 5, T0 + 5);
		await worker.sync();

		expect(changes).toEqual([[{ entity_type: 'item', ids: ['x'] }]]);
		expect(await storeKeys('entities')).toEqual([]);
		// So the next read goes to the server instead of serving the old row.
		expect(await worker.get('item', 'x')).toMatchObject({ name: 'second' });
	});

	it('an event without data indexes `sparse` and drops the cached row', async () => {
		scriptedFetch(() =>
			json(syncPage({ created: [doc('x', 'first', T0 + 1)] }, T0 + 1, T0 + 1)),
		);
		const worker = await createWorker();
		await worker.sync();
		await cacheEntity('x', doc('x', 'first', T0 + 1));

		const applied = await worker.applyExternalChange(
			'item',
			'update',
			'x',
			undefined,
			doc('x', 'pushed', T0 + 9),
		);

		expect(applied).toBeUndefined();
		expect((await indexedDocs()).get('x')).toMatchObject({ name: 'pushed' });
		expect(await storeKeys('entities')).toEqual([]);
	});

	it('event data refreshes a cached row but never caches an unread one', async () => {
		scriptedFetch(() => json(syncPage({}, 0, 0)));
		const worker = await createWorker();
		await cacheEntity('read', doc('read', 'old', T0));

		await worker.applyExternalChange(
			'item',
			'update',
			'read',
			doc('read', 'new', T0 + 1),
		);
		await worker.applyExternalChange(
			'item',
			'create',
			'unread',
			doc('unread', 'n', T0 + 1),
		);

		expect(await storeKeys('entities')).toEqual(['item/read']);
		expect(await worker.get('item', 'read')).toMatchObject({ name: 'new' });
	});

	it('a 404 resolves undefined; any other failure rejects with its status', async () => {
		scriptedFetch((url) => {
			if (url === '/api/item/gone') return json({ message: 'not found' }, 404);
			if (url === '/api/item/broken') return json({ message: 'boom' }, 500);
			return json(syncPage({}, 0, 0));
		});
		const worker = await createWorker();
		await expect(worker.get('item', 'gone')).resolves.toBeUndefined();
		const failure = await worker.get('item', 'broken').catch((error: unknown) => error);
		expect(DelightError.fromWorker(failure)?.status).toBe(500);
	});
});

describe('DatabaseWorker — out-of-order arrivals', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(T0);
		database_counter += 1;
		db_name = `changes-test-${database_counter}`;
	});

	afterEach(async () => {
		while (open_workers.length) await open_workers.pop()?.destroy();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('a sync page older than a pushed version does not roll the row back', async () => {
		scriptedFetch(() =>
			json(syncPage({ created: [doc('x', 'from the page', T0 + 1)] }, T0 + 1, T0 + 1)),
		);
		const worker = await createWorker();
		// The push for the newer version won the race.
		await worker.applyExternalChange(
			'item',
			'update',
			'x',
			undefined,
			doc('x', 'pushed', T0 + 5),
		);
		await worker.sync();
		expect((await indexedDocs()).get('x')).toMatchObject({ name: 'pushed' });
	});

	it('a push older than the indexed version is ignored', async () => {
		scriptedFetch(() =>
			json(syncPage({ created: [doc('x', 'synced', T0 + 5)] }, T0 + 5, T0 + 5)),
		);
		const worker = await createWorker();
		await worker.sync();
		await worker.applyExternalChange(
			'item',
			'update',
			'x',
			undefined,
			doc('x', 'late push', T0 + 1),
		);
		expect((await indexedDocs()).get('x')).toMatchObject({ name: 'synced' });
	});

	it('a stale page cannot resurrect a row deleted moments earlier', async () => {
		let page = syncPage({ created: [doc('x', 'alive', T0 + 1)] }, T0 + 1, T0 + 1);
		scriptedFetch(() => json(page));
		const worker = await createWorker();
		await worker.sync();
		await worker.applyExternalChange('item', 'delete', 'x');
		expect((await indexedDocs()).has('x')).toBe(false);

		// A page fetched before the delete, carrying the row as it was.
		page = syncPage({ updated: [doc('x', 'alive', T0 + 1)] }, T0 + 1, T0 + 2);
		await worker.sync();
		expect((await indexedDocs()).has('x')).toBe(false);

		// A genuinely newer version (a re-create) still lands.
		page = syncPage({ created: [doc('x', 'reborn', T0 + 50)] }, T0 + 50, T0 + 50);
		await worker.sync();
		expect((await indexedDocs()).get('x')).toMatchObject({ name: 'reborn' });
	});

	it('a delete with no server time to go by does not block a re-create (a client clock ahead)', async () => {
		let page = syncPage({}, T0, T0);
		scriptedFetch(() => json(page));
		const worker = await createWorker();
		await worker.sync();
		// This device's clock runs an hour ahead of the server's. The deleted row
		// was never indexed here, so only the client clock could date the delete.
		vi.setSystemTime(T0 + 3_600_000);
		await worker.applyExternalChange('item', 'delete', 'x');

		page = syncPage({ created: [doc('x', 'reborn', T0 + 50)] }, T0 + 50, T0 + 50);
		await worker.sync();
		expect((await indexedDocs()).get('x')).toMatchObject({ name: 'reborn' });
	});
});

describe('DatabaseWorker.wipe() — a peer that never lets go', () => {
	beforeEach(() => {
		database_counter += 1;
		db_name = `changes-test-${database_counter}`;
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('resolves instead of hanging sign-out', async () => {
		scriptedFetch(() => json(syncPage({}, 0, 0)));
		const worker = await createWorker();
		// A connection with no `versionchange` handler: it never closes, so the
		// delete is blocked for as long as it stays open.
		const holdout = await openRaw();
		const started = Date.now();
		await worker.wipe();
		expect(Date.now() - started).toBeLessThan(5_000);
		holdout.close();
	}, 10_000);
});

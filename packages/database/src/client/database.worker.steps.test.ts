// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Database } from '../schema/schema.js';

// A sync page can hold thousands of documents. It is written in short steps, so
// a tab closed in the middle leaves little for the browser to undo, and the next
// visit goes on where the last step ended. The server here is a list of rows with
// exact timestamps; the repro tests run the same loop against a real one.

const T0 = 1_750_000_000_000;

const noteTable = Database.table('note', (s) => ({
	id: s.primaryKey(),
	title: s.string().searchable(),
}));

let database_counter = 0;
let db_name = '';

interface Row {
	id: string;
	updated_at: number;
}

interface NoteRequest {
	start_updated_at?: number;
	end_updated_at?: number;
}

/**
 * A server that answers `/api/sync` with everything the request's window holds:
 * after `start_updated_at`, or before `end_updated_at` when there is no start.
 * Returns what it was asked for.
 */
function serve(rows: Row[]) {
	const requests: NoteRequest[] = [];
	const all = rows.map((row) => row.updated_at);
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_input: string | URL, init?: RequestInit) => {
			const request = JSON.parse(String(init?.body)).entity.note as NoteRequest;
			requests.push(request);
			const { start_updated_at: after, end_updated_at: before = Infinity } = request;
			const page = rows.filter((row) =>
				after === undefined ? row.updated_at < before : row.updated_at > after,
			);
			const times = page.map((row) => row.updated_at);
			const note = {
				deleted: [],
				created: [],
				updated: page.map((row) => ({ ...row, title: `note ${row.id}` })),
				config_version: 1,
				first_updated_at: Math.min(...all),
				last_updated_at: Math.max(...all),
				start_updated_at: times.length ? Math.min(...times) : 0,
				end_updated_at: times.length ? Math.max(...times) : 0,
				total_count: rows.length,
			};
			return new Response(JSON.stringify({ entity: { note } }), { status: 200 });
		}),
	);
	return requests;
}

async function createWorker() {
	(globalThis as any).self = { addEventListener: vi.fn() };
	const { DatabaseWorker } = await import('./database.worker.js');
	const worker = new DatabaseWorker();
	await worker.init({
		tables: {
			note: { index_schema: noteTable.config.index_schema as never, primary_key: 'id' },
		},
		db_name,
	});
	return worker;
}

/** What is on disk: the ids in the index, and the window that vouches for them. */
async function onDisk() {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(db_name);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	const read = <T>(store: string, run: (store: IDBObjectStore) => IDBRequest) =>
		new Promise<T>((resolve, reject) => {
			const request = run(db.transaction(store).objectStore(store));
			request.onsuccess = () => resolve(request.result as T);
			request.onerror = () => reject(request.error);
		});
	const docs = await read<{ doc_id: string }[]>('docs', (store) => store.getAll());
	const meta = await read<NoteRequest>('sync_meta', (store) => store.get('note'));
	db.close();
	return { ids: new Set(docs.map((doc) => doc.doc_id)), meta };
}

/**
 * Watches the steps: `sizes` gets the documents each one wrote, `after` runs once
 * a step has committed, and step number `stop_at` never commits, the way it
 * doesn't when its tab is closed.
 */
function watchSteps(options: { stop_at?: number; after?: (step: number) => void } = {}) {
	const sizes: number[] = [];
	const counts = new WeakMap<IDBTransaction, number>();
	const put = IDBObjectStore.prototype.put;
	let steps = 0;
	vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
		this: IDBObjectStore,
		...args: Parameters<typeof put>
	) {
		const { transaction } = this;
		if (this.name === 'docs') {
			const count = counts.get(transaction) ?? 0;
			counts.set(transaction, count + 1);
			if (count === 0) {
				const step = ++steps;
				if (step === options.stop_at) throw new Error('the tab was closed');
				transaction.addEventListener('complete', () => {
					sizes.push(counts.get(transaction) as number);
					options.after?.(step);
				});
			}
		}
		return put.apply(this, args);
	});
	return sizes;
}

const spread = (count: number, from = T0): Row[] =>
	Array.from({ length: count }, (_, i) => ({
		id: `n${from - T0 + i}`,
		updated_at: from + i,
	}));

describe('a sync page is written in steps', () => {
	beforeEach(() => {
		db_name = `worker-steps-${++database_counter}`;
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('no step holds the whole page, and nothing is lost', async () => {
		const requests = serve(spread(1200));
		const sizes = watchSteps();
		const worker = await createWorker();
		expect(await worker.sync()).toEqual({ caught_up: true });
		expect(requests[0]).not.toHaveProperty('end_updated_at');
		expect(sizes.length).toBeGreaterThan(2);
		expect(sizes[0]).toBeLessThanOrEqual(100);
		expect(sizes.reduce((sum, size) => sum + size)).toBe(1200);
		const result = await worker.list('note', { limit: 5000 });
		expect(result).toMatchObject({ count: 1200, mode: 'client' });
	}, 60_000);

	it('an interrupted first page goes on where it stopped', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const requests = serve(spread(1200));
		const sizes = watchSteps({ stop_at: 3 });
		expect(await (await createWorker()).sync()).toEqual({ caught_up: false });
		vi.mocked(IDBObjectStore.prototype.put).mockRestore();

		// Newest first: what is written is the newest rows, and the window says so.
		const written = sizes[0] + sizes[1];
		const stopped = await onDisk();
		expect(stopped.ids.size).toBe(written);
		expect(stopped.meta).toMatchObject({
			start_updated_at: T0 + 1200 - written,
			end_updated_at: T0 + 1199,
		});

		requests.length = 0;
		const worker = await createWorker();
		expect(await worker.sync()).toEqual({ caught_up: true });
		expect(requests[0]).toMatchObject({ end_updated_at: T0 + 1200 - written });
		expect(await worker.list('note', { limit: 5000 })).toMatchObject({
			count: 1200,
			mode: 'client',
		});
	}, 60_000);

	it('an interrupted catch-up goes on where it stopped', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const rows = spread(10);
		serve(rows);
		expect(await (await createWorker()).sync()).toEqual({ caught_up: true });

		const requests = serve([...rows, ...spread(900, T0 + 5000)]);
		const sizes = watchSteps({ stop_at: 3 });
		expect(await (await createWorker()).sync()).toEqual({ caught_up: false });
		vi.mocked(IDBObjectStore.prototype.put).mockRestore();
		const reached = T0 + 5000 + sizes[0] + sizes[1] - 1;
		expect((await onDisk()).meta).toMatchObject({
			start_updated_at: 0,
			end_updated_at: reached,
		});

		requests.length = 0;
		const worker = await createWorker();
		expect(await worker.sync()).toEqual({ caught_up: true });
		expect(requests[0]).toMatchObject({ start_updated_at: reached });
		expect(await worker.list('note', { limit: 5000 })).toMatchObject({ count: 910 });
	}, 60_000);

	it('the window never claims a timestamp whose rows are only partly written', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		// 40 new rows, then 400 that were imported in the same millisecond.
		const imported = Array.from({ length: 400 }, (_, i) => ({
			id: `import${i}`,
			updated_at: T0,
		}));
		const requests = serve([...imported, ...spread(40, T0 + 100)]);
		watchSteps({ stop_at: 2 });
		expect(await (await createWorker()).sync()).toEqual({ caught_up: false });
		vi.mocked(IDBObjectStore.prototype.put).mockRestore();
		const stopped = await onDisk();
		expect(stopped.ids.size).toBe(100);
		expect(stopped.meta).toMatchObject({ start_updated_at: T0 + 100 });

		requests.length = 0;
		const worker = await createWorker();
		expect(await worker.sync()).toEqual({ caught_up: true });
		expect(await worker.list('note', { limit: 5000 })).toMatchObject({ count: 440 });
	}, 60_000);

	it('claims nothing at all while every row written shares the next one’s timestamp', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const imported = Array.from({ length: 300 }, (_, i) => ({
			id: `import${i}`,
			updated_at: T0,
		}));
		serve(imported);
		watchSteps({ stop_at: 2 });
		expect(await (await createWorker()).sync()).toEqual({ caught_up: false });
		vi.mocked(IDBObjectStore.prototype.put).mockRestore();
		const { meta } = await onDisk();
		expect(meta.start_updated_at).toBeUndefined();
		expect(meta.end_updated_at).toBeUndefined();

		const worker = await createWorker();
		expect(await worker.sync()).toEqual({ caught_up: true });
		expect(await worker.list('note', { limit: 5000 })).toMatchObject({ count: 300 });
	}, 60_000);

	it('a push that lands between two steps is not rolled back by a later one', async () => {
		serve(spread(1200));
		const worker = await createWorker();
		let pushed: Promise<unknown> | undefined;
		watchSteps({
			after: (step) => {
				// `n0` is the oldest row, so the page writes it last.
				if (step === 1) {
					pushed = worker.applyExternalChange('note', 'update', 'n0', {
						id: 'n0',
						title: 'changed meanwhile',
						updated_at: T0 + 9000,
					});
				}
			},
		});
		await worker.sync();
		await pushed;
		const result = await worker.list('note', { term: 'meanwhile', limit: 10 });
		expect(result.hits.map((hit) => hit.id)).toEqual(['n0']);
	}, 60_000);
});

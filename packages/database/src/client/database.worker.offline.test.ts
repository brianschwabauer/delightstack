// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { Database } from '../schema/schema.js';
import { createDurableObjectState } from '../search/__tests__/sqlite_harness.js';
import { createDatabaseHandle } from '../server/database.handler.js';
import type { OutboxScheduler } from './database.outbox.js';

// The whole offline path, end to end and unmocked: the real DatabaseWorker over
// `fake-indexeddb`, its fetches routed through the REAL SvelteKit handler into
// a REAL DatabaseServer over real SQLite. Only the network is a function call
// instead of a socket — which is precisely what lets a test "go offline".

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
	rank: s.number().optional(),
	meta: s
		.object({ tag: s.string().searchable(), note: s.string().searchable() })
		.optional(),
}));

const tables = { item: itemTable as unknown as Database.Table };

const open_states: ReturnType<typeof createDurableObjectState>[] = [];

afterEach(() => {
	while (open_states.length) open_states.pop()?.close();
});

async function createTestServer() {
	const { DatabaseServer } = await import('../server/db.server.js');
	const state = createDurableObjectState();
	open_states.push(state);
	const db = new DatabaseServer(
		tables,
		() => undefined,
		state.ctx as any,
		{
			DEV: true,
		} as any,
	);
	return db;
}

/* -------------------------------------------------------------------------- */
/* The "network"                                                              */
/* -------------------------------------------------------------------------- */

interface Network {
	fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
	/** Every request that actually reached the server: `METHOD /path`. */
	log: string[];
	online: boolean;
	/** Force a status for the next matching request (a 4xx, a 500). */
	reject:
		| ((method: string, path: string, body: string | undefined) => number | undefined)
		| null;
	/**
	 * Let a request reach the server and commit, then lose the response on the
	 * way back — the case `op_id` exists for. The client cannot tell it apart
	 * from a request that never arrived, so it retries.
	 */
	swallow: ((method: string, path: string) => boolean) | null;
}

/**
 * Route the worker's fetches through `createDatabaseHandle` into a real
 * `DatabaseServer`. `online = false` throws the same `TypeError` a browser
 * throws with no network.
 */
function createNetwork(server: Awaited<ReturnType<typeof createTestServer>>): Network {
	const handle = createDatabaseHandle({
		getDatabase: () => server as never,
		tables,
		requireAuth: false,
	});

	const network: Network = {
		log: [],
		online: true,
		reject: null,
		swallow: null,
		fetch: async (input, init) => {
			const path = String(input);
			const method = init?.method ?? 'GET';
			if (!network.online) throw new TypeError('Failed to fetch');

			const body = typeof init?.body === 'string' ? init.body : undefined;
			const forced = network.reject?.(method, path, body);
			if (forced !== undefined) {
				return new Response(JSON.stringify({ message: 'forced', code: 'forced' }), {
					status: forced,
					headers: { 'content-type': 'application/json' },
				});
			}

			network.log.push(`${method} ${path}`);
			const url = new URL(path, 'http://localhost');
			const request = new Request(url, init as RequestInit);
			const event = {
				url,
				request,
				locals: {},
			} as unknown as RequestEvent;
			const response = await handle({
				event,
				resolve: async () => new Response('not found', { status: 404 }),
			} as never);
			// The write has committed by now; only the reply is lost.
			if (network.swallow?.(method, path)) throw new TypeError('Failed to fetch');
			return response;
		},
	};
	return network;
}

/* -------------------------------------------------------------------------- */
/* The worker                                                                 */
/* -------------------------------------------------------------------------- */

/** A clock/timer the test drives, so no backoff is ever waited out for real. */
function createScheduler() {
	let now = 2_000_000;
	let next_handle = 1;
	const timers = new Map<number, { at: number; fn: () => void }>();
	const scheduler: OutboxScheduler = {
		now: () => now,
		setTimeout: (fn, delay_ms) => {
			const handle = next_handle++;
			timers.set(handle, { at: now + delay_ms, fn });
			return handle;
		},
		clearTimeout: (handle) => void timers.delete(handle as number),
		random: () => 1,
	};
	return {
		scheduler,
		async advance(ms: number, settle: () => Promise<void>): Promise<void> {
			now += ms;
			for (;;) {
				const due = [...timers.entries()]
					.filter(([, timer]) => timer.at <= now)
					.sort((a, b) => a[1].at - b[1].at);
				if (due.length === 0) break;
				for (const [handle, timer] of due) {
					timers.delete(handle);
					timer.fn();
				}
				await new Promise((resolve) => setImmediate(resolve));
				await settle();
				await new Promise((resolve) => setImmediate(resolve));
			}
		},
	};
}

let database_counter = 0;
let db_name = 'offline-test-0';

/**
 * Every worker a test built. They MUST be torn down: a worker left alive keeps
 * a queue that drains through the *global* `fetch`, which the next test
 * re-stubs at its own server — the previous test's mutations would land there.
 */
const open_workers: { destroy(): Promise<void> }[] = [];

async function createWorker(scheduler?: OutboxScheduler) {
	(globalThis as any).self = { addEventListener: vi.fn() };
	const { DatabaseWorker } = await import('./database.worker.js');
	const worker = new DatabaseWorker();
	await worker.init({
		tables: {
			item: {
				index_schema: itemTable.config.index_schema as never,
				primary_key: 'id',
				primary_key_type: 'string',
			},
		},
		// Forced client-side search: these tests read the LOCAL index to see what
		// the optimistic layer did, and coverage-based routing would otherwise
		// send the read to a server that is (deliberately) unreachable.
		entities: { item: { search_mode: 'client' } },
		db_name,
		offline: true,
		outbox_scheduler: scheduler,
	});
	open_workers.push(worker);
	return worker;
}

/** The ids currently in the client's local search index, sorted. */
async function indexedIds(worker: any): Promise<string[]> {
	const result = await worker.list('item', { limit: 1000 });
	return result.hits.map((hit: any) => hit.id).sort();
}

const T0 = 1_750_000_000_000;

describe('DatabaseWorker offline outbox', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(T0);
		database_counter += 1;
		db_name = `offline-test-${database_counter}`;
	});

	afterEach(async () => {
		while (open_workers.length) await open_workers.pop()?.destroy();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('replays every offline mutation exactly once, in order, after a worker restart', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		network.online = false;

		const clock = createScheduler();
		let worker = await createWorker(clock.scheduler);

		// ── Airplane mode ────────────────────────────────────────────────────
		const first = await worker.create('item', { name: 'alpha', rank: 1 });
		const second = await worker.create('item', { name: 'beta', rank: 2 });
		await worker.update('item', first.id as string, { name: 'alpha renamed' });
		await worker.update('item', first.id as string, { rank: 10 });
		await worker.delete('item', second.id as string);

		// The ids were minted locally, so they are stable from this moment on.
		expect(typeof first.id).toBe('string');
		// Everything is visible locally already.
		expect(await indexedIds(worker)).toEqual([first.id]);
		expect(worker.outboxSnapshot()).toMatchObject({
			pending_count: 5,
			sync_state: 'offline',
		});
		// Nothing reached the server.
		expect(server.list('item', { limit: 10 }).count).toBe(0);

		// ── Hard reload: a brand-new worker over the same IndexedDB ──────────
		await worker.destroy();
		// The SAME clock: a reload does not rewind wall time, and the persisted
		// `next_attempt_at` of the rows that already failed is expressed in it.
		worker = await createWorker(clock.scheduler);
		expect(worker.outboxSnapshot()?.pending_count).toBe(5);
		// The optimistic state survived the reload too.
		expect(await indexedIds(worker)).toEqual([first.id]);

		// ── Reconnect ────────────────────────────────────────────────────────
		network.online = true;
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();

		expect(worker.outboxSnapshot()).toMatchObject({
			pending_count: 0,
			failed: [],
			sync_state: 'synced',
		});

		// Exactly once, in order.
		expect(network.log).toEqual([
			'POST /api/item',
			'POST /api/item',
			`PATCH /api/item/${first.id}`,
			`PATCH /api/item/${first.id}`,
			`DELETE /api/item/${second.id}`,
		]);

		// And the server's state is what the offline session described.
		expect(server.list('item', { limit: 10 }).count).toBe(1);
		expect(server.get('item', first.id as string)).toMatchObject({
			id: first.id,
			name: 'alpha renamed',
			rank: 10,
		});
	});

	/**
	 * A network whose answers to `method` wait for `release()`. The request itself
	 * reaches the server at once.
	 */
	function holdAnswers(network: Network, method: string) {
		let release = () => {};
		const released = new Promise<void>((resolve) => (release = resolve));
		const fetch: Network['fetch'] = async (input, init) => {
			const response = await network.fetch(input, init);
			if ((init?.method ?? 'GET') === method) await released;
			return response;
		};
		return { fetch, release: () => release() };
	}

	const settle = async () => {
		for (let turn = 0; turn < 20; turn++) {
			await new Promise((resolve) => setImmediate(resolve));
		}
	};

	it("a create's answer does not undo an edit queued behind it", async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		const creates = holdAnswers(network, 'POST');
		const updates = holdAnswers({ ...network, fetch: creates.fetch }, 'PATCH');
		vi.stubGlobal('fetch', updates.fetch);
		const worker = await createWorker(createScheduler().scheduler);

		const created = await worker.create('item', { name: 'untitled' });
		const id = created.id as string;
		await worker.update('item', id, { name: 'renamed' });
		creates.release();
		await settle();

		// The create is answered and the edit is still on its way.
		expect(network.log).toEqual(['POST /api/item', `PATCH /api/item/${id}`]);
		expect((await worker.list('item', { limit: 10 })).hits[0]?.document).toMatchObject({
			name: 'renamed',
		});
		expect(await worker.get('item', id, false, undefined, true)).toMatchObject({
			name: 'renamed',
		});

		updates.release();
		await worker.drainOutbox();
		expect(server.get('item', id)).toMatchObject({ name: 'renamed' });
	});

	it("a create's answer does not bring back a row whose delete is queued", async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		const creates = holdAnswers(network, 'POST');
		const deletes = holdAnswers({ ...network, fetch: creates.fetch }, 'DELETE');
		vi.stubGlobal('fetch', deletes.fetch);
		const worker = await createWorker(createScheduler().scheduler);

		const created = await worker.create('item', { name: 'untitled' });
		await worker.delete('item', created.id as string);
		creates.release();
		await settle();
		expect(await indexedIds(worker)).toEqual([]);

		deletes.release();
		await worker.drainOutbox();
		expect(await indexedIds(worker)).toEqual([]);
		expect(server.list('item', { limit: 10 }).count).toBe(0);
	});

	it('an answer landing while an edit is still being applied does not undo it', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		const creates = holdAnswers(network, 'POST');
		vi.stubGlobal('fetch', creates.fetch);
		const worker = await createWorker(createScheduler().scheduler);
		const seen: string[] = [];
		await worker.subscribe('item', { limit: 10 }, (result: any) => {
			const name = result.hits?.[0]?.document?.name;
			if (name && name !== seen.at(-1)) seen.push(name);
			// The edit is on screen and not in the queue yet.
			if (name === 'renamed') creates.release();
		});

		const created = await worker.create('item', { name: 'untitled' });
		await settle();
		await worker.update('item', created.id as string, { name: 'renamed' });
		await settle();
		await worker.drainOutbox();
		await settle();
		expect(seen).toEqual(['untitled', 'renamed']);
	});

	it('an identical op_id replay is a no-op end to end', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const worker = await createWorker(createScheduler().scheduler);

		const created = await worker.create('item', { name: 'once' });
		await worker.drainOutbox();
		expect(server.list('item', { limit: 10 }).count).toBe(1);

		// Re-send the very request the outbox sent, byte for byte.
		const sent = network.log.length;
		const op_id = 'replayed-op';
		const body = JSON.stringify({ id: `${created.id}-twin`, name: 'once' });
		const headers = { 'content-type': 'application/json', 'Operation-ID': op_id };
		const one = await network.fetch('/api/item', { method: 'POST', headers, body });
		const two = await network.fetch('/api/item', { method: 'POST', headers, body });

		expect(one.status).toBe(200);
		expect(two.status).toBe(200);
		expect(await two.json()).toEqual(await one.json());
		expect(network.log.length).toBe(sent + 2); // both requests were made
		expect(server.list('item', { limit: 10 }).count).toBe(2); // only one row added
	});

	it('a lost response is retried and still lands exactly once', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		const failures: string[] = [];
		await worker.subscribeOutbox(
			() => {},
			(operation) => failures.push(`${operation.operation}:${operation.reason}`),
		);

		// The first POST commits on the server and then the reply is lost. The
		// client has no way to know it landed, so the drain retries the row —
		// with the same `op_id`, which is the only thing standing between this
		// and a duplicate row. It also pins the header name: the id has to
		// survive the trip the client actually makes, not one a test builds.
		let swallowed = false;
		network.swallow = (method) => {
			if (method !== 'POST' || swallowed) return false;
			swallowed = true;
			return true;
		};

		await worker.create('item', { name: 'exactly once' });
		await worker.drainOutbox();
		await clock.advance(60_000, () => worker.drainOutbox());

		expect(swallowed).toBe(true);
		expect(network.log.filter((entry) => entry.startsWith('POST')).length).toBe(2);
		expect(server.list('item', { limit: 10 }).count).toBe(1);
		expect(worker.outboxSnapshot()?.pending_count).toBe(0);
		// One row could also mean the retry was REJECTED as a duplicate id —
		// which is what happens if the `op_id` never reaches the server. The
		// retry has to have been recognised and answered, not refused.
		expect(failures).toEqual([]);
		expect(worker.outboxSnapshot()?.failed ?? []).toEqual([]);
	});

	it('a 4xx moves the mutation to the failed store and is never retried', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);

		const failures: string[] = [];
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		await worker.subscribeOutbox(
			() => {},
			(operation) => failures.push(`${operation.operation}:${operation.reason}`),
		);

		// Queue everything BEFORE the server gets a say, the way an offline
		// session does — that is the only situation in which one rejection has
		// dependants to take with it.
		network.online = false;
		const doomed = await worker.create('item', { name: 'invalid' });
		await worker.update('item', doomed.id as string, { name: 'still invalid' });
		const healthy = await worker.create('item', { name: 'fine' });

		// Reconnect into a server that rejects the doomed row's create.
		network.online = true;
		network.reject = (method, _path, body) =>
			method === 'POST' && body?.includes('invalid') ? 422 : undefined;
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();

		expect(failures).toEqual(['create:rejected', 'update:dependency_failed']);
		const snapshot = worker.outboxSnapshot()!;
		expect(snapshot.sync_state).toBe('error');
		expect(snapshot.failed.map((f) => f.error.status)).toEqual([422, 409]);
		expect(snapshot.pending_count).toBe(0);

		// The unrelated row still landed, and no amount of time retries the
		// rejected one.
		expect(server.list('item', { limit: 10 }).hits.map((h: any) => h.id)).toEqual([
			healthy.id,
		]);
		const attempts = network.log.length;
		await clock.advance(300_000, () => worker.drainOutbox());
		expect(network.log.length).toBe(attempts);
	});

	it('treats a 404 on a queued delete as success, not as a rejection', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		const created = await worker.create('item', { name: 'gone' });
		await worker.drainOutbox();

		// The row disappeared some other way — another device, or a replay whose
		// op-log entry aged out. Re-sending cannot bring it back, and the desired
		// state already holds, so this must not sit in `failed` forever.
		network.reject = (method) => (method === 'DELETE' ? 404 : undefined);
		await worker.delete('item', created.id as string);
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();

		expect(worker.outboxSnapshot()).toMatchObject({
			pending_count: 0,
			failed: [],
			sync_state: 'synced',
		});
	});

	it('retries a 5xx with backoff instead of failing it', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		let broken = true;
		network.reject = () => (broken ? 503 : undefined);
		await worker.create('item', { name: 'eventually' });
		await worker.drainOutbox();

		expect(worker.outboxSnapshot()).toMatchObject({
			pending_count: 1,
			failed: [],
			sync_state: 'offline',
		});

		broken = false;
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		expect(worker.outboxSnapshot()).toMatchObject({
			pending_count: 0,
			sync_state: 'synced',
		});
		expect(server.list('item', { limit: 10 }).count).toBe(1);
	});

	it('a sync() pull does not erase mutations that are still queued', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);

		// A row that already exists on the server and in the client index.
		vi.setSystemTime(T0);
		const existing = server.create('item', { name: 'server name' });
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		await worker.sync();
		expect(await indexedIds(worker)).toEqual([existing.id as string]);

		// Go offline and edit it, plus create something new.
		network.online = false;
		vi.setSystemTime(T0 + 5_000);
		await worker.update('item', existing.id as string, { name: 'my offline edit' });
		const fresh = await worker.create('item', { name: 'offline creation' });

		// A sync while the queue is still full. The server knows neither change.
		network.online = true;
		vi.setSystemTime(T0 + 10_000);
		server.update('item', existing.id as string, { rank: 3 });
		await worker.sync();

		// The optimistic edit is still there, layered over the synced page…
		const hits = await worker.list('item', { limit: 10 });
		const edited = hits.hits.find((hit: any) => hit.id === existing.id);
		expect((edited!.document as any).name).toBe('my offline edit');
		// …and the offline creation was not swept away by a page that lacks it.
		expect(await indexedIds(worker)).toEqual(
			[existing.id as string, fresh.id as string].sort(),
		);

		// Draining then reconciles everything with the server.
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		expect(server.get('item', existing.id as string).name).toBe('my offline edit');
		expect(server.list('item', { limit: 10 }).count).toBe(2);
	});

	it('an offline nested partial update merges into the nested object instead of replacing it', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		const row = await worker.create('item', {
			name: 'nested',
			meta: { tag: 'a', note: 'kept' },
		});
		await worker.drainOutbox();
		const id = row.id as string;

		network.online = false;
		const returned = await worker.update('item', id, { meta: { tag: 'b' } });
		expect(returned.meta).toEqual({ tag: 'b', note: 'kept' });
		expect((await worker.get('item', id))?.meta).toEqual({ tag: 'b', note: 'kept' });
		const indexed = async () =>
			(await worker.list('item', { limit: 10 })).hits.find((hit: any) => hit.id === id)
				?.document as any;
		expect((await indexed()).meta).toEqual({ tag: 'b', note: 'kept' });

		// A sync while the edit is still queued re-applies it the same way.
		network.online = true;
		network.reject = (method) => (method === 'PATCH' ? 503 : undefined);
		vi.setSystemTime(T0 + 10_000);
		server.update('item', id, { rank: 4 });
		await worker.sync();
		expect((await indexed()).meta).toEqual({ tag: 'b', note: 'kept' });

		network.reject = null;
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		expect(server.get('item', id).meta).toEqual({ tag: 'b', note: 'kept' });
	});

	it('a sync page and a refetch keep showing an edit that is still queued', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		const row = await worker.create('item', { name: 'server name' });
		await worker.drainOutbox();
		const id = row.id as string;

		// The edit cannot reach the server yet.
		network.reject = (method) => (method === 'PATCH' ? 503 : undefined);
		await worker.update('item', id, { name: 'queued edit' });
		const changes: (string | number)[] = [];
		await worker.subscribeEntityChanges((batch) =>
			changes.push(...batch.flatMap((change) => change.ids)),
		);

		// Someone else changes another field; this device syncs the row.
		vi.setSystemTime(T0 + 10_000);
		server.update('item', id, { rank: 7 });
		await worker.sync();
		// No `db.get` reader is sent to refetch the server's copy, and the
		// cached row still carries the edit.
		expect(changes).not.toContain(id);
		expect(await worker.get('item', id)).toMatchObject({ name: 'queued edit' });

		// A read that goes to the server gets its row with the edit on top.
		expect(await worker.get('item', id, true)).toMatchObject({
			name: 'queued edit',
			rank: 7,
		});
		expect(await worker.get('item', id)).toMatchObject({ name: 'queued edit', rank: 7 });
		const hits = await worker.list('item', { limit: 10 });
		expect(hits.hits.find((hit: any) => hit.id === id)?.document).toMatchObject({
			name: 'queued edit',
		});

		network.reject = null;
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		expect(server.get('item', id)).toMatchObject({ name: 'queued edit', rank: 7 });
	});

	it('a queued update with no cached row does not cache the partial projection', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		const row = await worker.create('item', { name: 'server name', rank: 5 });
		await worker.drainOutbox();
		const id = row.id as string;

		// A sync page carries the row and drops its cached copy. `rank` is not
		// searchable, so the index does not hold it.
		vi.setSystemTime(T0 + 10_000);
		server.update('item', id, { rank: 6 });
		await worker.sync();

		network.reject = (method) => (method === 'PATCH' ? 503 : undefined);
		const returned = await worker.update('item', id, { name: 'queued edit' });
		// The answer is the indexed projection plus the patch…
		expect(returned).toMatchObject({ id, name: 'queued edit' });
		expect(returned.rank).toBeUndefined();

		// …and `get()` does not serve it as the whole row: it reads the server's
		// row and applies the queued edit on top.
		network.log = [];
		expect(await worker.get('item', id)).toMatchObject({
			id,
			name: 'queued edit',
			rank: 6,
		});
		expect(network.log).toContain(`GET /api/item/${id}`);
		const hits = await worker.list('item', { limit: 10 });
		expect(hits.hits.find((hit: any) => hit.id === id)?.document).toMatchObject({
			name: 'queued edit',
		});

		network.reject = null;
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		expect(server.get('item', id)).toMatchObject({ name: 'queued edit', rank: 6 });
	});

	it('refuses an offline create on a table whose primary key is numeric', async () => {
		const server = await createTestServer();
		vi.stubGlobal('fetch', createNetwork(server).fetch);
		(globalThis as any).self = { addEventListener: vi.fn() };
		const { DatabaseWorker } = await import('./database.worker.js');
		const worker = new DatabaseWorker();
		await worker.init({
			tables: {
				item: {
					index_schema: itemTable.config.index_schema as never,
					primary_key: 'id',
					primary_key_type: 'number',
				},
			},
			db_name: `${db_name}-numeric`,
			offline: true,
		});

		await expect(worker.create('item', { name: 'nope' })).rejects.toMatchObject({
			status: 400,
		});
	});
});

describe('DatabaseWorker offline outbox — rejections, auth and listeners', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(T0);
		database_counter += 1;
		db_name = `offline-test-${database_counter}`;
	});

	afterEach(async () => {
		while (open_workers.length) await open_workers.pop()?.destroy();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	/** Wait out the fire-and-forget rollback that a rejection starts. */
	async function settle(): Promise<void> {
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	}

	it('a rejected create removes its optimistic row and tells readers', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		const changes: { entity_type: string; ids: (string | number)[] }[] = [];
		await worker.subscribeEntityChanges((batch) => changes.push(...batch));

		network.online = false;
		const doomed = await worker.create('item', { name: 'invalid' });
		expect(await indexedIds(worker)).toEqual([doomed.id]);

		network.online = true;
		network.reject = (method) => (method === 'POST' ? 422 : undefined);
		await clock.advance(60_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		await settle();

		expect(worker.outboxSnapshot()?.failed.map((f) => f.reason)).toEqual(['rejected']);
		expect(await indexedIds(worker)).toEqual([]);
		// Gone from the entity cache too: a read asks the server, which has none.
		expect(await worker.get('item', doomed.id as string)).toBeUndefined();
		expect(changes).toContainEqual({ entity_type: 'item', ids: [doomed.id] });
	});

	it('a rejected update puts the server’s row back', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		const row = await worker.create('item', { name: 'server truth' });
		await worker.drainOutbox();
		await worker.update('item', row.id as string, { name: 'refused edit' });
		network.reject = (method) => (method === 'PATCH' ? 422 : undefined);
		await worker.drainOutbox();
		await settle();

		const hits = await worker.list('item', { limit: 10 });
		expect(hits.hits.map((hit) => hit.document.name)).toEqual(['server truth']);
		expect(await worker.get('item', row.id as string)).toMatchObject({
			name: 'server truth',
		});
	});

	it('401 pauses the queue: timers and successful reads leave it paused, each resume trigger lifts it', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		// The worker listens for `online` on its global scope.
		const online_listeners: (() => void)[] = [];
		vi.stubGlobal('addEventListener', (type: string, listener: () => void) => {
			if (type === 'online') online_listeners.push(listener);
		});
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		expect(online_listeners.length).toBe(1);

		// Reads are public; writes need a session.
		let signed_out = true;
		let write_attempts = 0;
		network.reject = (method, path) => {
			if (method === 'GET' || path === '/api/sync') return undefined;
			write_attempts++;
			return signed_out ? 401 : undefined;
		};
		const nothing = async () => {};

		const triggers: [string, () => Promise<void>][] = [
			['drainOutbox()', () => worker.drainOutbox()],
			[
				'init()',
				() =>
					worker.init({
						tables: {
							item: {
								index_schema: itemTable.config.index_schema as never,
								primary_key: 'id',
								primary_key_type: 'string',
							},
						},
						entities: { item: { search_mode: 'client' } },
						db_name,
						offline: true,
						outbox_scheduler: clock.scheduler,
					}),
			],
			['online', async () => online_listeners.forEach((listener) => listener())],
		];
		let landed = 0;
		for (const [name, trigger] of triggers) {
			signed_out = true;
			const row = await worker.create('item', { name: `kept until ${name}` });
			await settle();
			expect(worker.outboxSnapshot(), name).toMatchObject({
				pending_count: 1,
				failed: [],
				sync_state: 'unauthorized',
			});

			// (a) Time alone sends nothing while paused.
			const attempts = write_attempts;
			await clock.advance(300_000, nothing);
			expect(write_attempts, name).toBe(attempts);

			// (b) Neither does a read that succeeds.
			await worker.sync();
			await worker.get('item', row.id as string, true);
			await settle();
			expect(write_attempts, name).toBe(attempts);
			expect(worker.outboxSnapshot()?.sync_state, name).toBe('unauthorized');

			// (c) The trigger resumes it.
			signed_out = false;
			await trigger();
			await settle();
			landed++;
			expect(write_attempts, name).toBe(attempts + 1);
			expect(worker.outboxSnapshot(), name).toMatchObject({
				pending_count: 0,
				sync_state: 'synced',
			});
			expect(server.list('item', { limit: 10 }).count, name).toBe(landed);
		}
	});

	it('sends at once when the network comes back, without waiting out the backoff', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const online_listeners: (() => void)[] = [];
		vi.stubGlobal('addEventListener', (type: string, listener: () => void) => {
			if (type === 'online') online_listeners.push(listener);
		});
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);
		const nothing = async () => {};

		const signals: [string, () => Promise<void>][] = [
			// The worker's own event.
			['online', async () => online_listeners.forEach((listener) => listener())],
			// What the tab sends from its `online` handler: a SharedWorker does not
			// always get the event itself.
			['retryOutboxNow()', () => worker.retryOutboxNow()],
		];
		let landed = 0;
		for (const [name, signal] of signals) {
			network.online = false;
			await worker.create('item', { name: `sent on ${name}` });
			await settle();
			// Two failures: the head row now waits 2s.
			await clock.advance(1_000, nothing);
			await settle();
			expect(worker.outboxSnapshot(), name).toMatchObject({
				pending_count: 1,
				sync_state: 'offline',
			});

			network.online = true;
			// An ordinary drain still honors the wait.
			await worker.drainOutbox();
			await settle();
			expect(server.list('item', { limit: 10 }).count, name).toBe(landed);

			await signal();
			await settle();
			landed++;
			expect(server.list('item', { limit: 10 }).count, name).toBe(landed);
			expect(worker.outboxSnapshot(), name).toMatchObject({
				pending_count: 0,
				sync_state: 'synced',
			});
		}
	});

	it('403 fails that mutation for good, rolls it back, and does not block later writes', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		const row = await worker.create('item', { name: 'server truth' });
		await worker.drainOutbox();

		// The server forbids edits to this one row, and only this one.
		network.reject = (method, path) =>
			method === 'PATCH' && path.endsWith(`/${row.id}`) ? 403 : undefined;
		await worker.update('item', row.id as string, { name: 'forbidden edit' });
		const other = await worker.create('item', { name: 'still allowed' });
		await worker.drainOutbox();
		await settle();

		const snapshot = worker.outboxSnapshot();
		expect(snapshot?.failed.map((f) => [f.reason, f.error.status])).toEqual([
			['rejected', 403],
		]);
		expect(snapshot?.pending_count).toBe(0);
		expect(snapshot?.sync_state).toBe('error');
		// The write queued behind the forbidden one still reached the server …
		expect(server.get('item', other.id as string)).toMatchObject({
			name: 'still allowed',
		});
		// … and the forbidden edit was undone locally.
		expect(await worker.get('item', row.id as string)).toMatchObject({
			name: 'server truth',
		});
	});

	it('429 retries after Retry-After instead of failing', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		let throttled = true;
		vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
			if (throttled && init?.method === 'POST') {
				return new Response(JSON.stringify({ message: 'slow down' }), {
					status: 429,
					headers: { 'Retry-After': '120' },
				});
			}
			return network.fetch(input, init);
		});
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		await worker.create('item', { name: 'patient' });
		await worker.drainOutbox();
		expect(worker.outboxSnapshot()).toMatchObject({ pending_count: 1, failed: [] });

		throttled = false;
		// The capped backoff (30s) would have retried by now; Retry-After wins.
		await clock.advance(60_000, () => worker.drainOutbox().catch(() => {}));
		expect(server.list('item', { limit: 10 }).count).toBe(0);
		await clock.advance(61_000, () => worker.drainOutbox());
		await worker.drainOutbox();
		expect(worker.outboxSnapshot()?.pending_count).toBe(0);
		expect(server.list('item', { limit: 10 }).count).toBe(1);
	});

	it('a Retry-After far in the future is capped at 5 minutes', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		let throttled = true;
		vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
			if (throttled && init?.method === 'POST') {
				return new Response(JSON.stringify({ message: 'slow down' }), {
					status: 429,
					headers: { 'Retry-After': '86400' },
				});
			}
			return network.fetch(input, init);
		});
		const clock = createScheduler();
		const worker = await createWorker(clock.scheduler);

		await worker.create('item', { name: 'not tomorrow' });
		await worker.drainOutbox();
		throttled = false;
		// Draining on demand does not jump the wait; the capped deadline does.
		await clock.advance(299_000, () => worker.drainOutbox());
		expect(server.list('item', { limit: 10 }).count).toBe(0);
		await clock.advance(2_000, () => worker.drainOutbox());
		expect(worker.outboxSnapshot()?.pending_count).toBe(0);
		expect(server.list('item', { limit: 10 }).count).toBe(1);
	});

	it('every subscribed client sees outbox state, not just the newest', async () => {
		const server = await createTestServer();
		vi.stubGlobal('fetch', createNetwork(server).fetch);
		const worker = await createWorker(createScheduler().scheduler);
		const first: number[] = [];
		const second: number[] = [];
		const { id: first_id } = await worker.subscribeOutbox((s) =>
			first.push(s.pending_count),
		);
		await worker.subscribeOutbox((s) => second.push(s.pending_count));

		await worker.create('item', { name: 'seen twice' });
		expect(first.length).toBeGreaterThan(0);
		expect(second.length).toBe(first.length);

		await worker.unsubscribeOutbox(first_id);
		const before = first.length;
		await worker.create('item', { name: 'seen once' });
		expect(first.length).toBe(before);
		expect(second.length).toBeGreaterThan(before);
		await worker.drainOutbox();
	});
});

// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
	Outbox,
	backoffDelay,
	BACKOFF_CAP_MS,
	OUTBOX_STORE,
	FAILED_STORE,
	type OutboxRow,
	type OutboxScheduler,
	type OutboxSnapshot,
	type SendResult,
} from './database.outbox.js';

// The queue in isolation: no fetch, no worker, no search index. Everything
// time-dependent is injected, so a test can prove the 30-second cap without
// waiting 30 seconds — and never flakes on a slow machine.

/** A clock + timer queue driven entirely by the test. */
function createScheduler() {
	let now = 1_000_000;
	let next_handle = 1;
	const timers = new Map<number, { at: number; fn: () => void }>();
	// Deterministic jitter: 1 means "no shortening", so a delay equals its cap.
	let random_value = 1;

	const scheduler: OutboxScheduler = {
		now: () => now,
		setTimeout: (fn, delay_ms) => {
			const handle = next_handle++;
			timers.set(handle, { at: now + delay_ms, fn });
			return handle;
		},
		clearTimeout: (handle) => {
			timers.delete(handle as number);
		},
		random: () => random_value,
	};

	return {
		scheduler,
		get now() {
			return now;
		},
		setRandom(value: number) {
			random_value = value;
		},
		/**
		 * Advance the clock and run everything that came due, oldest first,
		 * settling the async work each timer kicked off before looking again.
		 * `settle` is supplied by the harness (it awaits the outbox's in-flight
		 * drain) — without it a timer's IndexedDB round trip would still be in
		 * flight when the assertions run.
		 */
		async advance(ms: number, settle?: () => Promise<void>): Promise<void> {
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
				if (settle) await settle();
				await new Promise((resolve) => setImmediate(resolve));
			}
		},
		pending() {
			return timers.size;
		},
	};
}

let factory: IDBFactory;
let database_counter = 0;

function openDatabase(name: string, version?: number): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request =
			version === undefined ? factory.open(name) : factory.open(name, version);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
				db.createObjectStore(OUTBOX_STORE, { keyPath: 'seq', autoIncrement: true });
			}
			if (!db.objectStoreNames.contains(FAILED_STORE)) {
				db.createObjectStore(FAILED_STORE, { keyPath: 'op_id' });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function row(
	overrides: Partial<OutboxRow> & Pick<OutboxRow, 'op_id'>,
): Omit<OutboxRow, 'seq'> {
	return {
		entity_type: 'item',
		operation: 'update',
		id: 'item-1',
		patch: { name: 'x' },
		created_at: 0,
		attempts: 0,
		next_attempt_at: 0,
		...overrides,
	};
}

interface Harness {
	outbox: Outbox;
	db: IDBDatabase;
	sent: OutboxRow[];
	snapshots: OutboxSnapshot[];
	failed_events: string[];
	clock: ReturnType<typeof createScheduler>;
	reply: (fn: (row: OutboxRow) => SendResult) => void;
}

async function createHarness(name?: string): Promise<Harness> {
	const db_name = name ?? `outbox-${++database_counter}`;
	const db = await openDatabase(db_name);
	const clock = createScheduler();
	const sent: OutboxRow[] = [];
	const snapshots: OutboxSnapshot[] = [];
	const failed_events: string[] = [];
	let responder: (row: OutboxRow) => SendResult = () => ({ ok: true });

	const outbox = new Outbox({
		getDatabase: () => db,
		send: async (queued) => {
			sent.push(queued);
			return responder(queued);
		},
		onChange: (snapshot) => snapshots.push(snapshot),
		onFailed: (operation) => failed_events.push(operation.op_id),
		scheduler: clock.scheduler,
	});
	await outbox.hydrate();

	return {
		outbox,
		db,
		sent,
		snapshots,
		failed_events,
		clock: {
			...clock,
			get now() {
				return clock.now;
			},
			advance: (ms: number) => clock.advance(ms, () => outbox.whenIdle()),
		},
		reply: (fn) => {
			responder = fn;
		},
	};
}

beforeEach(() => {
	factory = new IDBFactory();
	vi.stubGlobal('indexedDB', factory);
});

describe('backoffDelay', () => {
	it('grows exponentially and never exceeds the 30s cap', () => {
		const no_jitter = () => 1;
		expect(backoffDelay(1, no_jitter)).toBe(1_000);
		expect(backoffDelay(2, no_jitter)).toBe(2_000);
		expect(backoffDelay(3, no_jitter)).toBe(4_000);
		expect(backoffDelay(6, no_jitter)).toBe(32_000 > BACKOFF_CAP_MS ? 30_000 : 32_000);
		for (let attempts = 1; attempts <= 40; attempts++) {
			expect(backoffDelay(attempts, no_jitter)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
		}
	});

	it('applies jitter in [0.5, 1) of the deterministic delay', () => {
		expect(backoffDelay(3, () => 0)).toBe(2_000);
		expect(backoffDelay(3, () => 1)).toBe(4_000);
		expect(backoffDelay(3, () => 0.5)).toBe(3_000);
	});
});

describe('Outbox draining', () => {
	it('drains in seq order, one at a time, and empties the queue', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a', operation: 'create', id: 'i1' }));
		await h.outbox.enqueue(row({ op_id: 'b', id: 'i1' }));
		await h.outbox.enqueue(row({ op_id: 'c', operation: 'delete', id: 'i2' }));

		await h.outbox.drain();

		expect(h.sent.map((r) => r.op_id)).toEqual(['a', 'b', 'c']);
		expect(h.sent.map((r) => r.seq)).toEqual([1, 2, 3]);
		expect(await h.outbox.pending()).toEqual([]);
		expect(h.outbox.snapshot()).toMatchObject({
			pending_count: 0,
			sync_state: 'synced',
		});
	});

	it('assigns a monotonic seq across worker restarts', async () => {
		const db_name = 'outbox-restart';
		const first = await createHarness(db_name);
		await first.outbox.enqueue(row({ op_id: 'a' }));
		await first.outbox.enqueue(row({ op_id: 'b' }));
		first.outbox.stop();
		first.db.close();

		// A brand-new Outbox over the same database — the worker restarting.
		const second = await createHarness(db_name);
		const enqueued = await second.outbox.enqueue(row({ op_id: 'c' }));
		expect(enqueued.seq).toBe(3);

		const queued = await second.outbox.pending();
		expect(queued.map((r) => r.op_id)).toEqual(['a', 'b', 'c']);
		expect(second.outbox.snapshot().pending_count).toBe(3);
	});

	it('stops the whole queue on a retryable failure and retries after the backoff', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		await h.outbox.enqueue(row({ op_id: 'b', id: 'other' }));

		let offline = true;
		h.reply(() => (offline ? { ok: false, retry: true } : { ok: true }));

		await h.outbox.drain();

		// `b` was never attempted: it may depend on `a`, and while offline it
		// would fail anyway.
		expect(h.sent.map((r) => r.op_id)).toEqual(['a']);
		expect(h.outbox.snapshot()).toMatchObject({
			pending_count: 2,
			sync_state: 'offline',
		});

		// Too early — the row is not due yet.
		await h.clock.advance(500);
		expect(h.sent.map((r) => r.op_id)).toEqual(['a']);

		offline = false;
		await h.clock.advance(1_000);
		expect(h.sent.map((r) => r.op_id)).toEqual(['a', 'a', 'b']);
		expect(await h.outbox.pending()).toEqual([]);
		expect(h.outbox.snapshot().sync_state).toBe('synced');
	});

	it('caps the retry delay at 30s however long the outage lasts', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		h.reply(() => ({ ok: false, retry: true }));

		await h.outbox.drain();
		// 12 more attempts: uncapped this would be 2^12 = 4096 seconds.
		for (let i = 0; i < 12; i++) await h.clock.advance(BACKOFF_CAP_MS);
		expect(h.sent.length).toBe(13);

		const [queued] = await h.outbox.pending();
		expect(queued.attempts).toBe(13);
		expect(queued.next_attempt_at - h.clock.now).toBeLessThanOrEqual(BACKOFF_CAP_MS);
	});
});

describe('Outbox failures', () => {
	it('moves a 4xx to the failed store, fires the hook, and never retries it', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'bad' }));
		h.reply(() => ({
			ok: false,
			retry: false,
			error: { message: 'Nope', status: 422, code: 'invalid' },
		}));

		await h.outbox.drain();
		expect(h.sent.length).toBe(1);
		expect(h.failed_events).toEqual(['bad']);
		expect(await h.outbox.pending()).toEqual([]);

		const [failed] = h.outbox.failed();
		expect(failed).toMatchObject({
			op_id: 'bad',
			reason: 'rejected',
			error: { status: 422, code: 'invalid' },
		});
		expect(h.outbox.snapshot().sync_state).toBe('error');

		// No timer is armed, and another drain does not re-send it.
		await h.clock.advance(BACKOFF_CAP_MS * 4);
		expect(h.sent.length).toBe(1);
	});

	it('fails later mutations on the SAME row, and keeps draining unrelated ones', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a1', operation: 'create', id: 'doomed' }));
		await h.outbox.enqueue(row({ op_id: 'a2', id: 'doomed' }));
		await h.outbox.enqueue(row({ op_id: 'b1', id: 'healthy' }));
		await h.outbox.enqueue(row({ op_id: 'a3', id: 'doomed' }));

		h.reply((queued) =>
			queued.id === 'doomed' && queued.op_id === 'a1'
				? {
						ok: false,
						retry: false,
						error: { message: 'rejected', status: 403 },
					}
				: { ok: true },
		);

		await h.outbox.drain();

		// Only `a1` was ever attempted from the doomed row; `b1` still went.
		expect(h.sent.map((r) => r.op_id)).toEqual(['a1', 'b1']);
		expect(h.failed_events).toEqual(['a1', 'a2', 'a3']);
		expect(h.outbox.failed().map((f) => f.reason)).toEqual([
			'rejected',
			'dependency_failed',
			'dependency_failed',
		]);
		expect(await h.outbox.pending()).toEqual([]);
	});

	it('retryFailed re-queues at the back of the queue, keeping its op_id', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'bad' }));
		h.reply(() => ({
			ok: false,
			retry: false,
			error: { message: 'no', status: 400 },
		}));
		await h.outbox.drain();

		// Something else queued while the failure sat there.
		h.reply(() => ({ ok: true }));
		await h.outbox.enqueue(row({ op_id: 'later', id: 'other' }));

		expect(await h.outbox.retryFailed('bad')).toBe(true);
		const order = (await h.outbox.pending()).map((r) => r.op_id);
		expect(order).toEqual(['later', 'bad']);

		await h.outbox.drain();
		expect(h.sent.map((r) => r.op_id)).toEqual(['bad', 'later', 'bad']);
		expect(h.outbox.failed()).toEqual([]);
		expect(h.outbox.snapshot().sync_state).toBe('synced');
	});

	it('discardFailed drops it permanently and clears the error state', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'bad' }));
		h.reply(() => ({
			ok: false,
			retry: false,
			error: { message: 'no', status: 400 },
		}));
		await h.outbox.drain();
		expect(h.outbox.snapshot().sync_state).toBe('error');

		expect(await h.outbox.discardFailed('bad')).toBe(true);
		expect(await h.outbox.discardFailed('bad')).toBe(false);
		expect(h.outbox.failed()).toEqual([]);
		expect(h.outbox.snapshot().sync_state).toBe('synced');
	});

	it('a failed row survives a restart in the failed store, not the queue', async () => {
		const db_name = 'outbox-failed-restart';
		const first = await createHarness(db_name);
		await first.outbox.enqueue(row({ op_id: 'bad' }));
		first.reply(() => ({
			ok: false,
			retry: false,
			error: { message: 'no', status: 400 },
		}));
		await first.outbox.drain();
		first.outbox.stop();
		first.db.close();

		const second = await createHarness(db_name);
		expect(await second.outbox.pending()).toEqual([]);
		expect(second.outbox.failed().map((f) => f.op_id)).toEqual(['bad']);
		expect(second.outbox.snapshot().sync_state).toBe('error');
	});
});

describe('Outbox scheduling', () => {
	it('drains on the idle tick without any other trigger', async () => {
		const h = await createHarness();
		h.outbox.start();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		// Nothing has called drain() — only the interval will.
		expect(h.sent.length).toBe(0);

		await h.clock.advance(30_000);
		expect(h.sent.map((r) => r.op_id)).toEqual(['a']);
		h.outbox.stop();
	});

	it('stop() disarms the tick', async () => {
		const h = await createHarness();
		h.outbox.start();
		h.outbox.stop();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		await h.clock.advance(120_000);
		expect(h.sent.length).toBe(0);
	});
});

describe('Outbox authentication pause', () => {
	it('holds every row on a 401 until resume(), without counting an attempt', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a', id: 'i1' }));
		await h.outbox.enqueue(row({ op_id: 'b', id: 'i2' }));
		h.reply(() => ({ ok: false, retry: false, paused: 'auth', status: 401 }));

		await h.outbox.drain();
		expect(h.outbox.paused).toBe(true);
		expect(h.outbox.snapshot()).toMatchObject({
			pending_count: 2,
			failed: [],
			sync_state: 'unauthorized',
		});
		expect((await h.outbox.pending())[0].attempts).toBe(0);

		// Neither the idle tick nor a plain drain sends anything while paused.
		const sent = h.sent.length;
		await h.outbox.drain();
		await h.clock.advance(120_000);
		expect(h.sent.length).toBe(sent);

		h.reply(() => ({ ok: true }));
		await h.outbox.resume();
		expect(h.outbox.snapshot()).toMatchObject({ pending_count: 0, sync_state: 'synced' });
	});

	it('uses retry_after_ms instead of the computed backoff', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		h.reply(() => ({ ok: false, retry: true, retry_after_ms: 90_000 }));
		await h.outbox.drain();

		const [queued] = await h.outbox.pending();
		expect(queued.next_attempt_at - h.clock.now).toBe(90_000);
		expect(h.outbox.snapshot().failed).toEqual([]);
	});

	it('caps retry_after_ms at 5 minutes', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		h.reply(() => ({ ok: false, retry: true, retry_after_ms: 86_400_000 }));
		await h.outbox.drain();

		const [queued] = await h.outbox.pending();
		expect(queued.next_attempt_at - h.clock.now).toBe(300_000);
	});
});

/**
 * The worker owns the connection and replaces it: a server `config_version`
 * bump reopens the database at a higher version, a `versionchange` from another
 * connection closes it, a scope switch closes it. A drain that held the
 * connection it started with across the network round trip then wrote to a
 * closed one — `InvalidStateError: The database connection is closing` on a
 * fresh profile's first create, whose sync brought the bump in mid-send — and
 * the row stayed queued to be sent a second time.
 */
describe('a connection replaced while a row is in flight', () => {
	it('finishes the row on the connection that replaced it', async () => {
		const db_name = `outbox-${++database_counter}`;
		let current: IDBDatabase | null = await openDatabase(db_name);
		const sent: string[] = [];
		const outbox = new Outbox({
			getDatabase: () => current,
			send: async (queued) => {
				sent.push(queued.op_id);
				if (sent.length === 1) {
					// The worker's reopen: close and drop, then open one version up.
					const old = current as IDBDatabase;
					old.close();
					current = null;
					current = await openDatabase(db_name, old.version + 1);
				}
				return { ok: true };
			},
			onChange: () => {},
		});
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await outbox.enqueue(row({ op_id: 'a', operation: 'create' }));
			await outbox.drain();

			expect(errors).not.toHaveBeenCalled();
			expect(sent).toEqual(['a']);
			expect(await outbox.pending()).toEqual([]);
			expect(outbox.snapshot()).toMatchObject({ pending_count: 0, sync_state: 'synced' });
		} finally {
			errors.mockRestore();
			current?.close();
		}
	});

	it('waits for a reopen still in flight when the answer comes back', async () => {
		const db_name = `outbox-${++database_counter}`;
		let current: IDBDatabase | null = await openDatabase(db_name);
		let reopening: Promise<IDBDatabase> | null = null;
		const sent: string[] = [];
		const outbox = new Outbox({
			// What the worker hands over: the connection, or the reopen to wait for.
			getDatabase: () => reopening ?? current,
			send: async (queued) => {
				sent.push(queued.op_id);
				if (sent.length === 1) {
					const old = current as IDBDatabase;
					old.close();
					current = null;
					reopening = openDatabase(db_name, old.version + 1).then((db) => {
						current = db;
						reopening = null;
						return db;
					});
				}
				return { ok: true };
			},
			onChange: () => {},
		});
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await outbox.enqueue(row({ op_id: 'a', operation: 'create' }));
			await outbox.enqueue(row({ op_id: 'b', id: 'item-2' }));
			await outbox.drain();

			expect(errors).not.toHaveBeenCalled();
			expect(sent).toEqual(['a', 'b']);
			expect(await outbox.pending()).toEqual([]);
			expect(outbox.snapshot()).toMatchObject({ pending_count: 0, sync_state: 'synced' });
		} finally {
			errors.mockRestore();
			current?.close();
		}
	});
});

/**
 * No connection and nothing reopening it — a `versionchange` close, or an
 * upgrade that failed and left the worker without one — is "could not read the
 * queue", never "the queue is empty". Reporting it as empty tells the app every
 * edit is saved while the rows still sit in IndexedDB.
 */
describe('a connection gone with nothing reopening it', () => {
	it('keeps the count, settles the snapshot and sends again once a drain can read the queue', async () => {
		const db_name = `outbox-${++database_counter}`;
		let current: IDBDatabase | null = await openDatabase(db_name);
		const clock = createScheduler();
		const sent: string[] = [];
		let answered = 0;
		const heard_after_answer: OutboxSnapshot[] = [];
		const outbox = new Outbox({
			getDatabase: () => current,
			send: async (queued) => {
				sent.push(queued.op_id);
				if (sent.length === 1) {
					// A `versionchange` close: the connection goes, nothing replaces it.
					current?.close();
					current = null;
				}
				answered = sent.length;
				return { ok: true };
			},
			onChange: (snapshot) => {
				if (answered === 1) heard_after_answer.push(snapshot);
			},
			scheduler: clock.scheduler,
		});
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await outbox.enqueue(row({ op_id: 'a', operation: 'create' }));
			await outbox.enqueue(row({ op_id: 'b', id: 'item-2' }));
			outbox.start();
			await outbox.drain();

			// The answer came back but there was nowhere to remove the row from:
			// a failed drain, logged, with the count it last knew.
			expect(errors).toHaveBeenCalledWith(
				'[database] outbox drain failed',
				expect.anything(),
			);
			expect(outbox.snapshot()).toMatchObject({
				pending_count: 2,
				sync_state: 'syncing',
			});
			// And the app heard how the attempt ended, not only that it started.
			expect(heard_after_answer).toEqual([
				{ pending_count: 2, failed: [], sync_state: 'syncing' },
			]);

			current = await openDatabase(db_name);
			await clock.advance(30_000, () => outbox.whenIdle());

			// `a` again under the same op_id, which the server applies once.
			expect(sent).toEqual(['a', 'a', 'b']);
			expect(await outbox.pending()).toEqual([]);
			expect(outbox.snapshot()).toMatchObject({ pending_count: 0, sync_state: 'synced' });
		} finally {
			outbox.stop();
			errors.mockRestore();
			current?.close();
		}
	});

	it('does not read a queue it cannot open as empty', async () => {
		const db_name = `outbox-${++database_counter}`;
		let current: IDBDatabase | null = await openDatabase(db_name);
		const snapshots: OutboxSnapshot[] = [];
		let armed = false;
		const outbox = new Outbox({
			getDatabase: () => current,
			send: async () => ({ ok: true }),
			onChange: (snapshot) => {
				snapshots.push(snapshot);
				// Gone right after the first row was removed, before the drain
				// looks at the queue again.
				if (armed && snapshot.pending_count === 1) {
					current?.close();
					current = null;
				}
			},
		});
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await outbox.enqueue(row({ op_id: 'a', operation: 'create' }));
			await outbox.enqueue(row({ op_id: 'b', id: 'item-2' }));
			armed = true;
			await outbox.drain();

			expect(errors).toHaveBeenCalledWith(
				'[database] outbox drain failed',
				expect.anything(),
			);
			expect(snapshots.some((snapshot) => snapshot.pending_count === 0)).toBe(false);
			expect(outbox.snapshot().pending_count).toBe(1);
		} finally {
			errors.mockRestore();
			current?.close();
		}
	});
});

/**
 * A sign-out, a wipe or an org switch moves the worker to another database and
 * stops the old outbox. A drain of the old one that is mid-request then has
 * nothing left to do: the rows are not this outbox's any more, the connection
 * (if any) is another database's whose `seq`s name other rows, and the app's
 * listeners now hear the new outbox.
 */
describe('a drain whose owner moved to another database', () => {
	async function switchedHarness(accessor: 'naive' | 'scoped', reply: SendResult) {
		const old_db = await openDatabase(`outbox-${++database_counter}`);
		const new_db = await openDatabase(`outbox-${++database_counter}`);
		let scope = 1;
		let current = old_db;
		const published: OutboxSnapshot[] = [];
		let switched: () => void = () => {};
		const switching = new Promise<void>((resolve) => (switched = resolve));

		const old_outbox: Outbox = new Outbox({
			getDatabase: () => (accessor === 'naive' ? current : scope === 1 ? old_db : null),
			send: async () => {
				// The switch happens while the request is out.
				old_outbox.stop();
				scope = 2;
				current = new_db;
				await switching;
				return reply;
			},
			onChange: (snapshot) => published.push(snapshot),
		});
		await old_outbox.enqueue(row({ op_id: 'old', operation: 'create' }));

		const new_outbox = new Outbox({
			getDatabase: () => new_db,
			send: async () => ({ ok: true }),
			onChange: (snapshot) => published.push(snapshot),
		});
		await new_outbox.enqueue(row({ op_id: 'new-1', id: 'n1' }));
		await new_outbox.enqueue(row({ op_id: 'new-2', id: 'n2' }));

		return { old_db, new_db, old_outbox, new_outbox, published, switched };
	}

	async function rowsIn(db: IDBDatabase): Promise<OutboxRow[]> {
		const txn = db.transaction(OUTBOX_STORE, 'readonly');
		return new Promise((resolve, reject) => {
			const request = txn.objectStore(OUTBOX_STORE).getAll();
			request.onsuccess = () => resolve(request.result as OutboxRow[]);
			request.onerror = () => reject(request.error);
		});
	}

	it('never writes its row into the new database', async () => {
		// The accessor hands over whatever is open now: the new scope's database.
		const h = await switchedHarness('naive', { ok: false, retry: true });
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const draining = h.old_outbox.drain();
			await new Promise((resolve) => setImmediate(resolve));
			await h.new_outbox.hydrate();
			h.switched();
			await draining;

			expect((await rowsIn(h.new_db)).map((queued) => queued.op_id)).toEqual([
				'new-1',
				'new-2',
			]);
			expect(h.published.at(-1)).toMatchObject({ pending_count: 2 });
			expect(errors).not.toHaveBeenCalled();
		} finally {
			errors.mockRestore();
			h.old_db.close();
			h.new_db.close();
		}
	});

	it('leaves the count the new scope reported', async () => {
		// The worker's accessor: nothing once the scope has moved on.
		const h = await switchedHarness('scoped', { ok: true });
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const draining = h.old_outbox.drain();
			await new Promise((resolve) => setImmediate(resolve));
			await h.new_outbox.hydrate();
			const heard = h.published.length;
			h.switched();
			await draining;

			expect(h.published.length).toBe(heard);
			expect(h.published.at(-1)).toMatchObject({ pending_count: 2 });
			expect((await rowsIn(h.new_db)).map((queued) => queued.op_id)).toEqual([
				'new-1',
				'new-2',
			]);
			expect(errors).not.toHaveBeenCalled();
		} finally {
			errors.mockRestore();
			h.old_db.close();
			h.new_db.close();
		}
	});
});

/**
 * The network coming back. A backoff earned while offline is a guess at when
 * the network might return; once it has, waiting it out only keeps the user's
 * edit off the server, and the app's sync dot on Offline, for no reason.
 */
describe('Outbox retryNow()', () => {
	/** Queue `a` and `b`, and let `a` fail `failures` times while offline. */
	async function backedOff(failures: number) {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'a' }));
		await h.outbox.enqueue(row({ op_id: 'b', id: 'other' }));
		let offline = true;
		h.reply(() => (offline ? { ok: false, retry: true } : { ok: true }));
		await h.outbox.drain();
		// Each rung of the ladder exactly: jitter is pinned to 1.
		for (let rung = 1; rung < failures; rung++)
			await h.clock.advance(1_000 * 2 ** (rung - 1));
		expect(h.sent.length).toBe(failures);
		const [head] = await h.outbox.pending();
		expect(head.attempts).toBe(failures);
		return {
			h,
			head,
			reconnect: () => {
				offline = false;
			},
		};
	}

	it('skips the wait and sends at once, where an ordinary drain still waits', async () => {
		const { h, reconnect } = await backedOff(3);
		reconnect();

		// The tick, a foreground return, `drainOutbox()`: all still honor the wait.
		await h.outbox.drain();
		expect(h.sent.length).toBe(3);

		await h.outbox.retryNow();
		await h.outbox.whenIdle();
		expect(h.sent.map((r) => r.op_id)).toEqual(['a', 'a', 'a', 'a', 'b']);
		expect(await h.outbox.pending()).toEqual([]);
		expect(h.outbox.snapshot()).toMatchObject({ pending_count: 0, sync_state: 'synced' });
	});

	it('keeps the attempt count', async () => {
		const { h } = await backedOff(2);
		const seen: number[] = [];
		h.reply((queued) => {
			seen.push(queued.attempts);
			return { ok: false, retry: true };
		});

		await h.outbox.retryNow();
		await h.outbox.whenIdle();
		expect(seen).toEqual([2]);
		expect((await h.outbox.pending())[0].attempts).toBe(3);
	});

	it('puts a retry that fails on the next rung of the ladder', async () => {
		const { h } = await backedOff(2);
		await h.outbox.retryNow();
		await h.outbox.whenIdle();
		expect(h.sent.length).toBe(3);

		// Third failure: 1s · 2² = 4s, not the 1s a fresh row would wait.
		const [head] = await h.outbox.pending();
		expect(head.next_attempt_at - h.clock.now).toBe(4_000);
		await h.clock.advance(3_999);
		expect(h.sent.length).toBe(3);
		await h.clock.advance(1);
		expect(h.sent.length).toBe(4);
	});

	it('sends each row once when the signal comes twice during one drain', async () => {
		// The worker's own `online` and the tab's both fire for one reconnect.
		const { h, reconnect } = await backedOff(1);
		reconnect();
		h.reply(() => {
			void h.outbox.retryNow();
			void h.outbox.retryNow();
			return { ok: true };
		});

		await h.outbox.retryNow();
		await h.outbox.whenIdle();
		expect(h.sent.map((r) => r.op_id)).toEqual(['a', 'a', 'b']);
		expect(await h.outbox.pending()).toEqual([]);
	});

	it('does not revive a row the server rejected', async () => {
		const h = await createHarness();
		await h.outbox.enqueue(row({ op_id: 'bad', id: 'doomed' }));
		h.reply(() => ({
			ok: false,
			retry: false,
			error: { message: 'Nope', status: 422, code: 'invalid' },
		}));
		await h.outbox.drain();
		await h.outbox.enqueue(row({ op_id: 'later', id: 'other' }));
		h.reply(() => ({ ok: false, retry: true }));
		await h.outbox.drain();
		expect(h.sent.map((r) => r.op_id)).toEqual(['bad', 'later']);

		h.reply(() => ({ ok: true }));
		await h.outbox.retryNow();
		await h.outbox.whenIdle();
		expect(h.sent.map((r) => r.op_id)).toEqual(['bad', 'later', 'later']);
		expect(h.outbox.failed().map((failed) => failed.op_id)).toEqual(['bad']);
		expect(await h.outbox.pending()).toEqual([]);
	});

	it('leaves no skip behind for a later drain', async () => {
		// A retry-now that found nothing waiting is used up with its drain: a
		// backoff earned afterwards is waited out.
		const h = await createHarness();
		await h.outbox.retryNow();
		await h.outbox.whenIdle();
		// A row restored with a wait still to run (a reload mid-backoff).
		await h.outbox.enqueue(
			row({ op_id: 'a', attempts: 2, next_attempt_at: h.clock.now + 2_000 }),
		);
		await h.outbox.drain();
		expect(h.sent.length).toBe(0);
	});
});

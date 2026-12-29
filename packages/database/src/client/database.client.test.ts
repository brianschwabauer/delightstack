// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileModule } from 'svelte/compiler';
import * as utilities from '@delightstack/utilities';
import * as equal from '../equal.js';
import * as search_query from '../search-query.js';
import { Database } from '../schema/schema.js';
import type * as ClientModule from './database.client.svelte.js';
import type { EntityChangeBatch, WorkerSearchResult } from './database.worker.js';
import type { DatabaseClientHooks, DatabaseEntityChange } from '../contract.js';

// The main-thread reactive layer — `DatabaseClient` and its three handles —
// against a fake worker. The package has no Svelte bundler plugin, so this file
// compiles `database.client.svelte.ts` itself, the way vite-plugin-svelte would:
// strip the types, run the runes compiler, and evaluate the result with its
// imports wired to the real Svelte client runtime, the real utilities, and a
// fake `database.worker.init.js` that hands out the worker below.

const { DelightError } = utilities;
const here = dirname(fileURLToPath(import.meta.url));
// The client builds of `svelte` and `svelte/reactivity`, by real path: a bare
// import here resolves the server build (no `browser` condition under node).
const svelte_root = realpathSync(join(here, '../../node_modules/svelte'));
const internal = await import(join(svelte_root, 'src/internal/client/index.js'));
const svelte = await import(join(svelte_root, 'src/index-client.js'));
const reactivity = await import(join(svelte_root, 'src/reactivity/index-client.js'));

/** Compile a runes module and evaluate it with `modules` as its imports. */
function evaluateRunes(
	source: string,
	filename: string,
	modules: Record<string, unknown>,
) {
	const stripped = ts.transpileModule(source, {
		compilerOptions: {
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.ESNext,
			useDefineForClassFields: true,
		},
	}).outputText;
	const compiled = compileModule(stripped, { filename, generate: 'client', dev: false })
		.js.code;
	const commonjs = ts.transpileModule(compiled, {
		compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS },
	}).outputText;
	const all: Record<string, unknown> = {
		'svelte/internal/client': internal,
		svelte,
		'svelte/reactivity': reactivity,
		...modules,
	};
	const module = { exports: {} as Record<string, unknown> };
	const load = (id: string) => {
		if (id in all) return all[id];
		throw new Error(`${filename} imports ${id}, which the harness does not provide`);
	};
	new Function('require', 'exports', 'module', commonjs)(load, module.exports, module);
	return module.exports;
}

/** `$effect.root` + `$effect`, for reading handles the way a component does. */
const { watch } = evaluateRunes(
	`export function watch(fn: () => void) {
		return $effect.root(() => {
			$effect(() => {
				fn();
			});
		});
	}`,
	'watch.svelte.js',
	{},
) as { watch: (fn: () => void) => () => void };

// ── The fake worker ─────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

/**
 * Just enough of `DatabaseWorker` for the client: every method is a spy whose
 * behavior a test can replace. Results are what the real worker returns after
 * the worker RPC (plain data; errors as transferable `DelightError`s).
 */
function createFakeWorker() {
	const entity_listeners: ((changes: EntityChangeBatch[]) => void)[] = [];
	const worker = {
		init: vi.fn(async (_config: unknown) => {}),
		sync: vi.fn(async () => ({ caught_up: true })),
		subscribeOutbox: vi.fn(async () => ({ id: 'outbox_1', snapshot: undefined })),
		unsubscribeOutbox: vi.fn(async (_id: string) => {}),
		subscribeEntityChanges: vi.fn(
			async (callback: (changes: EntityChangeBatch[]) => void, _ping?: unknown) => {
				entity_listeners.push(callback);
				return `entity_${entity_listeners.length}`;
			},
		),
		unsubscribeEntityChanges: vi.fn(async (_id: string) => {}),
		get: vi.fn(
			async (_type: string, _id: string | number, ..._rest: unknown[]) =>
				undefined as Row | undefined,
		),
		create: vi.fn(async (_type: string, data: Row) => ({ id: 'new', ...data })),
		update: vi.fn(
			async (_type: string, id: string | number, data: Row): Promise<Row> => ({
				id,
				...data,
			}),
		),
		delete: vi.fn(async (_type: string, _id: string | number) => {}),
		list: vi.fn(
			async (_type: string, _query: unknown): Promise<WorkerSearchResult> => ({
				hits: [],
				count: 0,
				mode: 'client',
			}),
		),
		subscribe: vi.fn(
			async (
				_type: string,
				_query: unknown,
				callback: (result: WorkerSearchResult) => void,
				token = 0,
				_ping?: () => unknown,
				_client_id?: string,
			) => {
				callback({ hits: [], count: 0, mode: 'client', token });
				return `sub_${++subscriptions}`;
			},
		),
		updateSubscription: vi.fn(
			async (_id: string, _query: unknown, _token?: number): Promise<boolean> => true,
		),
		unsubscribe: vi.fn(async (_id: string) => {}),
		applyExternalChange: vi.fn(
			async (
				_type: string,
				_event: string,
				_id: string | number,
				data?: Row,
			): Promise<Row | undefined> => data,
		),
		/** The worker's getter, which the RPC reads with a call. */
		offline_enabled: vi.fn(async () => false),
		drainOutbox: vi.fn(async () => {}),
		retryOutboxNow: vi.fn(async () => {}),
		destroy: vi.fn(async () => {}),
		wipe: vi.fn(async () => {}),
		/** Test helper: what the worker sends after a sync page. */
		emitEntityChanges(changes: EntityChangeBatch[]) {
			for (const listener of entity_listeners) listener(changes);
		},
	};
	let subscriptions = 0;
	return worker;
}

type FakeWorker = ReturnType<typeof createFakeWorker>;

let worker: FakeWorker;
/** Resolves `acquireWorker()` — a test can hold it to keep `init()` in flight. */
let worker_ready: Promise<void>;

/** Workers by `db_name` (one per database); a name not listed gets `worker`. */
const named_workers = new Map<string, FakeWorker>();

/**
 * Holds per name, counted like the real module: the hold is taken when the
 * acquire starts. A release below zero is recorded, never hidden.
 */
const holders = new Map<string, number>();
const over_released: string[] = [];

const fake_init_module = {
	acquireWorker: vi.fn(async (name: string, _dev?: boolean) => {
		holders.set(name, (holders.get(name) ?? 0) + 1);
		await worker_ready;
		return named_workers.get(name) ?? worker;
	}),
	getWorker: async (name: string, _dev?: boolean) => named_workers.get(name) ?? worker,
	releaseWorker: vi.fn((name: string) => {
		const count = holders.get(name) ?? 0;
		if (count === 0) over_released.push(name);
		else holders.set(name, count - 1);
	}),
	resetWorker: vi.fn(),
	isWorkerShared: () => false,
	workerHolders: (name: string) => holders.get(name) ?? 0,
};

/** Whether `promise` settles within `ms` (a hang fails the test instead of timing it out). */
async function settlesWithin(promise: Promise<unknown>, ms = 3000): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const settled = await Promise.race([
		promise.then(
			() => true,
			() => true,
		),
		new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), ms);
		}),
	]);
	clearTimeout(timer);
	return settled;
}

const client = evaluateRunes(
	readFileSync(join(here, 'database.client.svelte.ts'), 'utf8'),
	'database.client.svelte.js',
	{
		'../equal.js': equal,
		'@delightstack/utilities': utilities,
		'../search-query.js': search_query,
		'./database.worker.init.js': fake_init_module,
		'./database.idb.js': { deleteSiblingDatabases: async () => {} },
	},
) as unknown as typeof ClientModule;

const { DatabaseClient } = client;

const postTable = Database.table('post', (s) => ({
	id: s.primaryKey(),
	title: s.string().searchable(),
	body: s.string().optional(),
	meta: s.object({ x: s.number(), y: s.number() }).optional(),
}));
const tables = { post: postTable };

function createClient(hooks?: DatabaseClientHooks) {
	return new DatabaseClient({ tables, db_name: 'client-test', hooks });
}

/**
 * `init()`, then past the hydration window: before it, `EntityState.load()`
 * reads through the main-thread `fetch` (to reuse the SSR response) rather
 * than the worker.
 */
async function initHydrated(db: { init(): Promise<void> }): Promise<void> {
	await db.init();
	await new Promise((resolve) => setTimeout(resolve, 60));
}

/** Let queued microtasks, effects and promise chains all run. */
async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) {
		svelte.flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	svelte.flushSync();
}

function gate() {
	let open!: () => void;
	const promise = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { promise, open };
}

beforeEach(() => {
	worker = createFakeWorker();
	worker_ready = Promise.resolve();
	named_workers.clear();
	holders.clear();
	over_released.length = 0;
	fake_init_module.acquireWorker.mockClear();
	fake_init_module.releaseWorker.mockClear();
	// The client only initializes in a browser; give it the two globals it uses.
	const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', document);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

// ── Writes and init ─────────────────────────────────────────────────────────

describe('DatabaseClient writes and init', () => {
	it('a write before init() rejects with a 503 instead of doing nothing', async () => {
		const db = createClient();
		const failure = await db.create('post', { title: 'x' }).catch((e: unknown) => e);
		expect(DelightError.is(failure) && failure.status).toBe(503);
		expect(DelightError.is(failure) && failure.code).toBe('worker_unavailable');
		expect(worker.create).not.toHaveBeenCalled();
	});

	it('a write issued while init() is in flight waits for it', async () => {
		const held = gate();
		worker_ready = held.promise;
		const db = createClient();
		const initializing = db.init();
		const creating = db.create('post', { title: 'queued behind init' });
		await settle();
		expect(worker.create).not.toHaveBeenCalled();

		held.open();
		await initializing;
		await expect(creating).resolves.toMatchObject({ title: 'queued behind init' });
		// After the tables were registered, not before.
		expect(worker.init.mock.invocationCallOrder[0]).toBeLessThan(
			worker.create.mock.invocationCallOrder[0],
		);
	});

	it('a write after destroy() rejects with a 503', async () => {
		const db = createClient();
		await db.init();
		await db.destroy();
		await expect(db.update('post', 'p', { title: 'late' })).rejects.toMatchObject({
			status: 503,
		});
	});

	it('holds a Web Lock named by the id it gives the worker, until destroy()', async () => {
		const db = createClient();
		await db.init();
		const handle = db.list('post', { term: '' });
		const stop = watch(() => {
			void handle.items;
		});
		await settle();
		const client_id = worker.subscribe.mock.calls[0][5];
		expect(typeof client_id).toBe('string');
		expect(worker.subscribeEntityChanges.mock.calls[0]).toContain(client_id);
		const held = async () =>
			(await navigator.locks.query()).held?.some((lock) => lock.name === client_id);
		expect(await held()).toBe(true);
		stop();
		await db.destroy();
		await settle();
		expect(await held()).toBe(false);
	});

	it('`synced` turns true only after a sync that caught up', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		worker.sync.mockResolvedValueOnce({ caught_up: false });
		const db = createClient();
		await db.init();
		await settle();
		expect(db.syncing).toBe(false);
		expect(db.synced).toBe(false);

		vi.setSystemTime(Date.now() + 31_000);
		window.dispatchEvent(new Event('online'));
		await settle();
		expect(worker.sync).toHaveBeenCalledTimes(2);
		expect(db.synced).toBe(true);
		await db.destroy();
	});

	it('a boot sync that did not catch up is retried once, shortly after', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		// Skipped twice: another tab's worker holds the sync lock.
		worker.sync.mockResolvedValueOnce({ caught_up: false });
		worker.sync.mockResolvedValueOnce({ caught_up: false });
		const db = createClient();
		await db.init();
		await vi.advanceTimersByTimeAsync(0);
		expect(worker.sync).toHaveBeenCalledTimes(1);
		expect(db.synced).toBe(false);

		await vi.advanceTimersByTimeAsync(4_000);
		expect(worker.sync).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1_500);
		expect(worker.sync).toHaveBeenCalledTimes(2);

		// One retry, not a loop.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(worker.sync).toHaveBeenCalledTimes(2);
		expect(db.synced).toBe(false);
		await db.destroy();
	});

	it('a boot sync retry that catches up sets `synced`; destroy() cancels a pending one', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		worker.sync.mockResolvedValueOnce({ caught_up: false });
		const db = createClient();
		await db.init();
		await vi.advanceTimersByTimeAsync(6_000);
		expect(worker.sync).toHaveBeenCalledTimes(2);
		expect(db.synced).toBe(true);

		worker.sync.mockResolvedValueOnce({ caught_up: false });
		await db.init();
		await vi.advanceTimersByTimeAsync(0);
		expect(worker.sync).toHaveBeenCalledTimes(3);
		await db.destroy();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(worker.sync).toHaveBeenCalledTimes(3);
	});

	it('tells the worker which fields are derived', async () => {
		const noteTable = Database.table('note', (s) => ({
			id: s.primaryKey(),
			title: s.string().searchable(),
			label: s.string().derived((data) => `${data.title}!`),
		}));
		const db = new DatabaseClient({
			tables: { note: noteTable },
			db_name: 'client-test',
		});
		await db.init();
		const config = worker.init.mock.calls[0][0] as {
			tables: Record<string, { derived_fields: string[] }>;
		};
		expect(config.tables.note.derived_fields).toEqual(['label']);
		await db.destroy();
	});

	it('a failed init() leaves `initializing` for `error`, with the error readable', async () => {
		worker.init.mockRejectedValueOnce(
			utilities.DelightError.transferable({ message: 'no tables', status: 500 }),
		);
		const db = createClient();
		await expect(db.init()).rejects.toMatchObject({ message: 'no tables' });
		expect(db.status).toBe('error');
		expect(db.error).toMatchObject({ message: 'no tables', status: 500 });
		// And a write surfaces the same failure rather than a misleading one.
		await expect(db.create('post', { title: 'x' })).rejects.toMatchObject({
			message: 'no tables',
		});
	});
});

describe('DatabaseClient hooks', () => {
	function countingHooks() {
		const state = {
			subscribed: 0,
			unsubscribed: 0,
			callback: null as ((e: DatabaseEntityChange) => void) | null,
		};
		const hooks: DatabaseClientHooks = {
			onSubscribe: (callback) => {
				state.subscribed++;
				state.callback = callback;
				return () => {
					state.unsubscribed++;
				};
			},
			onReconnect: () => () => {},
		};
		return { hooks, state };
	}

	it('a second init() replaces the websocket registration instead of adding one', async () => {
		const { hooks, state } = countingHooks();
		const db = createClient(hooks);
		await db.init();
		await db.init();
		expect(state.subscribed - state.unsubscribed).toBe(1);
	});

	it('setScope() swaps in new hooks and drops the old ones', async () => {
		const first = countingHooks();
		const second = countingHooks();
		const db = createClient(first.hooks);
		await db.init();
		await db.setScope('client-test-b', { hooks: second.hooks });

		expect(first.state.subscribed - first.state.unsubscribed).toBe(0);
		expect(second.state.subscribed - second.state.unsubscribed).toBe(1);
		expect(worker.init).toHaveBeenLastCalledWith(
			expect.objectContaining({ db_name: 'client-test-b' }),
		);
	});
});

describe('DatabaseClient: one worker per db_name', () => {
	/** `worker.init` calls, as the `db_name`s they named. */
	function initNames(target: FakeWorker): string[] {
		return target.init.mock.calls.map((call) => (call[0] as { db_name: string }).db_name);
	}

	it('setScope() to another db_name unhooks from the old worker, releases it, and inits the new one', async () => {
		const worker_a = createFakeWorker();
		const worker_b = createFakeWorker();
		named_workers.set('org-a', worker_a);
		named_workers.set('org-b', worker_b);
		const db = new DatabaseClient({ tables, db_name: 'org-a', offline: true });
		await db.init();
		const posts = db.list('post', { term: '' });
		const stop = watch(() => {
			void posts.items;
		});
		await settle();
		expect(worker_a.subscribe).toHaveBeenCalledTimes(1);
		const sub_a = await worker_a.subscribe.mock.results[0].value;

		await db.setScope('org-b');
		await settle();

		// Each worker is only ever initialized for its own database.
		expect(initNames(worker_a)).toEqual(['org-a']);
		expect(initNames(worker_b)).toEqual(['org-b']);
		expect(fake_init_module.acquireWorker.mock.calls.map((call) => call[0])).toEqual([
			'org-a',
			'org-b',
		]);
		expect(fake_init_module.releaseWorker.mock.calls).toEqual([['org-a']]);
		// Everything this client registered on the old worker is gone from it,
		// before the release closes the port.
		expect(worker_a.unsubscribeOutbox).toHaveBeenCalledWith('outbox_1');
		expect(worker_a.unsubscribeEntityChanges).toHaveBeenCalledWith('entity_1');
		expect(worker_a.unsubscribe).toHaveBeenCalledWith(sub_a);
		const released_at = fake_init_module.releaseWorker.mock.invocationCallOrder[0];
		for (const spy of [
			worker_a.unsubscribeOutbox,
			worker_a.unsubscribeEntityChanges,
			worker_a.unsubscribe,
		]) {
			expect(spy.mock.invocationCallOrder[0]).toBeLessThan(released_at);
		}
		// The new worker carries the client from here: listeners, the live list,
		// and writes.
		expect(worker_b.subscribeOutbox).toHaveBeenCalledTimes(1);
		expect(worker_b.subscribeEntityChanges).toHaveBeenCalledTimes(1);
		expect(worker_b.subscribe).toHaveBeenCalledTimes(1);
		expect(worker_b.unsubscribe).not.toHaveBeenCalled();
		await db.create('post', { title: 'in org b' });
		expect(worker_b.create).toHaveBeenCalledTimes(1);
		expect(worker_a.create).not.toHaveBeenCalled();
		expect(db.status).toBe('ready');
		stop();
	});

	it('a list subscribe still in flight on the old worker is unsubscribed there before the release', async () => {
		const worker_a = createFakeWorker();
		const worker_b = createFakeWorker();
		named_workers.set('org-a', worker_a);
		named_workers.set('org-b', worker_b);
		const held = gate();
		worker_a.subscribe.mockImplementation(async () => {
			await held.promise;
			return 'sub_in_flight';
		});
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();
		const posts = db.list('post', { term: '' });
		const stop = watch(() => {
			void posts.items;
		});
		await settle();
		expect(worker_a.subscribe).toHaveBeenCalledTimes(1);

		const switching = db.setScope('org-b');
		await settle();
		// The release waits for the subscribe to land, so it can be undone.
		expect(fake_init_module.releaseWorker).not.toHaveBeenCalled();
		held.open();
		await switching;
		await settle();

		expect(worker_a.unsubscribe).toHaveBeenCalledWith('sub_in_flight');
		expect(worker_a.unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(
			fake_init_module.releaseWorker.mock.invocationCallOrder[0],
		);
		expect(worker_b.unsubscribe).not.toHaveBeenCalled();
		expect(worker_b.subscribe).toHaveBeenCalledTimes(1);
		stop();
	});

	it('a subscribe the switch gave up on is left under a lock nobody holds', async () => {
		const worker_a = createFakeWorker();
		const worker_b = createFakeWorker();
		named_workers.set('org-a', worker_a);
		named_workers.set('org-b', worker_b);
		// The old worker never answers the subscribe: the client never learns its id.
		worker_a.subscribe.mockImplementation(() => new Promise<string>(() => {}));
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();
		const posts = db.list('post', { term: '' });
		const stop = watch(() => {
			void posts.items;
		});
		await settle();
		expect(worker_a.subscribe).toHaveBeenCalledTimes(1);
		const old_name = worker_a.subscribe.mock.calls[0][5];
		expect(typeof old_name).toBe('string');
		const held = async (name: unknown) =>
			(await navigator.locks.query()).held?.some((lock) => lock.name === name);
		expect(await held(old_name)).toBe(true);

		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const switching = db.setScope('org-b');
		// Past every bounded wait of the leave.
		await vi.advanceTimersByTimeAsync(10_000);
		vi.useRealTimers();
		await switching;
		await settle();
		expect(fake_init_module.releaseWorker.mock.calls).toEqual([['org-a']]);

		// The old worker's sweep finds the name it was given free.
		expect(await held(old_name)).toBe(false);
		// The new worker is given the new name, which is held.
		expect(worker_b.subscribe).toHaveBeenCalledTimes(1);
		const new_name = worker_b.subscribe.mock.calls[0][5];
		expect(typeof new_name).toBe('string');
		expect(new_name).not.toBe(old_name);
		expect(worker_b.subscribeEntityChanges.mock.calls[0]).toContain(new_name);
		expect(await held(new_name)).toBe(true);
		stop();
		await db.destroy();
		expect(await held(new_name)).toBe(false);
	});

	it('a re-init of the same db_name keeps the worker', async () => {
		const worker_a = createFakeWorker();
		named_workers.set('org-a', worker_a);
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();
		await db.init();
		expect(initNames(worker_a)).toEqual(['org-a', 'org-a']);
		expect(fake_init_module.acquireWorker).toHaveBeenCalledTimes(1);
		expect(fake_init_module.releaseWorker).not.toHaveBeenCalled();
	});

	it('two quick setScope() calls end on the last db_name, holding one worker', async () => {
		for (const name of ['org-a', 'org-b', 'org-c'])
			named_workers.set(name, createFakeWorker());
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();
		await Promise.all([db.setScope('org-b'), db.setScope('org-c')]);

		for (const [name, target] of named_workers) {
			expect(initNames(target).every((db_name) => db_name === name)).toBe(true);
		}
		const acquired = fake_init_module.acquireWorker.mock.calls.map((call) => call[0]);
		const released = fake_init_module.releaseWorker.mock.calls.map((call) => call[0]);
		// One hold left, on the last scope.
		expect(acquired.length - released.length).toBe(1);
		expect(acquired.at(-1)).toBe('org-c');
		await db.create('post', { title: 'x' });
		expect(named_workers.get('org-c')!.create).toHaveBeenCalledTimes(1);
	});

	it('two clients on different db_names in one tab work independently', async () => {
		const worker_a = createFakeWorker();
		const worker_b = createFakeWorker();
		named_workers.set('org-a', worker_a);
		named_workers.set('org-b', worker_b);
		const db_a = new DatabaseClient({ tables, db_name: 'org-a' });
		const db_b = new DatabaseClient({ tables, db_name: 'org-b' });
		await Promise.all([db_a.init(), db_b.init()]);

		await db_a.create('post', { title: 'a' });
		await db_b.create('post', { title: 'b' });
		expect(worker_a.create).toHaveBeenCalledWith('post', { title: 'a' });
		expect(worker_b.create).toHaveBeenCalledWith('post', { title: 'b' });
		expect(initNames(worker_a)).toEqual(['org-a']);
		expect(initNames(worker_b)).toEqual(['org-b']);

		// Destroying one releases only its own worker.
		await db_b.destroy();
		expect(fake_init_module.releaseWorker.mock.calls).toEqual([['org-b']]);
		await db_a.update('post', 'p1', { title: 'a2' });
		expect(worker_a.update).toHaveBeenCalledTimes(1);
		expect(db_a.status).toBe('ready');
	});
});

describe('DatabaseClient: switches, destroy and sign-out racing each other', () => {
	function fakeWorkers(...names: string[]) {
		return names.map((name) => {
			const target = createFakeWorker();
			named_workers.set(name, target);
			return target;
		});
	}

	/** `worker.init` calls, as `db_name → Org-ID`. */
	function initsOf(target: FakeWorker): string[] {
		return target.init.mock.calls.map((call) => {
			const config = call[0] as { db_name: string; headers?: Record<string, string> };
			return `${config.db_name} → ${config.headers?.['Org-ID']}`;
		});
	}

	it('a superseded setScope() inits nothing, so no worker gets another scope’s headers', async () => {
		const [worker_a, worker_b, worker_c] = fakeWorkers('org-a', 'org-b', 'org-c');
		const db = new DatabaseClient({
			tables,
			db_name: 'org-a',
			headers: { 'Org-ID': 'org-a' },
		});
		await db.init();

		// org-b's acquire is still in flight when org-c arrives.
		const acquiring = gate();
		worker_ready = acquiring.promise;
		const to_b = db.setScope('org-b', { headers: { 'Org-ID': 'org-b' } });
		await settle();
		expect(fake_init_module.acquireWorker.mock.calls.at(-1)?.[0]).toBe('org-b');
		const to_c = db.setScope('org-c', { headers: { 'Org-ID': 'org-c' } });
		acquiring.open();
		await Promise.all([to_b, to_c]);

		expect(initsOf(worker_a)).toEqual(['org-a → org-a']);
		expect(initsOf(worker_b)).toEqual([]);
		expect(initsOf(worker_c)).toEqual(['org-c → org-c']);
		expect(worker_b.subscribeEntityChanges).not.toHaveBeenCalled();
		expect([...holders]).toEqual([
			['org-a', 0],
			['org-b', 0],
			['org-c', 1],
		]);
		expect(over_released).toEqual([]);
	});

	it('destroy() during a pending acquire releases it once, and later writes reject instead of hanging', async () => {
		const [worker_a] = fakeWorkers('org-a');
		const acquiring = gate();
		worker_ready = acquiring.promise;
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		const initializing = db.init();
		await settle();
		const destroying = db.destroy();
		acquiring.open();

		expect(await settlesWithin(Promise.allSettled([initializing, destroying]))).toBe(
			true,
		);
		expect(worker_a.init).not.toHaveBeenCalled();
		expect(holders.get('org-a')).toBe(0);
		expect(over_released).toEqual([]);
		const write = db.create('post', { title: 'x' });
		expect(await settlesWithin(write, 500)).toBe(true);
		await expect(write).rejects.toMatchObject({ status: 503 });
		expect(worker_a.create).not.toHaveBeenCalled();
	});

	it('destroy() during a leave releases once, keeping the port of another client on that name', async () => {
		const [worker_a] = fakeWorkers('org-a', 'org-b');
		const first = new DatabaseClient({ tables, db_name: 'org-a', offline: true });
		const second = new DatabaseClient({ tables, db_name: 'org-a' });
		await first.init();
		await second.init();
		expect(holders.get('org-a')).toBe(2);

		// Hold the leave in the middle of unhooking from org-a.
		const unhooking = gate();
		worker_a.unsubscribeOutbox.mockImplementation(async () => {
			await unhooking.promise;
		});
		const switching = first.setScope('org-b');
		await settle();
		const destroying = first.destroy();
		unhooking.open();

		expect(await settlesWithin(Promise.allSettled([switching, destroying]))).toBe(true);
		// Only the first client's hold went; the second keeps org-a open.
		expect(holders.get('org-a')).toBe(1);
		expect(holders.get('org-b') ?? 0).toBe(0);
		expect(over_released).toEqual([]);
		await second.create('post', { title: 'still here' });
		expect(worker_a.create).toHaveBeenCalledWith('post', { title: 'still here' });
		// And a later init of the destroyed client is not stuck behind the switch.
		expect(await settlesWithin(first.init())).toBe(true);
	});

	it('signOut() during a switch waits for it, wipes the new scope, and stays signed out', async () => {
		const [, worker_b] = fakeWorkers('org-a', 'org-b');
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();

		const acquiring = gate();
		worker_ready = acquiring.promise;
		const switching = db.setScope('org-b');
		await settle();
		const signing_out = db.signOut();
		acquiring.open();
		await Promise.all([switching, signing_out]);
		await settle();

		expect(worker_b.wipe).toHaveBeenCalledTimes(1);
		expect(db.status).toBe('signed_out');
		// The switch's init did not bring the client back (no sync started).
		expect(worker_b.sync).not.toHaveBeenCalled();
	});

	it('a list that stops while the leave waits for an attach still unsubscribes on the old worker', async () => {
		const [worker_a] = fakeWorkers('org-a', 'org-b');
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();
		const posts = db.list('post', { term: '' });
		const stop = watch(() => {
			void posts.items;
		});
		await settle();
		const sub_a = await worker_a.subscribe.mock.results[0].value;

		// A re-init whose `worker.init` is held keeps an attach in flight, so
		// the switch's leave waits on it.
		const attaching = gate();
		worker_a.init.mockImplementation(async () => {
			await attaching.promise;
		});
		const reinit = db.init();
		await settle();
		const switching = db.setScope('org-b');
		await settle();
		stop();
		await settle();
		attaching.open();
		await Promise.all([reinit, switching]);

		expect(worker_a.unsubscribe).toHaveBeenCalledWith(sub_a);
	});

	it('a superseded init() resolves only once the init that replaced it is done', async () => {
		const [, worker_b] = fakeWorkers('org-a', 'org-b');
		const initializing_b = gate();
		worker_b.init.mockImplementation(async () => {
			await initializing_b.promise;
		});
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		let first_done = false;
		const first = db.init().then(() => {
			first_done = true;
		});
		const second = db.setScope('org-b');
		await settle();
		expect(first_done).toBe(false);

		initializing_b.open();
		await Promise.all([first, second]);
		expect(db.status).toBe('ready');
	});

	it('a write in flight on the worker the client leaves rejects with scope_changed instead of hanging', async () => {
		const [worker_a] = fakeWorkers('org-a', 'org-b');
		worker_a.create.mockImplementation(() => new Promise<{ id: string }>(() => {}));
		const db = new DatabaseClient({ tables, db_name: 'org-a' });
		await db.init();

		const write = db.create('post', { title: 'never answered' });
		await settle();
		const switching = db.setScope('org-b');

		expect(await settlesWithin(write, 4000)).toBe(true);
		await expect(write).rejects.toMatchObject({ status: 409, code: 'scope_changed' });
		expect(await settlesWithin(switching)).toBe(true);
	});
});

describe('DatabaseClient headers', () => {
	function jsonResponse(body: unknown) {
		return new Response(JSON.stringify(body), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
	}

	/** A fetch that records the `Org-ID` header of every request. */
	function recordingFetch() {
		const seen: string[] = [];
		const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const path = String(input);
			seen.push(`${path.split('?')[0]} → ${new Headers(init?.headers).get('Org-ID')}`);
			if (path.startsWith('/api/image')) return jsonResponse({ id: 'img' });
			if (path.startsWith('/api/post/')) return jsonResponse({ ...server_row, id: 'p1' });
			return jsonResponse({ hits: [], count: 0 });
		});
		return { fetch, seen };
	}

	const server_row = { id: 'p1', title: 't', created_at: 1, updated_at: 1 };

	it('reach the worker on init, and setScope() can replace them', async () => {
		const worker_a = createFakeWorker();
		const worker_b = createFakeWorker();
		named_workers.set('org-a', worker_a);
		named_workers.set('org-b', worker_b);
		const db = new DatabaseClient({
			tables,
			db_name: 'org-a',
			headers: { 'Org-ID': 'org-a' },
		});
		await db.init();
		expect(worker_a.init).toHaveBeenCalledWith(
			expect.objectContaining({ headers: { 'Org-ID': 'org-a' } }),
		);
		await db.setScope('org-b', { headers: { 'Org-ID': 'org-b' } });
		expect(worker_b.init).toHaveBeenCalledWith(
			expect.objectContaining({ db_name: 'org-b', headers: { 'Org-ID': 'org-b' } }),
		);
	});

	it('ride on every main-thread request: get, entity, list and uploadImage', async () => {
		const { fetch, seen } = recordingFetch();
		vi.stubGlobal('fetch', fetch);
		// No init(): the SSR / pre-init path reads through `fetch`.
		const db = new DatabaseClient({
			tables,
			db_name: 'org-a',
			fetch,
			headers: { 'Org-ID': 'org-a' },
		});
		await db.get('post', 'p1').load();
		await db.entity('post', 'p1').load();
		await db.list('post', { term: 'x' }).load();
		await db.uploadImage(new Blob(['x']));

		expect(seen).toEqual([
			'/api/post/p1 → org-a',
			'/api/post/p1 → org-a',
			'/api/post → org-a',
			'/api/image → org-a',
		]);
	});

	it('ride on a per-call fetch passed to entity.load()', async () => {
		const { fetch: per_call, seen } = recordingFetch();
		const db = new DatabaseClient({
			tables,
			db_name: 'org-a',
			headers: { 'Org-ID': 'org-a' },
		});
		await db.entity('post', 'p1').load({ fetch: per_call });
		expect(seen).toEqual(['/api/post/p1 → org-a']);
	});

	it('leave the request alone when none are configured', async () => {
		const { fetch } = recordingFetch();
		const db = new DatabaseClient({ tables, db_name: 'org-a', fetch });
		await db.get('post', 'p1').load();
		expect(fetch.mock.calls[0]).toEqual(['/api/post/p1']);
	});
});

describe('DatabaseClient sync triggers', () => {
	it('syncs on `online` and on returning visible, at most every 30s, without a live feed', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const db = createClient();
		await db.init();
		expect(worker.sync).toHaveBeenCalledTimes(1); // the boot sync

		window.dispatchEvent(new Event('online'));
		expect(worker.sync).toHaveBeenCalledTimes(1); // throttled: just synced

		vi.setSystemTime(Date.now() + 31_000);
		document.dispatchEvent(new Event('visibilitychange'));
		expect(worker.sync).toHaveBeenCalledTimes(2);

		vi.setSystemTime(Date.now() + 31_000);
		window.dispatchEvent(new Event('online'));
		expect(worker.sync).toHaveBeenCalledTimes(3);
		await db.destroy();
	});

	it('an offline client asks the worker to drain (lifting a 401 pause) when the tab becomes visible', async () => {
		const db = new DatabaseClient({ tables, db_name: 'client-test', offline: true });
		await db.init();
		expect(worker.drainOutbox).not.toHaveBeenCalled();
		document.dispatchEvent(new Event('visibilitychange'));
		expect(worker.drainOutbox).toHaveBeenCalledTimes(1);
		await db.destroy();
	});

	it('an offline client tells the worker the network is back on every `online`', async () => {
		// A SharedWorker does not always get `online` itself. Not throttled like
		// the sync: the worker's drain is single-flight.
		const db = new DatabaseClient({ tables, db_name: 'client-test', offline: true });
		await db.init();
		window.dispatchEvent(new Event('online'));
		window.dispatchEvent(new Event('online'));
		expect(worker.retryOutboxNow).toHaveBeenCalledTimes(2);
		expect(worker.drainOutbox).not.toHaveBeenCalled();
		await db.destroy();
		window.dispatchEvent(new Event('online'));
		expect(worker.retryOutboxNow).toHaveBeenCalledTimes(2);
	});

	it('leaves it to a live feed when there is one', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const db = createClient({ isLive: () => true });
		await db.init();
		vi.setSystemTime(Date.now() + 60_000);
		window.dispatchEvent(new Event('online'));
		expect(worker.sync).toHaveBeenCalledTimes(1);
	});
});

// ── EntityState ─────────────────────────────────────────────────────────────

describe('EntityState', () => {
	const server_row = {
		id: 'p1',
		title: 'original',
		body: 'body',
		meta: { x: 1, y: 2 },
		created_at: 1,
		updated_at: 1,
	};

	it('passes no refresh callback when background refresh is skipped', async () => {
		worker.get.mockResolvedValue(server_row);
		const db = createClient();
		await initHydrated(db);
		await db.entity('post', 'p1').load();
		expect(typeof worker.get.mock.calls[0]?.[3]).toBe('function');

		worker.get.mockClear();
		const live = createClient({ isLive: () => true });
		await initHydrated(live);
		await live.entity('post', 'p1').load();
		expect(worker.get).toHaveBeenCalledTimes(1);
		expect(worker.get.mock.calls[0]?.[3]).toBeUndefined();
		expect(worker.get.mock.calls[0]?.[4]).toBe(true);
	});

	it('save() sends only the fields that changed, nested ones as a nested patch', async () => {
		worker.get.mockResolvedValue(server_row);
		const db = createClient();
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();

		post.value.title = 'edited';
		post.value.meta!.x = 5;
		await post.save();

		expect(worker.update).toHaveBeenCalledWith('post', 'p1', {
			title: 'edited',
			meta: { x: 5 },
		});
	});

	it('save() keeps what the user typed while it was in flight', async () => {
		worker.get.mockResolvedValue(server_row);
		const responded = gate();
		worker.update.mockImplementation(async (_type, id, patch) => {
			await responded.promise;
			// Another client renamed `body`'s neighbour meanwhile; the server
			// answers with its whole row.
			return { ...server_row, ...patch, id, updated_at: 2 };
		});
		const db = createClient();
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();

		post.value.title = 'saved title';
		const saving = post.save();
		await settle();
		post.value.body = 'typed during the save';
		responded.open();
		await saving;

		expect(post.server_value).toMatchObject({ title: 'saved title', body: 'body' });
		expect(post.value.title).toBe('saved title');
		expect(post.value.body).toBe('typed during the save');
		expect(post.value.updated_at).toBe(2);
		expect(post.has_changes).toBe(true);
	});

	it('an offline save keeps the fields the queued answer lacks (no entity cache)', async () => {
		worker.get.mockResolvedValue(server_row);
		worker.offline_enabled.mockResolvedValue(true);
		// What the worker answers for a server-search table with `cache: false`:
		// the patch, the id and its own clock — not the row.
		worker.update.mockImplementation(async (_type, id, patch) => ({
			...patch,
			id,
			updated_at: 5,
		}));
		const db = new DatabaseClient({
			tables,
			db_name: 'client-test',
			offline: true,
			entities: { post: { cache: false } },
		});
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();

		post.value.title = 'edited';
		await post.save();

		const expected = {
			...server_row,
			title: 'edited',
			updated_at: 5,
		};
		expect(post.value).toEqual(expected);
		expect(post.server_value).toEqual(expected);
		expect(post.has_changes).toBe(false);
	});

	it('an offline save after a sync dropped the cached row keeps unindexed fields', async () => {
		worker.get.mockResolvedValue(server_row);
		worker.offline_enabled.mockResolvedValue(true);
		// First save: the worker still has the cached row and merges into it.
		worker.update.mockImplementationOnce(async (_type, id, patch) => ({
			...server_row,
			...patch,
			id,
			updated_at: 2,
		}));
		const db = new DatabaseClient({ tables, db_name: 'client-test', offline: true });
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();
		post.value.title = 'first';
		await post.save();

		// A sync page carried the echo and dropped the cached row. The next
		// queued update can only answer with the indexed projection (`title`)
		// and the patch.
		worker.emitEntityChanges([{ entity_type: 'post', ids: ['p1'] }]);
		await settle();
		worker.update.mockImplementationOnce(async (_type, id, patch) => ({
			id,
			title: 'first',
			...patch,
			updated_at: 3,
		}));
		post.value.meta!.x = 7;
		await post.save();

		expect(worker.update).toHaveBeenLastCalledWith('post', 'p1', { meta: { x: 7 } });
		const expected = {
			...server_row,
			title: 'first',
			meta: { x: 7, y: 2 },
			updated_at: 3,
		};
		expect(post.value).toEqual(expected);
		expect(post.server_value).toEqual(expected);
		expect(post.has_changes).toBe(false);
	});

	it('without the offline queue the server’s answer replaces the row', async () => {
		worker.get.mockResolvedValue(server_row);
		const answer = { id: 'p1', title: 'edited', created_at: 1, updated_at: 9 };
		worker.update.mockResolvedValueOnce(answer);
		const db = createClient();
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();

		post.value.title = 'edited';
		await post.save();
		expect(post.server_value).toEqual(answer);
		expect(post.value).toEqual(answer);
	});

	it('a live push during an edit is folded in, and save() does not send it back', async () => {
		worker.get.mockResolvedValue(server_row);
		let push: ((event: DatabaseEntityChange) => void) | null = null;
		const db = createClient({
			onSubscribe: (callback) => {
				push = callback;
				return () => {};
			},
		});
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();

		post.value.title = 'mine';
		post.value.meta!.x = 5;
		push!({
			type: 'update',
			entity_type: 'post',
			id: 'p1',
			data: { ...server_row, body: 'theirs', meta: { x: 1, y: 9 }, updated_at: 2 },
		});
		await settle();
		// The server's whole row after the patch below.
		worker.update.mockResolvedValueOnce({
			...server_row,
			title: 'mine',
			body: 'theirs',
			meta: { x: 5, y: 9 },
			updated_at: 3,
		});

		expect(post.value).toMatchObject({
			title: 'mine',
			body: 'theirs',
			meta: { x: 5, y: 9 },
			updated_at: 2,
		});
		await post.save();
		expect(worker.update).toHaveBeenCalledWith('post', 'p1', {
			title: 'mine',
			meta: { x: 5 },
		});
		expect(post.value.body).toBe('theirs');
	});

	it('a second concurrent load() gets the entity, not undefined', async () => {
		const answered = gate();
		worker.get.mockImplementation(async () => {
			await answered.promise;
			return server_row;
		});
		const db = createClient();
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		const first = post.load();
		const second = post.load();
		answered.open();
		expect(await second).toMatchObject({ title: 'original' });
		expect(await first).toMatchObject({ title: 'original' });
		expect(worker.get).toHaveBeenCalledTimes(1);
	});

	it('a 404 settles as not found; any other failure is an error with its status', async () => {
		const db = createClient();
		await initHydrated(db);

		worker.get.mockResolvedValueOnce(undefined);
		const missing = db.entity('post', 'gone');
		await missing.load();
		expect(missing.status).toBe('ready');
		expect(missing.server_value).toBeNull();
		expect(missing.loaded).toBe(false);

		worker.get.mockRejectedValueOnce(
			utilities.DelightError.transferable({ message: 'down', status: 502 }),
		);
		const broken = db.entity('post', 'broken');
		await broken.load();
		expect(broken.status).toBe('error');
		expect(broken.error).toMatchObject({ status: 502, message: 'down' });
	});

	it('the fetch path (no worker) reports a failed response instead of loading forever', async () => {
		const fetch = vi.fn(async (input: RequestInfo | URL) =>
			String(input).endsWith('/missing')
				? new Response('{}', { status: 404 })
				: new Response(JSON.stringify({ message: 'nope' }), { status: 500 }),
		);
		const db = new DatabaseClient({ tables, db_name: 'ssr', fetch });

		const missing = db.entity('post', 'missing');
		await missing.load();
		expect(missing.status).toBe('ready');

		const broken = db.entity('post', 'broken');
		await broken.load();
		expect(broken.status).toBe('error');
		expect(broken.error).toMatchObject({ status: 500 });
	});

	it('a cached instance drops the previous scope’s row and loads again after setScope()', async () => {
		let current_scope = 'client-test';
		worker.init.mockImplementation(async (config: unknown) => {
			current_scope = (config as { db_name: string }).db_name;
		});
		worker.get.mockImplementation(async (_type, id) => ({
			...server_row,
			id,
			title: current_scope,
		}));
		const db = createClient();
		await initHydrated(db);
		const post = db.entity('post', 'p1');
		await post.load();
		post.value.body = 'unsaved edit in org A';
		expect(post.has_changes).toBe(true);

		await db.setScope('client-test-b');
		// Past the new hydration window, so the reload reads through the worker.
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(post.loaded).toBe(false);
		expect(post.has_changes).toBe(false);
		// The next read loads the new scope's row.
		await settle();
		expect(post.value).toMatchObject({ title: 'client-test-b', body: 'body' });
		expect(db.entity('post', 'p1')).toBe(post);
	});

	it('drafts (no id) are never cached or shared', async () => {
		const db = createClient();
		await initHydrated(db);
		expect(db.entity('post')).not.toBe(db.entity('post'));
		expect(db.entity('post', 'p1')).toBe(db.entity('post', 'p1'));
	});
});

// ── Handles ─────────────────────────────────────────────────────────────────

describe('ListHandle', () => {
	it('a handle stopped while `subscribe` is in flight unsubscribes what it got back', async () => {
		const subscribed = gate();
		worker.subscribe.mockImplementation(async (_type, _query, callback, token = 0) => {
			await subscribed.promise;
			callback({ hits: [], count: 0, mode: 'client', token });
			return 'sub_late';
		});
		const db = createClient();
		await db.init();
		const handle = db.list('post', { term: 'x' });

		const stop = watch(() => {
			void handle.items;
		});
		await settle();
		expect(worker.subscribe).toHaveBeenCalledTimes(1);
		stop();
		subscribed.open();
		await settle();

		expect(worker.unsubscribe).toHaveBeenCalledWith('sub_late');
	});

	it('live pushes keep landing after a refresh()', async () => {
		// The real worker echoes the token it was last handed for a subscription.
		const tokens: Record<string, number> = {};
		const callbacks: Record<string, (result: WorkerSearchResult) => void> = {};
		worker.subscribe.mockImplementation(async (_type, _query, callback, token = 0) => {
			const id = 'sub_live';
			tokens[id] = token;
			callbacks[id] = callback;
			callback({ hits: [], count: 0, mode: 'client', token });
			return id;
		});
		worker.updateSubscription.mockImplementation(
			async (id: string, _query: unknown, token = 0) => {
				tokens[id] = token;
				return true;
			},
		);
		const push = (title: string) =>
			callbacks.sub_live({
				hits: [{ id: 'p1', score: 1, document: { id: 'p1', title } }],
				count: 1,
				mode: 'client',
				token: tokens.sub_live,
			});
		const db = createClient();
		await db.init();
		const handle = db.list('post', { term: '' });
		const stop = watch(() => {
			void handle.items;
		});
		await settle();

		await handle.refresh();
		await settle();
		push('added after the refresh');
		svelte.flushSync();
		expect(handle.items).toEqual([{ id: 'p1', title: 'added after the refresh' }]);
		stop();
	});

	it('live pushes land when the query was answered once while subscribe was in flight', async () => {
		const subscribed = gate();
		const tokens: Record<string, number> = {};
		const callbacks: Record<string, (result: WorkerSearchResult) => void> = {};
		worker.subscribe.mockImplementation(async (_type, _query, callback, token = 0) => {
			await subscribed.promise;
			const id = 'sub_slow';
			tokens[id] = token;
			callbacks[id] = callback;
			callback({ hits: [], count: 0, mode: 'client', token });
			return id;
		});
		worker.updateSubscription.mockImplementation(
			async (id: string, _query: unknown, token = 0) => {
				tokens[id] = token;
				return true;
			},
		);
		const db = createClient();
		await db.init();
		const handle = db.list('post', { term: '' });
		const stop = watch(() => {
			void handle.items;
		});
		await settle();
		// A one-shot answers before the subscription exists (what a growing
		// `limit` does while the handle is still connecting).
		await handle.refresh();
		subscribed.open();
		await settle();
		await new Promise((resolve) => setTimeout(resolve, 400));
		await settle();

		callbacks.sub_slow({
			hits: [{ id: 'p1', score: 1, document: { id: 'p1', title: 'live' } }],
			count: 1,
			mode: 'client',
			token: tokens.sub_slow,
		});
		svelte.flushSync();
		expect(handle.items).toEqual([{ id: 'p1', title: 'live' }]);
		stop();
	});

	it('subscribes again when the worker no longer knows the subscription', async () => {
		const db = createClient();
		await db.init();
		const handle = db.list('post', { term: 'first' });
		const stop = watch(() => {
			void handle.items;
		});
		await settle();
		expect(worker.subscribe).toHaveBeenCalledTimes(1);

		// The dead-tab sweep dropped it (the tab was paused past the sweep).
		worker.updateSubscription.mockResolvedValueOnce(false);
		handle.query.term = 'second';
		await settle();

		expect(worker.updateSubscription).toHaveBeenCalledTimes(1);
		expect(worker.subscribe).toHaveBeenCalledTimes(2);
		expect(worker.subscribe.mock.calls[1][1]).toMatchObject({ term: 'second' });
		expect(handle.status).toBe('ready');
		stop();
	});

	it('`source` is part of the cache key', async () => {
		const db = createClient();
		await db.init();
		const auto = db.list('post', { term: 'x' });
		expect(db.list('post', { term: 'x' })).toBe(auto);
		expect(db.list('post', { term: 'x', source: 'server' })).not.toBe(auto);
	});

	it('a live handle clears and subscribes again against the new scope after setScope()', async () => {
		const scope_rows: Record<string, Row[]> = {
			'client-test': [{ id: 'a1', title: 'org A' }],
			'client-test-b': [{ id: 'b1', title: 'org B' }],
		};
		let current_scope = 'client-test';
		const callbacks: Record<string, ((result: WorkerSearchResult) => void)[]> = {};
		worker.init.mockImplementation(async (config: unknown) => {
			current_scope = (config as { db_name: string }).db_name;
		});
		worker.subscribe.mockImplementation(async (_type, _query, callback, token = 0) => {
			const rows = scope_rows[current_scope];
			callback({
				hits: rows.map((document) => ({ id: document.id as string, score: 1, document })),
				count: rows.length,
				mode: 'client',
				token,
			});
			(callbacks[current_scope] ??= []).push(callback);
			return `sub_${current_scope}`;
		});
		const db = createClient();
		await db.init();
		const static_handle = db.list('post', { term: '' });
		const function_handle = db.list('post', () => ({ term: '' }));
		const stop = watch(() => {
			void static_handle.items;
			void function_handle.items;
		});
		await settle();
		expect(static_handle.items).toEqual([{ id: 'a1', title: 'org A' }]);
		expect(function_handle.items).toEqual([{ id: 'a1', title: 'org A' }]);

		await db.setScope('client-test-b');
		await settle();
		// The new scope's rows replace the old ones …
		expect(static_handle.items).toEqual([{ id: 'b1', title: 'org B' }]);
		expect(function_handle.items).toEqual([{ id: 'b1', title: 'org B' }]);
		expect(worker.unsubscribe).toHaveBeenCalledWith('sub_client-test');
		// … and the new subscriptions are the live ones: a later push lands.
		expect(callbacks['client-test-b']).toHaveLength(2);
		for (const callback of callbacks['client-test-b']) {
			callback({
				hits: [{ id: 'b2', score: 1, document: { id: 'b2', title: 'org B, later' } }],
				count: 1,
				mode: 'client',
			});
		}
		svelte.flushSync();
		expect(static_handle.items).toEqual([{ id: 'b2', title: 'org B, later' }]);
		expect(function_handle.items).toEqual([{ id: 'b2', title: 'org B, later' }]);
		// A push on the dropped subscription no longer reaches the handle.
		for (const callback of callbacks['client-test']) {
			callback({ hits: [], count: 0, mode: 'client', token: 1_000 });
		}
		svelte.flushSync();
		expect(static_handle.items).toEqual([{ id: 'b2', title: 'org B, later' }]);
		// Still the cached handle for that query.
		expect(db.list('post', { term: '' })).toBe(static_handle);
		stop();
	});

	it('a handle nothing reads is dropped from the cache by setScope()', async () => {
		const db = createClient();
		await db.init();
		const idle = db.list('post', { term: 'idle' });
		await idle.load();
		await db.setScope('client-test-b');
		expect(db.list('post', { term: 'idle' })).not.toBe(idle);
	});

	it('handles that are only ever loaded are bounded by LRU eviction', async () => {
		const db = createClient();
		await db.init();
		const first = db.list('post', { term: 'q0' });
		await first.load();
		for (let i = 1; i <= 250; i++) await db.list('post', { term: `q${i}` }).load();
		expect(db.list('post', { term: 'q0' })).not.toBe(first);
		// Recently used handles are still shared.
		expect(db.list('post', { term: 'q250' })).toBe(db.list('post', { term: 'q250' }));
	});
});

describe('EntityHandle', () => {
	it('a live handle reads the new scope’s row after setScope()', async () => {
		let current_scope = 'client-test';
		worker.init.mockImplementation(async (config: unknown) => {
			current_scope = (config as { db_name: string }).db_name;
		});
		worker.get.mockImplementation(async (_type, id) => ({
			id,
			title: current_scope,
			created_at: 1,
			updated_at: 1,
		}));
		const db = createClient();
		await db.init();
		const handle = db.get('post', 'p1');
		const stop = watch(() => {
			void handle.value;
		});
		await settle();
		expect(handle.value).toMatchObject({ title: 'client-test' });

		await db.setScope('client-test-b');
		await settle();
		expect(handle.value).toMatchObject({ title: 'client-test-b' });
		expect(db.get('post', 'p1')).toBe(handle);
		stop();
	});

	it('refetches when the worker reports a synced change to its row', async () => {
		worker.get.mockResolvedValue({ id: 'p1', title: 'v1', created_at: 1, updated_at: 1 });
		const db = createClient();
		await db.init();
		const handle = db.get('post', 'p1');
		const stop = watch(() => {
			void handle.value;
		});
		await settle();
		expect(worker.get).toHaveBeenCalledTimes(1);

		worker.get.mockResolvedValue({ id: 'p1', title: 'v2', created_at: 1, updated_at: 2 });
		worker.emitEntityChanges([{ entity_type: 'post', ids: ['p1', 'unread'] }]);
		await settle();

		expect(worker.get).toHaveBeenCalledTimes(2);
		expect(handle.value).toMatchObject({ title: 'v2' });
		stop();
	});

	it('a write refetches only the handle on its row, and a row nobody reads refetches nothing', async () => {
		worker.get.mockImplementation(async (_type, id) => ({
			id,
			title: String(id),
			created_at: 1,
			updated_at: 1,
		}));
		const db = createClient();
		await db.init();
		const a = db.get('post', 'a');
		const b = db.get('post', 'b');
		const stop = watch(() => {
			void a.value;
			void b.value;
		});
		await settle();
		expect(worker.get).toHaveBeenCalledTimes(2);
		worker.get.mockClear();

		await db.update('post', 'unread', { title: 'x' });
		await settle();
		expect(worker.get).not.toHaveBeenCalled();

		await db.update('post', 'a', { title: 'a2' });
		await settle();
		expect(worker.get.mock.calls.map((call) => call[1])).toEqual(['a']);
		stop();
	});

	it('passes one refresh callback for every refetch, and none when background refresh is skipped', async () => {
		worker.get.mockImplementation(async (_type, id) => ({
			id,
			title: String(id),
			created_at: 1,
			updated_at: 1,
		}));
		const db = createClient();
		await db.init();
		const handle = db.get('post', 'p1');
		const stop = watch(() => {
			void handle.value;
		});
		await settle();
		await db.update('post', 'p1', { title: 'p1b' });
		await settle();
		expect(worker.get).toHaveBeenCalledTimes(2);
		const [first, second] = worker.get.mock.calls.map((call) => call[3]);
		expect(typeof first).toBe('function');
		// The same function, so the worker RPC registers it under one id.
		expect(second).toBe(first);
		stop();

		const live = createClient({ isLive: () => true });
		await live.init();
		worker.get.mockClear();
		const live_handle = live.get('post', 'p2');
		const stop_live = watch(() => {
			void live_handle.value;
		});
		await settle();
		expect(worker.get).toHaveBeenCalledTimes(1);
		expect(worker.get.mock.calls[0]?.[3]).toBeUndefined();
		expect(worker.get.mock.calls[0]?.[4]).toBe(true);
		stop_live();
	});
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileModule } from 'svelte/compiler';
import * as utilities from '@delightstack/utilities';
import * as fast_equals from 'fast-equals';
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
 * Comlink (plain data; errors as transferable `DelightError`s).
 */
function createFakeWorker() {
	const entity_listeners: ((changes: EntityChangeBatch[]) => void)[] = [];
	const worker = {
		init: vi.fn(async (_config: unknown) => {}),
		sync: vi.fn(async () => {}),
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
			) => {
				callback({ hits: [], count: 0, mode: 'client', token });
				return `sub_${++subscriptions}`;
			},
		),
		updateSubscription: vi.fn(
			async (_id: string, _query: unknown, _token?: number) => {},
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
		/**
		 * The worker's getter. Comlink hands it over as a thenable; a plain value
		 * resolves the same way.
		 */
		offline_enabled: false as boolean,
		drainOutbox: vi.fn(async () => {}),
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

const fake_init_module = {
	acquireWorker: async () => {
		await worker_ready;
		return worker;
	},
	getWorker: async () => worker,
	releaseWorker: vi.fn(),
	resetWorker: vi.fn(),
	isWorkerShared: () => false,
	workerHolders: () => 1,
};

const client = evaluateRunes(
	readFileSync(join(here, 'database.client.svelte.ts'), 'utf8'),
	'database.client.svelte.js',
	{
		comlink: { proxy: <T>(value: T) => value },
		'fast-equals': fast_equals,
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
		worker.offline_enabled = true;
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
		worker.offline_enabled = true;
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
});

// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { Database } from '../schema/schema.js';
import { createDurableObjectState } from '../search/__tests__/sqlite_harness.js';
import { createDatabaseHandle } from '../server/database.handler.js';
import type { OutboxScheduler } from './database.outbox.js';

// `WorkerInitConfig.headers` (`DatabaseClientConfig.headers`) rides on every
// request the worker makes. Two tabs on two orgs share the cookies, so a
// request that misses the `Org-ID` header lands in whichever org the server
// falls back to. The worker's fetches go through a REAL SvelteKit handler into
// a REAL DatabaseServer, and every request's headers are recorded.

vi.mock('cloudflare:workers', () => {
	class DurableObject {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	}
	return { DurableObject };
});

vi.mock('comlink', () => ({ expose: vi.fn(), proxy: (value: unknown) => value }));

const itemTable = Database.table('item', (s) => ({
	id: s.primaryKey(),
	name: s.string().searchable(),
}));

const tables = { item: itemTable as unknown as Database.Table };

const open_states: ReturnType<typeof createDurableObjectState>[] = [];

async function createTestServer() {
	const { DatabaseServer } = await import('../server/db.server.js');
	const state = createDurableObjectState();
	open_states.push(state);
	return new DatabaseServer(
		tables,
		() => undefined,
		state.ctx as never,
		{
			DEV: true,
		} as never,
	);
}

interface Sent {
	method: string;
	path: string;
	headers: Headers;
}

/** Routes the worker's fetches into the server, recording every request. */
function createNetwork(server: Awaited<ReturnType<typeof createTestServer>>) {
	const handle = createDatabaseHandle({
		getDatabase: () => server as never,
		tables,
		requireAuth: false,
	});
	const network = {
		sent: [] as Sent[],
		/** Force a status for the next matching request. */
		reject: null as ((method: string, path: string) => number | undefined) | null,
		fetch: vi.fn(async (input: string | URL, init?: RequestInit) => {
			const path = String(input);
			const method = init?.method ?? 'GET';
			network.sent.push({ method, path, headers: new Headers(init?.headers) });
			const forced = network.reject?.(method, path);
			if (forced !== undefined) {
				return new Response(JSON.stringify({ message: 'forced', code: 'forced' }), {
					status: forced,
					headers: { 'content-type': 'application/json' },
				});
			}
			const url = new URL(path, 'http://localhost');
			const event = {
				url,
				request: new Request(url, init),
				locals: {},
			} as unknown as RequestEvent;
			return handle({
				event,
				resolve: async () => new Response('not found', { status: 404 }),
			} as never);
		}),
	};
	return network;
}

/** A clock/timer the test drives, so no backoff is waited out for real. */
function createScheduler(): OutboxScheduler {
	let next_handle = 1;
	const timers = new Map<number, () => void>();
	return {
		now: () => Date.now(),
		setTimeout: (fn) => {
			const handle = next_handle++;
			timers.set(handle, fn);
			return handle;
		},
		clearTimeout: (handle) => void timers.delete(handle as number),
		random: () => 1,
	};
}

let database_counter = 0;

const open_workers: { destroy(): Promise<void> }[] = [];

async function createWorker(options: {
	headers?: Record<string, string>;
	offline?: boolean;
	db_name?: string;
}) {
	(globalThis as Record<string, unknown>).self = { addEventListener: vi.fn() };
	const { DatabaseWorker } = await import('./database.worker.js');
	const worker = new DatabaseWorker();
	const db_name = options.db_name ?? `headers-test-${++database_counter}`;
	const config = {
		tables: {
			item: {
				index_schema: itemTable.config.index_schema as never,
				primary_key: 'id',
				primary_key_type: 'string' as const,
			},
		},
		db_name,
		offline: options.offline,
		outbox_scheduler: options.offline ? createScheduler() : undefined,
		headers: options.headers,
	};
	await worker.init(config);
	open_workers.push(worker);
	return { worker, config };
}

/** Wait until `check` passes, flushing IndexedDB and promise chains between tries. */
async function until(check: () => boolean): Promise<void> {
	for (let i = 0; i < 200 && !check(); i++) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	expect(check()).toBe(true);
}

/** Every recorded request, as `METHOD /path → Org-ID`. */
function orgOf(sent: Sent[]): string[] {
	return sent.map(
		(s) => `${s.method} ${s.path.split('?')[0]} → ${s.headers.get('Org-ID')}`,
	);
}

const T0 = 1_750_000_000_000;

describe('DatabaseWorker request headers', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(T0);
	});

	afterEach(async () => {
		while (open_workers.length) await open_workers.pop()?.destroy();
		while (open_states.length) open_states.pop()?.close();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('sends them on create, update, delete, get, sync, server list and a background refresh', async () => {
		const server = await createTestServer();
		const seeded = server.create('item', { name: 'seeded' }) as unknown as { id: string };
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const { worker } = await createWorker({ headers: { 'Org-ID': 'org-a' } });

		await worker.sync();
		const created = await worker.create('item', { name: 'alpha' });
		await worker.update('item', created.id as string, { name: 'alpha 2' });
		await worker.list('item', { term: 'alpha', source: 'server' });
		// Caches the row …
		await worker.get('item', seeded.id, true);
		// … which goes stale, so the next read refreshes it in the background.
		vi.setSystemTime(T0 + 60_000);
		const refreshed = vi.fn();
		await worker.get('item', seeded.id, false, refreshed);
		await until(
			() => network.sent.filter((s) => s.path === `/api/item/${seeded.id}`).length === 2,
		);
		await worker.delete('item', created.id as string);

		expect(orgOf(network.sent)).toEqual([
			'POST /api/sync → org-a',
			'POST /api/item → org-a',
			`PATCH /api/item/${created.id} → org-a`,
			'GET /api/item → org-a',
			`GET /api/item/${seeded.id} → org-a`,
			`GET /api/item/${seeded.id} → org-a`,
			`DELETE /api/item/${created.id} → org-a`,
		]);
		// Per-request headers are kept alongside.
		expect(network.sent[1].headers.get('Content-Type')).toBe('application/json');
	});

	it('sends them on the offline queue drain and on the refetch after a rejected write', async () => {
		const server = await createTestServer();
		const seeded = server.create('item', { name: 'seeded' }) as unknown as { id: string };
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const { worker } = await createWorker({
			headers: { 'Org-ID': 'org-a' },
			offline: true,
		});

		// The rejected update is undone by refetching the row from the server.
		network.reject = (method, path) =>
			method === 'PATCH' && path === `/api/item/${seeded.id}` ? 400 : undefined;
		const created = await worker.create('item', { name: 'queued' });
		await worker.update('item', created.id as string, { name: 'queued 2' });
		await worker.update('item', seeded.id, { name: 'refused' });
		await worker.delete('item', created.id as string);
		await worker.drainOutbox();
		await until(() => network.sent.some((s) => s.method === 'GET'));

		const queued = network.sent.filter((s) => s.method !== 'GET');
		expect(queued.map((s) => s.method)).toEqual(['POST', 'PATCH', 'PATCH', 'DELETE']);
		for (const sent of network.sent) expect(sent.headers.get('Org-ID')).toBe('org-a');
		// The queue's own header is kept alongside.
		for (const sent of queued) expect(sent.headers.get('Operation-ID')).toBeTruthy();
	});

	it('a later init() replaces them, including the early return for the same db_name', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const { worker, config } = await createWorker({ headers: { 'Org-ID': 'org-a' } });

		await worker.list('item', { source: 'server' });
		// Another tab joins the same (already initialized) worker.
		await worker.init({ ...config, headers: { 'Org-ID': 'org-b' } });
		await worker.list('item', { source: 'server' });
		await worker.init({ ...config, headers: undefined });
		await worker.list('item', { source: 'server' });

		expect(network.sent.map((s) => s.headers.get('Org-ID'))).toEqual([
			'org-a',
			'org-b',
			null,
		]);
	});

	it('a header the request sets itself wins over a configured one', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const { worker } = await createWorker({
			headers: { 'Org-ID': 'org-a', 'Content-Type': 'text/plain' },
		});

		await worker.create('item', { name: 'alpha' });
		expect(network.sent[0].headers.get('Content-Type')).toBe('application/json');
		expect(network.sent[0].headers.get('Org-ID')).toBe('org-a');
	});

	it('a request header wins over a configured one whatever the case of its name', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const { worker } = await createWorker({
			headers: { 'org-id': 'org-a', 'content-type': 'text/plain' },
		});

		await worker.create('item', { name: 'alpha' });
		// One value each, not the two joined.
		expect(network.sent[0].headers.get('Content-Type')).toBe('application/json');
		expect(network.sent[0].headers.get('Org-ID')).toBe('org-a');
	});

	it('sends nothing extra without configured headers', async () => {
		const server = await createTestServer();
		const network = createNetwork(server);
		vi.stubGlobal('fetch', network.fetch);
		const { worker } = await createWorker({});

		await worker.list('item', { source: 'server' });
		// The plain one-argument call, as before headers existed.
		expect(network.fetch.mock.calls[0]).toHaveLength(1);
	});
});

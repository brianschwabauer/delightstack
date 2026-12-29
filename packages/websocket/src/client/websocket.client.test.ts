// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileModule } from 'svelte/compiler';
import type * as ClientModule from './websocket.client.svelte.js';
import type { ConnectResult } from './websocket.worker.js';

// The URL `connect()` hands the worker. The package has no Svelte bundler
// plugin, so this file compiles `websocket.client.svelte.ts` itself (strip the
// types, run the runes compiler) and evaluates it with a fake worker module.

const here = dirname(fileURLToPath(import.meta.url));
// The client build of svelte, by real path: a bare import here resolves the
// server build (no `browser` condition under node).
const svelte_root = realpathSync(join(here, '../../node_modules/svelte'));
const internal = await import(join(svelte_root, 'src/internal/client/index.js'));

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
	const all: Record<string, unknown> = { 'svelte/internal/client': internal, ...modules };
	const module = { exports: {} as Record<string, unknown> };
	const load = (id: string) => {
		if (id in all) return all[id];
		throw new Error(`${filename} imports ${id}, which the harness does not provide`);
	};
	new Function('require', 'exports', 'module', commonjs)(load, module.exports, module);
	return module.exports;
}

function createFakeWorker() {
	return {
		tab_id: 'tab-1',
		tab_lock: 'delightstack-websocket-tab:tab-1',
		connect: vi.fn(
			async (_options: {
				url: string;
				channel_name: string;
				tab_id: string;
				tab_lock: string | null;
			}): Promise<ConnectResult> => ({ watched: true, sessions: null }),
		),
		disconnect: vi.fn(async (_channel_name: string, _tab_id: string) => {}),
		nudge: vi.fn(async (_channel_name: string) => {}),
	};
}

const fake_worker = createFakeWorker();
/** What `getWsWorker()` hands out; a test swaps it to stand for a rebuilt worker. */
let current_worker = fake_worker;

const { WebsocketClient } = evaluateRunes(
	readFileSync(join(here, 'websocket.client.svelte.ts'), 'utf8'),
	'websocket.client.svelte.js',
	{ './websocket.worker.init.js': { getWsWorker: async () => current_worker } },
) as unknown as typeof ClientModule;

/** Let queued connect()/disconnect() steps run. */
function settle() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A page transition event as the browser fires it. */
function pageTransition(type: 'pageshow' | 'pagehide', persisted: boolean) {
	return Object.assign(new Event(type), { persisted });
}

/** The URL the last `connect()` handed the worker. */
function connectedUrl(): string {
	return fake_worker.connect.mock.calls.at(-1)![0].url;
}

const clients: { destroy(): Promise<void> }[] = [];

function createClient(config?: ConstructorParameters<typeof WebsocketClient>[0]) {
	const ws = new WebsocketClient(config);
	clients.push(ws);
	return ws;
}

beforeEach(() => {
	current_worker = fake_worker;
	fake_worker.connect.mockClear();
	fake_worker.disconnect.mockClear();
	const window = Object.assign(new EventTarget(), {
		location: { protocol: 'https:', host: 'app.example.com' },
	});
	vi.stubGlobal('window', window);
	vi.stubGlobal(
		'document',
		Object.assign(new EventTarget(), { visibilityState: 'visible' }),
	);
});

afterEach(async () => {
	while (clients.length) await clients.pop()?.destroy();
	vi.unstubAllGlobals();
});

describe('WebsocketClient.connect() query', () => {
	it('is appended to the prod URL, skipping undefined values', async () => {
		const ws = createClient();
		await ws.connect('org-1', { query: { org: 'org-1', unused: undefined } });
		expect(connectedUrl()).toBe('wss://app.example.com/api/websocket?org=org-1');
	});

	it('is appended to the dev URL after room and dev_query', async () => {
		const ws = createClient({
			dev: true,
			dev_worker_port: 5222,
			dev_query: { user_id: 'u1' },
		});
		await ws.connect('org-1', { query: { org: 'org-1' } });
		expect(connectedUrl()).toBe(
			'ws://localhost:5222/api/websocket?room=org-1&user_id=u1&org=org-1',
		);
	});

	it('is merged into an explicit url override', async () => {
		const ws = createClient({ url: 'wss://ws.example.com/socket?token=abc' });
		await ws.connect('org-1', { query: { org: 'org-1' } });
		expect(connectedUrl()).toBe('wss://ws.example.com/socket?token=abc&org=org-1');
	});

	it('is merged into a relative url override', async () => {
		const ws = createClient({ url: '/socket?token=abc' });
		await ws.connect('org-1', { query: { org: 'org 1' } });
		expect(connectedUrl()).toBe('/socket?token=abc&org=org+1');
	});

	it('leaves the URL alone when absent or all undefined', async () => {
		await createClient().connect('org-1');
		expect(connectedUrl()).toBe('wss://app.example.com/api/websocket');
		await createClient().connect('org-2', { query: { org: undefined } });
		expect(connectedUrl()).toBe('wss://app.example.com/api/websocket');
	});

	it('keys the connection by room', async () => {
		const ws = createClient();
		await ws.connect('org-1', { query: { org: 'org-1' } });
		expect(fake_worker.connect.mock.calls.at(-1)![0].channel_name).toBe('ws:org-1');
	});
});

describe('WebsocketClient room switching', () => {
	it('leaves the old room exactly once when disconnect() is not awaited before connect()', async () => {
		// An effect's cleanup is not awaited: `$effect(() => { ws.connect(room);
		// return () => ws.disconnect(); })` runs disconnect() then connect(next)
		// back to back. Leaving the old room twice took a second tab's place in it.
		const ws = createClient();
		await ws.connect('room-a');
		fake_worker.connect.mockClear();

		void ws.disconnect();
		await ws.connect('room-b');

		expect(fake_worker.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
		expect(
			fake_worker.connect.mock.calls.map(([options]) => options.channel_name),
		).toEqual(['ws:room-b']);
	});

	it('still leaves a room whose connect() was in flight when disconnect() was called', async () => {
		const ws = createClient();
		void ws.connect('room-a');
		await ws.disconnect();

		expect(
			fake_worker.connect.mock.calls.map(([options]) => options.channel_name),
		).toEqual(['ws:room-a']);
		expect(fake_worker.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
	});

	it('leaves the old room once when disconnect() is called while a switch is leaving it', async () => {
		// X and Y share one tab in room A. X.connect('B') is waiting on the worker
		// to leave A when X.disconnect() comes in; leaving A a second time took
		// Y's place in the room.
		const x = createClient();
		const y = createClient();
		await x.connect('room-a');
		await y.connect('room-a');
		let answer_leave!: () => void;
		fake_worker.disconnect.mockImplementationOnce(
			() => new Promise<void>((resolve) => (answer_leave = resolve)),
		);

		const switching = x.connect('room-b');
		await settle();
		expect(fake_worker.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
		const leaving = x.disconnect();
		answer_leave();
		await Promise.all([switching, leaving]);

		expect(fake_worker.disconnect.mock.calls).toEqual([
			['ws:room-a', 'tab-1'],
			['ws:room-b', 'tab-1'],
		]);
	});
});

describe('WebsocketClient worker failure', () => {
	it('joins again after a connect() the worker failed', async () => {
		const ws = createClient();
		fake_worker.connect.mockRejectedValueOnce(new Error('The websocket worker stopped'));
		await expect(ws.connect('room-a')).rejects.toThrow('The websocket worker stopped');

		await ws.connect('room-a');
		expect(
			fake_worker.connect.mock.calls.map(([options]) => options.channel_name),
		).toEqual(['ws:room-a', 'ws:room-a']);
	});

	it('joins the same room on a rebuilt worker', async () => {
		const ws = createClient();
		await ws.connect('room-a');
		const dead = fake_worker;
		dead.disconnect.mockRejectedValueOnce(new Error('The websocket worker stopped'));
		const rebuilt = createFakeWorker();
		current_worker = rebuilt;

		await ws.connect('room-a');
		expect(rebuilt.connect.mock.calls.map(([options]) => options.channel_name)).toEqual([
			'ws:room-a',
		]);
		await ws.disconnect();
		expect(rebuilt.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
	});
});

describe('WebsocketClient page lifecycle', () => {
	it('leaves on pagehide when the worker is not watching the tab', async () => {
		fake_worker.connect.mockResolvedValueOnce({ watched: false, sessions: null });
		const ws = createClient();
		await ws.connect('room-a');

		window.dispatchEvent(pageTransition('pagehide', false));
		await settle();
		expect(fake_worker.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
	});

	it('stays on pagehide when the worker is watching the tab', async () => {
		const ws = createClient();
		await ws.connect('room-a');

		window.dispatchEvent(pageTransition('pagehide', false));
		await settle();
		expect(fake_worker.disconnect).not.toHaveBeenCalled();
	});

	it('joins again when the page comes back from the back/forward cache', async () => {
		const ws = createClient();
		await ws.connect('room-a', { query: { org: 'org-1' } });
		fake_worker.connect.mockClear();

		window.dispatchEvent(pageTransition('pageshow', true));
		await settle();
		expect(fake_worker.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
		expect(
			fake_worker.connect.mock.calls.map(([options]) => options.channel_name),
		).toEqual(['ws:room-a']);
		expect(connectedUrl()).toBe('wss://app.example.com/api/websocket?org=org-1');
	});

	it('without a watching worker, leaves going into the back/forward cache and joins again coming out', async () => {
		fake_worker.connect.mockResolvedValueOnce({ watched: false, sessions: null });
		const ws = createClient();
		await ws.connect('room-a');
		fake_worker.connect.mockClear();

		window.dispatchEvent(pageTransition('pagehide', true));
		await settle();
		expect(fake_worker.disconnect.mock.calls).toEqual([['ws:room-a', 'tab-1']]);
		expect(ws.status).toBe('disconnected');

		window.dispatchEvent(pageTransition('pageshow', true));
		await settle();
		expect(
			fake_worker.connect.mock.calls.map(([options]) => options.channel_name),
		).toEqual(['ws:room-a']);
		// Joined once, not once from each listener
		expect(fake_worker.disconnect).toHaveBeenCalledTimes(1);
	});
});

describe('WebsocketClient session list on join', () => {
	it('takes the session list from the worker when joining an open room', async () => {
		const sessions = [{ ws_session_id: 'a', meta: { user_id: 'u1' } }];
		fake_worker.connect.mockResolvedValueOnce({ watched: true, sessions });
		const ws = createClient();
		const heard: unknown[] = [];
		ws.on('session:list', (message) => heard.push(message));

		await ws.connect('room-a');
		expect(ws.sessions).toEqual(sessions);
		expect(heard).toEqual([{ event: 'session:list', sessions }]);
	});
});

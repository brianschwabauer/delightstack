// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileModule } from 'svelte/compiler';
import type * as ClientModule from './websocket.client.svelte.js';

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

const fake_worker = {
	connect: vi.fn(async (_options: { url: string; channel_name: string }) => {}),
	disconnect: vi.fn(async (_channel_name: string) => {}),
	nudge: vi.fn(async (_channel_name: string) => {}),
};

const { WebsocketClient } = evaluateRunes(
	readFileSync(join(here, 'websocket.client.svelte.ts'), 'utf8'),
	'websocket.client.svelte.js',
	{ './websocket.worker.init.js': { getWsWorker: async () => fake_worker } },
) as unknown as typeof ClientModule;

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
	fake_worker.connect.mockClear();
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

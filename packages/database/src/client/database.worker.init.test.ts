// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';

// One worker connection per database name: every DatabaseClient in a tab on
// that database shares it, and one client's destroy() must not close it under
// the others. Another name (another org) gets its own connection.

vi.mock('./database.rpc.js', () => ({
	wrap: (endpoint: unknown) => ({ remote: { endpoint }, close: () => {} }),
}));

const terminated: unknown[] = [];

class FakeWorker {
	constructor(
		public url: URL,
		public options: { type?: string; name?: string },
	) {}
	terminate() {
		terminated.push(this);
	}
}

const closed: unknown[] = [];

/** Each instance stands for one tab's connection to a SharedWorker. */
class FakeSharedWorker {
	port = { close: () => closed.push(this) };
	constructor(
		public url: URL,
		public options: { type?: string; name?: string },
	) {}
}

afterEach(async () => {
	const { resetWorker } = await import('./database.worker.init.js');
	resetWorker();
	vi.unstubAllGlobals();
	terminated.length = 0;
	closed.length = 0;
});

/** The raw worker behind a wrapped one (the RPC mock wraps its endpoint). */
function rawOf(wrapped: unknown) {
	return (wrapped as { endpoint: unknown }).endpoint;
}

describe('worker connection reference counting', () => {
	it('closes the connection only when the last holder releases it', async () => {
		vi.stubGlobal('Worker', FakeWorker);
		vi.stubGlobal('SharedWorker', undefined);
		const { acquireWorker, releaseWorker, workerHolders, isWorkerShared } =
			await import('./database.worker.init.js');

		const first = await acquireWorker('org-a', true);
		const second = await acquireWorker('org-a', true);
		expect(second).toBe(first);
		expect(workerHolders('org-a')).toBe(2);
		// Where SharedWorker does not exist at all, asking must not throw.
		expect(isWorkerShared('org-a')).toBe(false);

		releaseWorker('org-a');
		expect(terminated).toHaveLength(0);
		releaseWorker('org-a');
		expect(terminated).toHaveLength(1);
		expect(workerHolders('org-a')).toBe(0);

		// A fresh acquire after the last release gets a new connection.
		expect(await acquireWorker('org-a', true)).not.toBe(first);
		releaseWorker('org-a');
	});
});

describe('one worker per database name', () => {
	it('the same name returns the same worker; different names get different ones', async () => {
		vi.stubGlobal('SharedWorker', FakeSharedWorker);
		const { getWorker, isWorkerShared } = await import('./database.worker.init.js');

		const a = await getWorker('org-a');
		expect(await getWorker('org-a')).toBe(a);
		const b = await getWorker('org-b');
		expect(b).not.toBe(a);

		// Two separate SharedWorker connections (two ports).
		expect(rawOf(b)).not.toBe(rawOf(a));
		expect(isWorkerShared('org-a')).toBe(true);
		// No worker for that name yet.
		expect(isWorkerShared('org-c')).toBe(false);
	});

	it('passes the database name as the worker name, shared and dedicated', async () => {
		const shared: FakeSharedWorker[] = [];
		const dedicated: FakeWorker[] = [];
		vi.stubGlobal(
			'SharedWorker',
			class extends FakeSharedWorker {
				constructor(url: URL, options: { type?: string; name?: string }) {
					super(url, options);
					shared.push(this);
				}
			},
		);
		vi.stubGlobal(
			'Worker',
			class extends FakeWorker {
				constructor(url: URL, options: { type?: string; name?: string }) {
					super(url, options);
					dedicated.push(this);
				}
			},
		);
		const { getWorker } = await import('./database.worker.init.js');

		await getWorker('org-a');
		await getWorker('org-b', true);
		expect(shared.map((w) => w.options)).toEqual([{ type: 'module', name: 'org-a' }]);
		expect(dedicated.map((w) => w.options)).toEqual([{ type: 'module', name: 'org-b' }]);
	});

	it('counts holders per name, and releasing one name leaves the other open', async () => {
		vi.stubGlobal('SharedWorker', FakeSharedWorker);
		const { acquireWorker, releaseWorker, workerHolders, getWorker } =
			await import('./database.worker.init.js');

		const a = await acquireWorker('org-a');
		await acquireWorker('org-a');
		const b = await acquireWorker('org-b');
		expect(workerHolders('org-a')).toBe(2);
		expect(workerHolders('org-b')).toBe(1);

		releaseWorker('org-b');
		expect(workerHolders('org-b')).toBe(0);
		expect(closed).toHaveLength(1);
		// org-a is untouched: same connection, same holders.
		expect(workerHolders('org-a')).toBe(2);
		expect(await getWorker('org-a')).toBe(a);
		// org-b comes back as a new connection.
		expect(await getWorker('org-b')).not.toBe(b);

		releaseWorker('org-a');
		expect(closed).toHaveLength(1);
		releaseWorker('org-a');
		expect(closed).toHaveLength(2);
	});

	it('terminates a dedicated worker when its last holder releases it, and only that one', async () => {
		vi.stubGlobal('Worker', FakeWorker);
		vi.stubGlobal('SharedWorker', undefined);
		const { acquireWorker, releaseWorker } = await import('./database.worker.init.js');

		const a = await acquireWorker('org-a', true);
		await acquireWorker('org-b', true);
		releaseWorker('org-b');
		expect(terminated).toHaveLength(1);
		expect(terminated[0]).not.toBe(rawOf(a));
		releaseWorker('org-a');
		expect(terminated).toEqual([expect.anything(), rawOf(a)]);
	});

	it('a worker that failed to start is not cached: the next call tries again', async () => {
		let failures = 1;
		vi.stubGlobal(
			'SharedWorker',
			class extends FakeSharedWorker {
				constructor(url: URL, options: { type?: string; name?: string }) {
					if (failures-- > 0) throw new Error('worker script failed to load');
					super(url, options);
				}
			},
		);
		const { getWorker, isWorkerShared } = await import('./database.worker.init.js');

		await expect(getWorker('org-a')).rejects.toThrow('failed to load');
		const retried = await getWorker('org-a');
		expect(rawOf(retried)).toBeDefined();
		expect(isWorkerShared('org-a')).toBe(true);
	});

	it('resetWorker(name) closes one; resetWorker() closes all', async () => {
		vi.stubGlobal('SharedWorker', FakeSharedWorker);
		const { getWorker, resetWorker, workerHolders } =
			await import('./database.worker.init.js');

		await getWorker('org-a');
		await getWorker('org-b');
		await getWorker('org-c');
		resetWorker('org-b');
		expect(closed).toHaveLength(1);
		resetWorker();
		expect(closed).toHaveLength(3);
		expect(workerHolders('org-a')).toBe(0);
	});
});

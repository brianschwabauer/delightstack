// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';

// Every DatabaseClient in a tab shares one worker connection. One client's
// destroy() must not close it under the others.

vi.mock('comlink', () => ({ wrap: (endpoint: unknown) => ({ endpoint }) }));

const terminated: unknown[] = [];

class FakeWorker {
	terminate() {
		terminated.push(this);
	}
}

afterEach(() => {
	vi.unstubAllGlobals();
	terminated.length = 0;
});

describe('worker connection reference counting', () => {
	it('closes the connection only when the last holder releases it', async () => {
		vi.stubGlobal('Worker', FakeWorker);
		vi.stubGlobal('SharedWorker', undefined);
		const { acquireWorker, releaseWorker, workerHolders, isWorkerShared } =
			await import('./database.worker.init.js');

		const first = await acquireWorker(true);
		const second = await acquireWorker(true);
		expect(second).toBe(first);
		expect(workerHolders()).toBe(2);
		// Where SharedWorker does not exist at all, asking must not throw.
		expect(isWorkerShared()).toBe(false);

		releaseWorker();
		expect(terminated).toHaveLength(0);
		releaseWorker();
		expect(terminated).toHaveLength(1);
		expect(workerHolders()).toBe(0);

		// A fresh acquire after the last release gets a new connection.
		expect(await acquireWorker(true)).not.toBe(first);
		releaseWorker();
	});
});

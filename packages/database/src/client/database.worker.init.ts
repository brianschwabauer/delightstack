import type { Remote } from 'comlink';
import type { DatabaseWorker } from './database.worker.js';

let cached: Promise<Remote<DatabaseWorker>> | undefined;
let raw_worker: Worker | SharedWorker | undefined;
/** Clients currently holding the connection (see {@link acquireWorker}). */
let holders = 0;

/**
 * Returns a comlink-wrapped DatabaseWorker instance.
 * Uses SharedWorker in production, regular Worker in dev.
 * Returns the same promise on repeated calls (singleton).
 */
export function getWorker(dev = false): Promise<Remote<DatabaseWorker>> {
	if (cached) return cached;

	cached = (async () => {
		const { wrap } = await import('comlink');

		if (typeof SharedWorker !== 'undefined' && !dev) {
			const sw = new SharedWorker(new URL('./database.worker.js', import.meta.url), {
				type: 'module',
			});
			raw_worker = sw;
			return wrap<DatabaseWorker>(sw.port) as Remote<DatabaseWorker>;
		}

		const w = new Worker(new URL('./database.worker.js', import.meta.url), {
			type: 'module',
		});
		raw_worker = w;
		return wrap<DatabaseWorker>(w) as Remote<DatabaseWorker>;
	})();

	return cached;
}

/**
 * {@link getWorker}, counted: every client that calls this holds the shared
 * connection until it calls {@link releaseWorker}. All clients in a tab share
 * one port (or one dedicated Worker), so one client's teardown must not close
 * it under the others.
 */
export function acquireWorker(dev = false): Promise<Remote<DatabaseWorker>> {
	holders++;
	return getWorker(dev);
}

/** How many clients currently hold the connection. */
export function workerHolders(): number {
	return holders;
}

/**
 * Drop one client's hold. The port is closed (or the dedicated Worker
 * terminated) only when the last holder lets go.
 */
export function releaseWorker(): void {
	if (holders === 0) return;
	holders--;
	if (holders === 0) resetWorker();
}

/**
 * Whether the current worker is a SharedWorker (shared across tabs).
 * Returns false when no worker has been created yet.
 */
export function isWorkerShared(): boolean {
	return typeof SharedWorker !== 'undefined' && raw_worker instanceof SharedWorker;
}

/**
 * Terminates the worker (or closes this tab's port) and clears the cached
 * instance — for every client in the tab, whatever its hold count. Clients
 * use {@link releaseWorker}.
 */
export function resetWorker(): void {
	if (raw_worker) {
		// `SharedWorker` is not defined at all where it is unsupported (Chrome
		// on Android), and `instanceof` against an undefined name throws.
		if (isWorkerShared()) {
			(raw_worker as SharedWorker).port.close();
		} else {
			(raw_worker as Worker).terminate();
		}
		raw_worker = undefined;
	}
	cached = undefined;
	holders = 0;
}

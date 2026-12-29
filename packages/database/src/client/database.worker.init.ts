import { wrap, type Remote, type RpcConnection } from './database.rpc.js';
import type { DatabaseWorker } from './database.worker.js';

/**
 * One worker connection per database. The name is the client's `db_name`, and
 * a SharedWorker's `name` is part of its identity: tabs on the same database
 * share one worker, while a tab on another database (another org) gets its
 * own. A tab can therefore stay on its org while the next tab opens another.
 */
interface WorkerEntry {
	promise: Promise<Remote<DatabaseWorker>>;
	raw: Worker | SharedWorker;
	connection: RpcConnection<DatabaseWorker>;
	/** Clients in this tab holding the connection (see {@link acquireWorker}). */
	holders: number;
}

const workers = new Map<string, WorkerEntry>();

/** `SharedWorker` is not defined at all where it is unsupported (Chrome on Android). */
function isShared(raw: Worker | SharedWorker | undefined): raw is SharedWorker {
	return typeof SharedWorker !== 'undefined' && raw instanceof SharedWorker;
}

/**
 * Reject the calls still waiting on the connection (a call on a closed port
 * would otherwise never settle), then close this tab's port to a
 * SharedWorker, or terminate a dedicated Worker.
 */
function close(entry: WorkerEntry): void {
	entry.connection.close();
	if (isShared(entry.raw)) entry.raw.port.close();
	else (entry.raw as Worker).terminate();
}

/**
 * Returns the DatabaseWorker for the database `name`, over the worker RPC.
 * Uses a SharedWorker named `name` in production and a dedicated Worker in dev.
 * Repeated calls with the same name return the same promise.
 */
export function getWorker(name: string, dev = false): Promise<Remote<DatabaseWorker>> {
	const existing = workers.get(name);
	if (existing) return existing.promise;

	let raw: Worker | SharedWorker;
	let connection: RpcConnection<DatabaseWorker>;
	try {
		if (typeof SharedWorker !== 'undefined' && !dev) {
			const shared = new SharedWorker(new URL('./database.worker.js', import.meta.url), {
				type: 'module',
				name,
			});
			raw = shared;
			connection = wrap<DatabaseWorker>(shared.port);
		} else {
			const dedicated = new Worker(new URL('./database.worker.js', import.meta.url), {
				type: 'module',
				name,
			});
			raw = dedicated;
			connection = wrap<DatabaseWorker>(dedicated);
		}
	} catch (error) {
		// A worker that failed to start is not cached: the next call tries again.
		return Promise.reject(error);
	}
	const entry: WorkerEntry = {
		promise: Promise.resolve(connection.remote),
		raw,
		connection,
		holders: 0,
	};
	workers.set(name, entry);
	return entry.promise;
}

/**
 * {@link getWorker}, counted: every client that calls this holds the
 * connection to `name` until it calls {@link releaseWorker} with the same
 * name. All clients in a tab on one database share one port (or one
 * dedicated Worker), so one client's teardown must not close it under the
 * others.
 */
export function acquireWorker(
	name: string,
	dev = false,
): Promise<Remote<DatabaseWorker>> {
	const promise = getWorker(name, dev);
	// Absent when the worker failed to start: there is no hold to take.
	const entry = workers.get(name);
	if (entry) entry.holders++;
	return promise;
}

/** How many clients in this tab currently hold the connection to `name`. */
export function workerHolders(name: string): number {
	return workers.get(name)?.holders ?? 0;
}

/**
 * Drop one client's hold on `name`. The port is closed (or the dedicated
 * Worker terminated) only when the last holder lets go. Workers for other
 * names are untouched.
 */
export function releaseWorker(name: string): void {
	const entry = workers.get(name);
	if (!entry || entry.holders === 0) return;
	entry.holders--;
	if (entry.holders === 0) resetWorker(name);
}

/**
 * Whether the worker for `name` is a SharedWorker (shared across tabs).
 * Returns false when no worker for that name has been created yet.
 */
export function isWorkerShared(name: string): boolean {
	return isShared(workers.get(name)?.raw);
}

/**
 * Terminates the worker for `name` (or closes this tab's port to it) and
 * clears it, for every client in the tab, whatever its hold count. Without a
 * name, every worker goes. Clients use {@link releaseWorker}.
 */
export function resetWorker(name?: string): void {
	const names = name === undefined ? [...workers.keys()] : [name];
	for (const key of names) {
		const entry = workers.get(key);
		if (!entry) continue;
		workers.delete(key);
		close(entry);
	}
}

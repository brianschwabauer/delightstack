import type { Remote } from 'comlink';
import type { DatabaseWorker } from './database.worker.js';

/**
 * One worker connection per database. The name is the client's `db_name`, and
 * a SharedWorker's `name` is part of its identity: tabs on the same database
 * share one worker, while a tab on another database (another org) gets its
 * own. A tab can therefore stay on its org while the next tab opens another.
 */
interface WorkerEntry {
	promise: Promise<Remote<DatabaseWorker>>;
	/** Set once the worker is constructed (after comlink loads). */
	raw: Worker | SharedWorker | undefined;
	/** Clients in this tab holding the connection (see {@link acquireWorker}). */
	holders: number;
}

const workers = new Map<string, WorkerEntry>();

/** `SharedWorker` is not defined at all where it is unsupported (Chrome on Android). */
function isShared(raw: Worker | SharedWorker | undefined): raw is SharedWorker {
	return typeof SharedWorker !== 'undefined' && raw instanceof SharedWorker;
}

/** Close this tab's port to a SharedWorker, or terminate a dedicated Worker. */
function close(raw: Worker | SharedWorker): void {
	if (isShared(raw)) raw.port.close();
	else (raw as Worker).terminate();
}

/**
 * Returns the comlink-wrapped DatabaseWorker for the database `name`.
 * Uses a SharedWorker named `name` in production and a dedicated Worker in dev.
 * Repeated calls with the same name return the same promise.
 */
export function getWorker(name: string, dev = false): Promise<Remote<DatabaseWorker>> {
	const existing = workers.get(name);
	if (existing) return existing.promise;

	const state: Omit<WorkerEntry, 'promise'> = { raw: undefined, holders: 0 };
	const entry: WorkerEntry = Object.assign(state, { promise: spawn(name, dev, state) });
	workers.set(name, entry);
	// A worker that failed to start is not cached: the next call tries again.
	entry.promise.catch(() => {
		if (workers.get(name) === entry) workers.delete(name);
	});
	return entry.promise;
}

async function spawn(
	name: string,
	dev: boolean,
	state: Omit<WorkerEntry, 'promise'>,
): Promise<Remote<DatabaseWorker>> {
	const { wrap } = await import('comlink');

	let raw: Worker | SharedWorker;
	let remote: Remote<DatabaseWorker>;
	if (typeof SharedWorker !== 'undefined' && !dev) {
		const sw = new SharedWorker(new URL('./database.worker.js', import.meta.url), {
			type: 'module',
			name,
		});
		raw = sw;
		remote = wrap<DatabaseWorker>(sw.port) as Remote<DatabaseWorker>;
	} else {
		const w = new Worker(new URL('./database.worker.js', import.meta.url), {
			type: 'module',
			name,
		});
		raw = w;
		remote = wrap<DatabaseWorker>(w) as Remote<DatabaseWorker>;
	}
	// Reset while comlink was loading: nobody holds this worker anymore.
	if (workers.get(name) === state) state.raw = raw;
	else close(raw);
	return remote;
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
	(workers.get(name) as WorkerEntry).holders++;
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
		if (entry.raw) close(entry.raw);
	}
}

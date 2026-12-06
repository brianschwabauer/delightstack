/**
 * The IndexedDB backend.
 *
 * ## Why it exists
 *
 * {@link OpfsCrdtStorage} is durable only with `createSyncAccessHandle()`,
 * which browsers expose to **dedicated** workers alone. A `SharedWorker` — the
 * natural home for one `CrdtClient` per device, shared by every tab — does not
 * get it, so there `OpfsCrdtStorage.durable` is false. IndexedDB is in every
 * worker of every target browser.
 *
 * ## Layout
 *
 * One database per name (one per workspace), three object stores:
 *
 * - `snapshot` — the whole document's bytes, keyed by `node_id`;
 * - `log` — the framed records of {@link encodeUpdateRecord} /
 *   {@link encodeAckRecord}, keyed `[node_id, n]` with `n` rising for the life
 *   of the document, so a range read returns them in append order and
 *   {@link decodePendingLog} reads their concatenation exactly as it reads
 *   OPFS's `pending.log`;
 * - `meta` — {@link StoredDocMeta} by `node_id`, for the quota sweeper.
 *
 * ## Ordering, and what durable means here
 *
 * Every write is its own `readwrite` transaction, created in the call that
 * issues it. Transactions over the same store run in creation order, so
 * appends land in the order they were made and a snapshot fold lands between
 * the appends before and after it. The fold is **one** transaction over all
 * three stores — the snapshot, the log's deletion and the meta commit together
 * or not at all, which OPFS's two files cannot promise.
 *
 * The append is *issued* before control returns and *lands* a few milliseconds
 * later; {@link CrdtDocStore.flush} resolves when everything issued has. A
 * crash inside that window can lose the newest blob. That is weaker than a sync
 * access handle and it is the most any `SharedWorker` host can offer — the same
 * window a tab's `postMessage` to that worker already has — and the network
 * catch-up is a version-vector diff, not this log.
 */

import { DelightError } from '@delightstack/utilities';
import {
	decodePendingLog,
	encodeAckRecord,
	encodeUpdateRecord,
	type CrdtDocStore,
	type CrdtStorage,
	type LoadedDoc,
	type PendingRecord,
	type StoredDocMeta,
} from './storage.js';

const SNAPSHOTS = 'snapshot';
const LOG = 'log';
const META = 'meta';
const VERSION = 1;

/** A request's result, as a promise. */
function done<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/** A transaction's commit, as a promise. */
function committed(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () =>
			reject(transaction.error ?? new Error('Transaction aborted'));
		transaction.onerror = () => reject(transaction.error);
	});
}

/** Every key of one document in the log, as a range. */
function logRange(node_id: string): IDBKeyRange {
	return IDBKeyRange.bound([node_id, 0], [node_id, Number.MAX_SAFE_INTEGER]);
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const chunk of chunks) total += chunk.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

/** The log store's rows. */
interface LogRow {
	node_id: string;
	n: number;
	bytes: Uint8Array;
}

/** The meta store's rows: the package's shape. */
type MetaRow = StoredDocMeta;

/** Persistence in IndexedDB. */
export class IdbCrdtStorage implements CrdtStorage {
	readonly available: boolean;
	/**
	 * True wherever IndexedDB is: an issued append survives a reload. It is
	 * *issued* synchronously and lands asynchronously — see the module comment
	 * for why that is the same promise a SharedWorker host can make at all.
	 */
	readonly durable: boolean;
	readonly #name: string;
	#db: Promise<IDBDatabase> | null = null;

	/** `name` is the database's: one per workspace, so namespace it the way the app does. */
	constructor(name = 'crdt') {
		this.#name = name;
		this.available = typeof indexedDB !== 'undefined';
		this.durable = this.available;
	}

	/** The open database, opened (and upgraded) once. */
	database(): Promise<IDBDatabase> {
		if (this.#db) return this.#db;
		if (!this.available) {
			return Promise.reject(
				new DelightError({
					message: 'This browser cannot store documents for offline use.',
					status: 501,
					code: 'idb_unavailable',
				}),
			);
		}
		const request = indexedDB.open(this.#name, VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS);
			if (!db.objectStoreNames.contains(LOG))
				db.createObjectStore(LOG, { keyPath: ['node_id', 'n'] });
			if (!db.objectStoreNames.contains(META))
				db.createObjectStore(META, { keyPath: 'node_id' });
		};
		this.#db = done(request).then((db) => {
			// Another context deleting the database (a sign-out sweep in another
			// tab's worker) must not be blocked by this connection.
			db.onversionchange = () => {
				db.close();
				this.#db = null;
			};
			return db;
		});
		this.#db.catch(() => {
			this.#db = null;
		});
		return this.#db;
	}

	async open(node_id: string): Promise<CrdtDocStore> {
		const db = await this.database();
		const store = new IdbDocStore(node_id, db);
		await store.init();
		return store;
	}

	async list(): Promise<StoredDocMeta[]> {
		const db = await this.database();
		const transaction = db.transaction(META, 'readonly');
		return (await done(transaction.objectStore(META).getAll())) as MetaRow[];
	}

	async remove(node_id: string): Promise<void> {
		const db = await this.database();
		const transaction = db.transaction([SNAPSHOTS, LOG, META], 'readwrite');
		transaction.objectStore(SNAPSHOTS).delete(node_id);
		transaction.objectStore(LOG).delete(logRange(node_id));
		transaction.objectStore(META).delete(node_id);
		await committed(transaction).catch(() => {});
	}

	async usage(): Promise<number> {
		let total = 0;
		for (const meta of await this.list()) total += meta.byte_size;
		return total;
	}

	/** Close the connection, so a sign-out can delete the database. */
	async close(): Promise<void> {
		const db = await this.#db?.catch(() => null);
		db?.close();
		this.#db = null;
	}
}

/** One document's half: snapshot, log and meta for a single `node_id`. */
class IdbDocStore implements CrdtDocStore {
	readonly node_id: string;
	readonly #db: IDBDatabase;
	/** The next log key. Rises for the store's life, so keys are never reused. */
	#next_n = 0;
	/** The package's update sequence, reset by a snapshot. */
	#next_seq = 0;
	#snapshot_size = 0;
	#log_size = 0;
	#has_unacked = false;
	/** The last write issued, so `flush()` can wait for it. */
	#last: Promise<void> = Promise.resolve();
	#write_error: DelightError | null = null;
	#error_handlers = new Set<(error: DelightError) => void>();

	constructor(node_id: string, db: IDBDatabase) {
		this.node_id = node_id;
		this.#db = db;
	}

	/** Pick up where the log left off, so a reopened store appends past it. */
	async init(): Promise<void> {
		const transaction = this.#db.transaction(LOG, 'readonly');
		const cursor = await done(
			transaction.objectStore(LOG).openKeyCursor(logRange(this.node_id), 'prev'),
		);
		const last = cursor?.primaryKey as [string, number] | undefined;
		this.#next_n = last ? last[1] + 1 : 0;
	}

	async load(): Promise<LoadedDoc> {
		const transaction = this.#db.transaction([SNAPSHOTS, LOG], 'readonly');
		const [snapshot, rows] = await Promise.all([
			done(transaction.objectStore(SNAPSHOTS).get(this.node_id)) as Promise<
				Uint8Array | undefined
			>,
			done(transaction.objectStore(LOG).getAll(logRange(this.node_id))) as Promise<
				LogRow[]
			>,
		]);
		const log = concat(rows.map((row) => row.bytes));
		const pending = decodePendingLog(log);
		this.#snapshot_size = snapshot?.length ?? 0;
		this.#log_size = log.length;
		this.#next_seq = pending.length;
		this.#has_unacked = pending.some((record) => record.local);
		this.#writeMeta();
		return { snapshot: snapshot ?? null, pending, next_seq: this.#next_seq };
	}

	appendUpdate(record: Omit<PendingRecord, 'seq'>): PendingRecord {
		this.#next_seq += 1;
		const first_unacked = record.local && !this.#has_unacked;
		if (record.local) this.#has_unacked = true;
		this.#append(encodeUpdateRecord(record), first_unacked);
		return { ...record, seq: this.#next_seq };
	}

	appendAck(op_id: string): void {
		this.#append(encodeAckRecord(op_id), false);
	}

	writeSnapshot(snapshot: Uint8Array): void {
		this.#snapshot_size = snapshot.length;
		this.#log_size = 0;
		this.#next_seq = 0;
		this.#has_unacked = false;
		const transaction = this.#db.transaction([SNAPSHOTS, LOG, META], 'readwrite');
		transaction.objectStore(SNAPSHOTS).put(snapshot, this.node_id);
		transaction.objectStore(LOG).delete(logRange(this.node_id));
		transaction.objectStore(META).put(this.#meta());
		this.#track(transaction);
	}

	flush(): Promise<void> {
		return this.#last;
	}

	byteSize(): number {
		return this.#snapshot_size + this.#log_size;
	}

	async close(): Promise<void> {
		await this.flush();
		this.#writeMeta();
		await this.flush();
	}

	get write_error(): DelightError | null {
		return this.#write_error;
	}

	onWriteError(handler: (error: DelightError) => void): () => void {
		this.#error_handlers.add(handler);
		return () => this.#error_handlers.delete(handler);
	}

	/**
	 * Issue one record's write now. The meta rides along when this append is the
	 * one that makes the document hold unacked work, so the sweeper — which
	 * never evicts unacked work — cannot see a stale `false` after a crash.
	 */
	#append(bytes: Uint8Array, with_meta: boolean): void {
		this.#log_size += bytes.length;
		const row: LogRow = { node_id: this.node_id, n: this.#next_n, bytes };
		this.#next_n += 1;
		const stores = with_meta ? [LOG, META] : [LOG];
		const transaction = this.#db.transaction(stores, 'readwrite');
		transaction.objectStore(LOG).put(row);
		if (with_meta) transaction.objectStore(META).put(this.#meta());
		this.#track(transaction);
	}

	#writeMeta(): void {
		const transaction = this.#db.transaction(META, 'readwrite');
		transaction.objectStore(META).put(this.#meta());
		this.#track(transaction);
	}

	#meta(): MetaRow {
		return {
			node_id: this.node_id,
			byte_size: this.byteSize(),
			last_access: Date.now(),
			has_unacked: this.#has_unacked,
		};
	}

	/** Chain a transaction onto `flush()`, and report it if it fails. */
	#track(transaction: IDBTransaction): void {
		const landed = committed(transaction).catch((cause: unknown) => this.#fail(cause));
		this.#last = this.#last.then(() => landed);
	}

	#fail(cause: unknown): void {
		const error = new DelightError({
			message: 'Local storage stopped saving this document.',
			status: 507,
			code: 'storage_write_failed',
			detail: `${this.node_id}: ${cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)}`,
			cause,
		});
		this.#write_error = error;
		for (const handler of this.#error_handlers) handler(error);
	}
}

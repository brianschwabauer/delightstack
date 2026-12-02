// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { idbBatch, idbDelete, idbPut, idbPutIfPresent } from './database.idb.js';
import { Outbox, OUTBOX_STORE, FAILED_STORE } from './database.outbox.js';

// A transaction can abort AFTER every one of its requests succeeded — quota,
// a constraint, a `versionchange` close. A helper that settles on request
// success then reports a write that never landed, and one that only listens
// for request errors never settles at all.

let counter = 0;

function openDatabase(): Promise<IDBDatabase> {
	const name = `idb-abort-${++counter}`;
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(name, 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore('entities');
			request.result.createObjectStore('sync_meta');
			request.result.createObjectStore(OUTBOX_STORE, {
				keyPath: 'seq',
				autoIncrement: true,
			});
			request.result.createObjectStore(FAILED_STORE, { keyPath: 'op_id' });
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/**
 * Make every readwrite transaction on `db` abort right after its first
 * request succeeds — the case that used to resolve (or hang).
 */
function abortAfterFirstSuccess(db: IDBDatabase): void {
	const transaction = db.transaction.bind(db);
	db.transaction = ((stores: string | string[], mode?: IDBTransactionMode) => {
		const tx = transaction(stores, mode);
		if (mode !== 'readwrite') return tx;
		const objectStore = tx.objectStore.bind(tx);
		let armed = true;
		tx.objectStore = (name: string) => {
			const store = objectStore(name);
			for (const method of ['put', 'add', 'delete'] as const) {
				const original = store[method].bind(store) as (...args: unknown[]) => IDBRequest;
				(store as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
					const request = original(...args);
					if (armed) {
						armed = false;
						request.addEventListener('success', () => tx.abort());
					}
					return request;
				};
			}
			return store;
		};
		return tx;
	}) as IDBDatabase['transaction'];
}

describe('IndexedDB helpers reject when the transaction aborts', () => {
	it('idbPut, idbDelete, idbPutIfPresent and idbBatch', async () => {
		const db = await openDatabase();
		await idbPut(db, 'entities', 'present', { v: 1 });
		abortAfterFirstSuccess(db);

		await expect(idbPut(db, 'entities', 'k', { v: 1 })).rejects.toBeDefined();
		await expect(idbDelete(db, 'entities', 'present')).rejects.toBeDefined();
		await expect(
			idbPutIfPresent(db, 'entities', 'present', { v: 2 }),
		).rejects.toBeDefined();
		await expect(
			idbBatch(db, [{ store: 'entities', type: 'put', key: 'b', value: 1 }]),
		).rejects.toBeDefined();
		db.close();
	});

	it('the outbox does not report an aborted enqueue as queued', async () => {
		const db = await openDatabase();
		const outbox = new Outbox({
			getDatabase: () => db,
			send: async () => ({ ok: true }),
			onChange: () => {},
		});
		abortAfterFirstSuccess(db);
		await expect(
			outbox.enqueue({
				op_id: 'op',
				entity_type: 'item',
				operation: 'create',
				id: 'x',
				created_at: 0,
				attempts: 0,
				next_attempt_at: 0,
			}),
		).rejects.toBeDefined();
		expect(outbox.snapshot().pending_count).toBe(0);
		db.close();
	});
});

describe('idbPutIfPresent', () => {
	it('writes only over an existing key', async () => {
		const db = await openDatabase();
		await idbPut(db, 'entities', 'present', { v: 1 });
		expect(await idbPutIfPresent(db, 'entities', 'present', { v: 2 })).toBe(true);
		expect(await idbPutIfPresent(db, 'entities', 'absent', { v: 2 })).toBe(false);
		const keys = await new Promise<IDBValidKey[]>((resolve) => {
			const request = db.transaction('entities').objectStore('entities').getAllKeys();
			request.onsuccess = () => resolve(request.result);
		});
		expect(keys).toEqual(['present']);
		db.close();
	});
});

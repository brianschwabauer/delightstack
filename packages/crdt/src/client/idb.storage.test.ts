import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IdbCrdtStorage } from './idb.storage.js';

let names = 0;
/** A fresh database per test: fake-indexeddb is one global factory. */
function storage(): IdbCrdtStorage {
	names += 1;
	return new IdbCrdtStorage(`crdt-test-${names}`);
}

const bytes = (...values: number[]) => new Uint8Array(values);

describe('IdbCrdtStorage', () => {
	it('is available and durable wherever IndexedDB is', () => {
		const store = storage();
		expect(store.available).toBe(true);
		expect(store.durable).toBe(true);
	});

	it('loads what it appended, in order, across a reopen', async () => {
		const backend = storage();
		const doc = await backend.open('n1');
		await doc.load();
		const first = doc.appendUpdate({
			op_id: 'a',
			actor: 'user:x',
			local: true,
			blob: bytes(1),
		});
		const second = doc.appendUpdate({
			op_id: null,
			actor: null,
			local: false,
			blob: bytes(2, 3),
		});
		expect([first.seq, second.seq]).toEqual([1, 2]);
		await doc.close();

		const again = await backend.open('n1');
		const loaded = await again.load();
		expect(loaded.snapshot).toBeNull();
		expect(loaded.next_seq).toBe(2);
		expect(
			loaded.pending.map((record) => [record.op_id, record.local, [...record.blob]]),
		).toEqual([
			['a', true, [1]],
			[null, false, [2, 3]],
		]);
		// Appends after a reopen land after the old ones, not over them.
		again.appendUpdate({ op_id: 'b', actor: null, local: true, blob: bytes(4) });
		await again.flush();
		const third = await (await backend.open('n1')).load();
		expect(third.pending.map((record) => record.op_id)).toEqual(['a', null, 'b']);
	});

	it('marks an acked blob as no longer local', async () => {
		const backend = storage();
		const doc = await backend.open('n1');
		await doc.load();
		doc.appendUpdate({ op_id: 'a', actor: null, local: true, blob: bytes(1) });
		doc.appendAck('a');
		await doc.flush();
		const loaded = await (await backend.open('n1')).load();
		expect(loaded.pending).toHaveLength(1);
		expect(loaded.pending[0].local).toBe(false);
	});

	it('folds the log into a snapshot in one step, and appends continue after it', async () => {
		const backend = storage();
		const doc = await backend.open('n1');
		await doc.load();
		doc.appendUpdate({ op_id: 'a', actor: null, local: true, blob: bytes(1) });
		doc.writeSnapshot(bytes(9, 9));
		doc.appendUpdate({ op_id: 'b', actor: null, local: true, blob: bytes(2) });
		await doc.flush();
		expect(doc.byteSize()).toBeGreaterThan(2);

		const loaded = await (await backend.open('n1')).load();
		expect([...(loaded.snapshot ?? [])]).toEqual([9, 9]);
		expect(loaded.pending.map((record) => record.op_id)).toEqual(['b']);
		expect(loaded.next_seq).toBe(1);
	});

	it('lists, measures and removes documents without opening them', async () => {
		const backend = storage();
		for (const node_id of ['n1', 'n2']) {
			const doc = await backend.open(node_id);
			await doc.load();
			doc.appendUpdate({
				op_id: `${node_id}-a`,
				actor: null,
				local: node_id === 'n1',
				blob: bytes(1, 2, 3),
			});
			await doc.close();
		}
		const listed = await backend.list();
		expect(listed.map((meta) => meta.node_id).sort()).toEqual(['n1', 'n2']);
		expect(listed.find((meta) => meta.node_id === 'n1')?.has_unacked).toBe(true);
		expect(listed.find((meta) => meta.node_id === 'n2')?.has_unacked).toBe(false);
		expect(await backend.usage()).toBeGreaterThan(0);

		await backend.remove('n1');
		expect((await backend.list()).map((meta) => meta.node_id)).toEqual(['n2']);
		const gone = await (await backend.open('n1')).load();
		expect(gone.snapshot).toBeNull();
		expect(gone.pending).toEqual([]);
	});

	it('keeps documents apart', async () => {
		const backend = storage();
		const one = await backend.open('n1');
		const two = await backend.open('n2');
		await Promise.all([one.load(), two.load()]);
		one.appendUpdate({ op_id: 'x', actor: null, local: true, blob: bytes(1) });
		two.writeSnapshot(bytes(7));
		await Promise.all([one.flush(), two.flush()]);
		expect((await (await backend.open('n1')).load()).pending).toHaveLength(1);
		expect((await (await backend.open('n2')).load()).pending).toHaveLength(0);
	});
});

// @vitest-environment node
/**
 * The client half, against the real document server.
 *
 * ## How OPFS is tested — and what that does not cover
 *
 * OPFS does not exist in Node, and neither `happy-dom` nor `jsdom` implements
 * `navigator.storage.getDirectory()`, let alone `createSyncAccessHandle()`. The
 * options were a hand-written fake filesystem or a fake *store*. A fake
 * filesystem would have been the more impressive-looking choice and would have
 * tested the fake: the OPFS calls this package makes are three
 * (`getDirectoryHandle`, `createWritable`, `createSyncAccessHandle`), and a
 * reimplementation of them proves nothing about how Chrome behaves.
 *
 * So the split is: `MemoryCrdtStorage` stands behind the same `CrdtStorage`
 * interface and stores **the same framed bytes** the OPFS backend writes, which
 * puts the parts that carry real risk — record framing, ack tombstones, log
 * replay across a simulated reload, snapshot folding with unacked blobs
 * re-appended, and the quota sweeper's refusal to drop unacked work — under
 * test for real. `decodePendingLog` is tested directly, including a truncated
 * tail.
 *
 * Not covered, and stated so nobody assumes otherwise:
 *
 * - that `createSyncAccessHandle().write()` really is synchronous in a browser;
 * - the main-thread `createWritable({ keepExistingData: true })` positional
 *   append path;
 * - the exclusive-handle contention between two workers on one origin;
 * - OPFS quota errors and eviction by the browser itself.
 *
 * Those need a browser, and per the project's testing rules that verification
 * is done by driving the real app, not by an e2e suite.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {
		readonly ctx: DurableObjectState;
		readonly env: unknown;
		constructor(ctx: DurableObjectState, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));

import { DelightError } from '@delightstack/utilities';
import { LoroDoc } from '../loro.server.js';
import {
	CrdtClient,
	MemoryCrdtStorage,
	decodePendingLog,
	encodeAckRecord,
	encodeUpdateRecord,
	type CrdtHandle,
	type CrdtStorage,
} from '../client/index.js';
import {
	LoopbackNetwork,
	tick,
	waitFor,
	type LoopbackTransport,
} from './client_harness.js';

const NODE_ID = 'node-1';

/** Read the document's text the same way both halves would. */
function textOf(doc: { getText(id: string): { toString(): string } }): string {
	return doc.getText('content').toString();
}

function write(handle: CrdtHandle, at: number, value: string): void {
	handle.transact((doc) => doc.getText('content').insert(at, value));
}

describe('pending log framing', () => {
	it('replays updates in order and applies ack tombstones', () => {
		const log = [
			encodeUpdateRecord({
				op_id: 'a',
				actor: 'user:x',
				local: true,
				blob: new Uint8Array([1]),
			}),
			encodeUpdateRecord({
				op_id: null,
				actor: null,
				local: false,
				blob: new Uint8Array([2, 3]),
			}),
			encodeUpdateRecord({
				op_id: 'b',
				actor: 'user:x',
				local: true,
				blob: new Uint8Array([4]),
			}),
			encodeAckRecord('a'),
		];
		const bytes = new Uint8Array(log.reduce((n, chunk) => n + chunk.length, 0));
		let offset = 0;
		for (const chunk of log) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}

		const records = decodePendingLog(bytes);
		expect(records.map((record) => record.op_id)).toEqual(['a', null, 'b']);
		expect(records.map((record) => record.local)).toEqual([false, false, true]);
		expect([...records[1].blob]).toEqual([2, 3]);
	});

	it('drops a truncated tail rather than failing to open', () => {
		const good = encodeUpdateRecord({
			op_id: 'a',
			actor: 'user:x',
			local: true,
			blob: new Uint8Array([1, 2, 3]),
		});
		const partial = encodeUpdateRecord({
			op_id: 'b',
			actor: 'user:x',
			local: true,
			blob: new Uint8Array([4, 5, 6]),
		}).subarray(0, 7);
		const bytes = new Uint8Array(good.length + partial.length);
		bytes.set(good, 0);
		bytes.set(partial, good.length);

		expect(decodePendingLog(bytes).map((record) => record.op_id)).toEqual(['a']);
	});
});

describe('offline durability', () => {
	let network: LoopbackNetwork;

	beforeEach(() => {
		network = new LoopbackNetwork();
		return () => network.close();
	});

	it('an edit made offline survives a reload', async () => {
		const storage = new MemoryCrdtStorage();
		const transport = network.transport('device-a');
		transport.connected = false;

		const first = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
		});
		const handle = await first.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'offline work');
		expect(first.pending_count).toBe(1);
		expect(first.sync_state).toBe('offline');
		await first.flush();

		// A hard reload: a brand-new client over the same bytes on disk, still
		// with no network, so nothing can be acked out from under the assertion.
		const reload_transport = network.transport('device-a');
		reload_transport.connected = false;
		const second = new CrdtClient({
			transport: reload_transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
		});
		const reopened = await second.open(NODE_ID);
		await reopened.ready();
		expect(textOf(reopened.doc)).toBe('offline work');
		// The op_id survived too, which is what makes the resend possible.
		expect(reopened.pending_count).toBe(1);
	});

	it('a folded snapshot keeps unacked blobs resendable', async () => {
		const storage = new MemoryCrdtStorage();
		const transport = network.transport('device-a');
		transport.connected = false;

		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			snapshot_every: 2,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'one ');
		write(handle, 4, 'two ');
		write(handle, 8, 'three');
		await client.flush();

		const reload_transport = network.transport('device-a');
		reload_transport.connected = false;
		const reloaded = new CrdtClient({
			transport: reload_transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
		});
		const reopened = await reloaded.open(NODE_ID);
		await reopened.ready();
		expect(textOf(reopened.doc)).toBe('one two three');
		expect(reopened.pending_count).toBe(3);
	});
});

describe('the bootstrap gate', () => {
	let network: LoopbackNetwork;

	beforeEach(() => {
		network = new LoopbackNetwork();
		return () => network.close();
	});

	/**
	 * The failure the gate exists to prevent, demonstrated against the real
	 * server. Read this one before changing anything in `open()`.
	 */
	it('a client that writes before its first sync can never be bootstrapped', async () => {
		const served = network.doc(NODE_ID);
		// Give the server a document with real history, then compact it, so its
		// retained history starts above zero — an ordinary long-lived document.
		const author = new LoroDoc();
		for (let index = 0; index < 40; index++) {
			author
				.getText('content')
				.insert(author.getText('content').length, `line ${index}\n`);
			author.commit();
			served.server.applyUpdate(
				`op-${index}`,
				'user:author',
				author.export({ mode: 'snapshot' }),
			);
		}
		served.server.checkpoint({ kind: 'manual', label: 'v1', actor: 'user:author' });
		await served.server.compact({ force: true });

		// The trap: an editor mounted before the first sync writes one operation
		// into an empty document.
		const dirty = new LoroDoc();
		dirty.getText('content').insert(0, '');
		dirty.getMap('meta').set('schema_version', 1);
		dirty.commit();

		const result = served.server.syncFor('naive-device', dirty.oplogVersion().encode());
		// The server can see what the client cannot: this peer is behind the
		// shallow start and nothing can merge in either direction.
		expect(result.kind).toBe('reset');

		// And if the client had imported it anyway, nothing would have thrown.
		dirty.import(result.payload);
		expect(textOf(dirty)).not.toContain('line 0');

		// A client that stayed empty is the always-works special case.
		const clean = new LoroDoc();
		clean.import(served.server.syncFor('clean-device', null).payload);
		expect(textOf(clean)).toContain('line 39');
	});

	it('refuses transact() until ready(), then opens with the server content', async () => {
		const served = network.doc(NODE_ID);
		const author = new LoroDoc();
		author.getText('content').insert(0, 'server text');
		author.commit();
		served.server.applyUpdate('op-1', 'user:author', author.export({ mode: 'snapshot' }));
		await served.server.compact({ force: true });

		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
		});
		const handle = await client.open(NODE_ID);

		// The gate has teeth. Documenting the ordering was not enough for the spike.
		expect(handle.loading).toBe(true);
		expect(() => write(handle, 0, 'x')).toThrowError(/still opening/);

		await handle.ready();
		expect(handle.loading).toBe(false);
		expect(textOf(handle.doc)).toBe('server text');

		// And now editing on top of a compacted server works.
		write(handle, textOf(handle.doc).length, ' + local');
		await waitFor(() => client.pending_count === 0, { label: 'the edit to be acked' });
	});

	it('opens offline after the bootstrap timeout, and stays writable', async () => {
		const transport = network.transport('device-a');
		transport.connected = false;
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 20,
		});
		const handle = await client.open(NODE_ID);
		expect(handle.loading).toBe(true);
		await handle.ready();
		expect(handle.loading).toBe(false);
		write(handle, 0, 'first run, no network');
		expect(textOf(handle.doc)).toBe('first run, no network');
	});

	it('local content clears the gate without waiting for the server', async () => {
		const storage = new MemoryCrdtStorage();
		const offline = network.transport('device-a');
		offline.connected = false;
		const first = new CrdtClient({
			transport: offline,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
		});
		const handle = await first.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'local');
		await first.flush();

		// A reload with a bootstrap timeout long enough to fail the test if the
		// gate waited for it.
		const second = new CrdtClient({
			transport: network.transport('device-a'),
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 60_000,
		});
		const reopened = await second.open(NODE_ID);
		expect(reopened.loading).toBe(false);
	});
});

describe('reconnect', () => {
	let network: LoopbackNetwork;

	beforeEach(() => {
		network = new LoopbackNetwork();
		return () => network.close();
	});

	it('resends unacked blobs in order, and duplicates are a no-op', async () => {
		const served = network.doc(NODE_ID);
		network.ack_enabled = false; // the ack never arrives, so nothing is dropped
		const transport = network.transport('device-a');
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 60_000, // ready() means the server answered
			send_debounce_ms: 0,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();

		// Each write waits for the one before it to reach the server, so the three
		// commits stay three separate blobs — this test is about resend order,
		// and the coalescing path has its own test below.
		write(handle, 0, 'a');
		await waitFor(() => served.received.length === 1, { label: 'a to be sent' });
		write(handle, 1, 'b');
		await waitFor(() => served.received.length === 2, { label: 'b to be sent' });
		write(handle, 2, 'c');
		await waitFor(() => served.received.length === 3, { label: 'c to be sent' });

		const first_pass = [...served.received];
		expect(first_pass).toHaveLength(3);
		expect(client.pending_count).toBe(3);
		const rows_before = served.server.listUpdates({}).length;

		transport.setConnected(false);
		expect(client.sync_state).toBe('offline');
		transport.setConnected(true);
		await waitFor(() => served.received.length >= 6, { label: 'the resend' });

		// Same op_ids, same order — the server's dedupe only works if the client
		// does not re-mint them on a resend.
		const resent = served.received.slice(first_pass.length);
		expect(resent).toEqual(first_pass);
		expect(served.server.listUpdates({}).length).toBe(rows_before);
		expect(textOf(served.server.document)).toBe('abc');
	});

	it('coalesces an offline burst into one update on reconnect', async () => {
		const served = network.doc(NODE_ID);
		const transport = network.transport('device-a');
		transport.connected = false;
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		for (const [index, letter] of [...'offline'].entries()) write(handle, index, letter);
		expect(client.pending_count).toBe(7);

		transport.setConnected(true);
		await waitFor(() => client.pending_count === 0, { label: 'the burst to be acked' });

		// One blob, not seven — the seven commits were re-exported from the version
		// vector the first one started at. It may be *delivered* twice (the
		// debounce timer and the post-handshake resend can race), but it carries
		// one `op_id`, so the server applies it once.
		expect(new Set(served.received).size).toBe(1);
		expect(served.server.listUpdates({})).toHaveLength(1);
		expect(textOf(served.server.document)).toBe('offline');
		expect(client.pending_count).toBe(0);
		expect(client.sync_state).toBe('synced');
	});

	it('merges two devices that both edited while partitioned', async () => {
		const served = network.doc(NODE_ID);
		const storage_a = new MemoryCrdtStorage();
		const storage_b = new MemoryCrdtStorage();
		const transport_a = network.transport('device-a');
		const transport_b = network.transport('device-b');
		const client_a = new CrdtClient({
			transport: transport_a,
			storage: storage_a,
			actor: 'user:a',
			bootstrap_timeout_ms: 60_000, // ready() means the server answered
			send_debounce_ms: 0,
		});
		const client_b = new CrdtClient({
			transport: transport_b,
			storage: storage_b,
			actor: 'user:b',
			bootstrap_timeout_ms: 60_000, // ready() means the server answered
			send_debounce_ms: 0,
		});
		const handle_a = await client_a.open(NODE_ID);
		const handle_b = await client_b.open(NODE_ID);
		await handle_a.ready();
		await handle_b.ready();

		transport_a.setConnected(false);
		transport_b.setConnected(false);
		write(handle_a, 0, 'AAA');
		write(handle_b, 0, 'BBB');
		expect(textOf(handle_a.doc)).not.toBe(textOf(handle_b.doc));

		transport_a.setConnected(true);
		await waitFor(() => textOf(served.server.document).includes('AAA'), {
			label: "A's edit to reach the server",
		});
		transport_b.setConnected(true);
		await waitFor(() => textOf(served.server.document).includes('BBB'), {
			label: "B's edit to reach the server",
		});
		// B's reconnect pushed its ops; A needs one more exchange to hear them.
		transport_a.setConnected(false);
		transport_a.setConnected(true);
		await waitFor(() => textOf(handle_a.doc).includes('BBB'), {
			label: "A to hear B's edit",
		});

		expect(textOf(handle_a.doc)).toBe(textOf(handle_b.doc));
		expect(textOf(handle_a.doc)).toContain('AAA');
		expect(textOf(handle_a.doc)).toContain('BBB');
	});
});

describe('eviction and quota', () => {
	let network: LoopbackNetwork;

	beforeEach(() => {
		network = new LoopbackNetwork();
		return () => network.close();
	});

	it('evict() writes a snapshot, drops the instance, and open() restores it', async () => {
		const storage = new MemoryCrdtStorage();
		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'evict me');
		await waitFor(() => client.pending_count === 0, { label: 'the edit to be acked' });

		client.close(NODE_ID);
		await client.evict(NODE_ID);
		expect(client.listOpen()).toEqual([]);
		expect(storage.docs.get(NODE_ID)?.snapshot).toBeTruthy();
		expect(storage.docs.get(NODE_ID)?.log).toHaveLength(0);

		const reopened = await client.open(NODE_ID);
		await reopened.ready();
		expect(textOf(reopened.doc)).toBe('evict me');
		expect(reopened).not.toBe(handle);
	});

	it('a document with unacked commits is not idle-evicted', async () => {
		network.ack_enabled = false;
		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			idle_evict_ms: 5,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'unacked');
		await tick(10);

		client.close(NODE_ID);
		await waitFor(() => client.listOpen().length === 1, {
			label: 'the idle sweep to settle',
		});
		expect(client.listOpen()).toEqual([NODE_ID]);
	});

	it('quota eviction drops LRU bodies but never unacked work', async () => {
		const storage = new MemoryCrdtStorage();
		const transport = network.transport('device-a');
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});

		// `cold` is acked and then evicted — an ordinary LRU candidate.
		const cold = await client.open('cold');
		await cold.ready();
		write(cold, 0, 'cold body');
		// Must be acked before eviction: the sweeper refuses to drop a document
		// holding unsynced work, so an un-acked `cold` would survive and the
		// assertion below would be measuring the wrong thing.
		await waitFor(() => client.pending_count === 0, {
			label: 'the cold body to be acked',
		});
		client.close('cold');
		await client.evict('cold');

		// `unacked` holds work the server has never seen.
		network.ack_enabled = false;
		const unacked = await client.open('unacked');
		await unacked.ready();
		write(unacked, 0, 'unacked body');
		// Acks are off, so wait for the body to reach storage instead.
		await waitFor(
			async () => (await storage.list()).some((meta) => meta.node_id === 'unacked'),
			{ label: 'the unacked body to be persisted' },
		);
		transport.setConnected(false);
		client.close('unacked');
		// Refused: unsent work stays resident. The sweep below runs in another
		// client, so this one's residency is not what protects it there.
		await client.evict('unacked');
		expect(client.listOpen()).toEqual(['unacked']);

		expect((await storage.list()).map((meta) => meta.node_id).sort()).toEqual([
			'cold',
			'unacked',
		]);
		expect(
			(await storage.list()).find((meta) => meta.node_id === 'unacked')?.has_unacked,
		).toBe(true);

		// A quota small enough that everything is over it. The sweeper still
		// refuses to touch the document holding unsynced work. The storage claims
		// to be unavailable so this client does not load `unacked` at startup:
		// residency would protect it too, and this is about `has_unacked`.
		const squeezed = new CrdtClient({
			transport: network.transport('device-b'),
			storage: {
				available: false,
				open: (node_id) => storage.open(node_id),
				list: () => storage.list(),
				remove: (node_id) => storage.remove(node_id),
				usage: () => storage.usage(),
			},
			actor: 'user:a',
			quota_bytes: 32,
		});
		await squeezed.enforceQuota();

		expect((await storage.list()).map((meta) => meta.node_id)).toEqual(['unacked']);
	});

	it('a resident document is never dropped for quota', async () => {
		const storage = new MemoryCrdtStorage();
		const transport = network.transport('device-a');
		transport.connected = false;
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			quota_bytes: 1,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'resident');
		await client.enforceQuota();
		expect(textOf(handle.doc)).toBe('resident');
		expect(client.listOpen()).toEqual([NODE_ID]);
	});
});

describe('sync state', () => {
	let network: LoopbackNetwork;

	beforeEach(() => {
		network = new LoopbackNetwork();
		return () => network.close();
	});

	it('reports offline, syncing and synced', async () => {
		network.ack_enabled = false;
		const transport = network.transport('device-a');
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		expect(client.sync_state).toBe('synced');

		write(handle, 0, 'x');
		expect(client.sync_state).toBe('syncing');

		transport.setConnected(false);
		expect(client.sync_state).toBe('offline');
	});

	it('a reset is surfaced, never applied silently', async () => {
		const served = network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		const transport = network.transport('device-a');
		transport.connected = false;

		// A device that did all its work offline, then the server compacted past it.
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			on_reset: (info) => resets.push(info),
		});
		const resets: { node_id: string; unacked_ops: number }[] = [];
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'work the server never saw');

		const author = new LoroDoc();
		for (let index = 0; index < 20; index++) {
			author.getText('content').insert(author.getText('content').length, `x${index}`);
			author.commit();
			served.server.applyUpdate(
				`op-${index}`,
				'user:author',
				author.export({ mode: 'snapshot' }),
			);
		}
		await served.server.compact({ force: true });

		transport.setConnected(true);
		await waitFor(() => resets.length > 0, { label: 'the reset verdict to be surfaced' });

		expect(resets).toEqual([{ node_id: NODE_ID, unacked_ops: 1, reason: 'behind' }]);
		expect(client.sync_state).toBe('error');
		// The local text is untouched: nothing was discarded on the user's behalf.
		expect(textOf(handle.doc)).toBe('work the server never saw');
		expect(() => write(handle, 0, 'more')).toThrowError(/too far behind/);

		// The documented recovery path.
		await client.purge(NODE_ID);
		const fresh = await client.open(NODE_ID);
		await fresh.ready();
		// `ready()` is not enough on its own here: the gate also clears on
		// `bootstrap_timeout_ms`, which this client sets to 5ms so the offline
		// first-run path stays exercised — and that timeout can beat the server's
		// bootstrap snapshot whenever the machine is busy. What recovery means is
		// that the content arrives, so wait for the content.
		await waitFor(() => textOf(fresh.doc).includes('x19'), {
			label: 'the reopened document to bootstrap from the server',
		});
		expect(textOf(fresh.doc)).toContain('x19');
		// Recovered, so the error is gone too.
		expect(client.last_error).toBeNull();
		expect(client.sync_state).toBe('synced');
	});

	it('surfaces a refused update as a reset, keeping it and every later edit as unsent work', async () => {
		const served = network.doc(NODE_ID);
		const transport = network.transport('device-a');
		const resets: { node_id: string; unacked_ops: number; reason: string }[] = [];
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			on_reset: (info) => resets.push(info),
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'hello ');
		await waitFor(() => client.sync_state === 'synced', { label: 'the first edit' });

		// Too large for one SQLite row: the server refuses it with a 413.
		let huge = '';
		for (let index = 0; index < 700_000; index++) {
			huge += String.fromCharCode(0x4e00 + ((index * 7919) % 20_000));
		}
		write(handle, 0, huge);
		// Made before the refusal comes back (here coalesced into the same send).
		// Loro makes every later commit depend on the refused one.
		write(handle, 0, 'X');
		await waitFor(() => resets.length > 0, { label: 'the refusal' });

		expect(resets).toEqual([{ node_id: NODE_ID, unacked_ops: 1, reason: 'refused' }]);
		expect(client.sync_state).toBe('error');
		expect(client.last_error).toMatchObject({
			code: 'update_too_large',
			node_id: NODE_ID,
		});
		// Nothing is discarded on the user's behalf, and nothing more is accepted.
		expect(handle.pending_count).toBe(1);
		expect(textOf(handle.doc).startsWith('X')).toBe(true);
		expect(() => write(handle, 0, 'more')).toThrowError(/refused a change/);

		// A reconnect sends nothing: the document waits to be purged.
		const sent_before = served.received.length;
		transport.setConnected(false);
		transport.setConnected(true);
		await tick(5);
		expect(served.received.length).toBe(sent_before);

		// The documented recovery path brings back what the server holds.
		await client.purge(NODE_ID);
		const fresh = await client.open(NODE_ID);
		await fresh.ready();
		await waitFor(() => textOf(fresh.doc) === 'hello ', {
			label: 'the reopened document to bootstrap from the server',
		});
		write(fresh, 0, 'Y');
		await waitFor(() => client.sync_state === 'synced', { label: 'a healthy sync' });
		expect(textOf(served.server.document)).toBe('Yhello ');
		expect(client.last_error).toBeNull();
	});

	it('keeps a commit sent after a refused one as unsent work, even though the server acks it', async () => {
		const served = network.doc(NODE_ID);
		const transport = network.transport('device-a');
		const resets: { unacked_ops: number }[] = [];
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 60_000, // ready() means the server answered
			send_debounce_ms: 0,
			on_reset: (info) => resets.push(info),
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		const flush = () => (handle as unknown as { flushSend(): void }).flushSend();

		let huge = '';
		for (let index = 0; index < 700_000; index++) {
			huge += String.fromCharCode(0x4e00 + ((index * 7919) % 20_000));
		}
		write(handle, 0, huge);
		flush();
		// On the wire before the refusal comes back. The server can't apply it (it
		// depends on the refused commit), logs it as pending and acks it.
		write(handle, 0, 'X');
		flush();
		await waitFor(() => resets.length > 0, { label: 'the refusal' });
		await waitFor(() => served.received.length === 2, { label: 'the second commit' });

		expect(resets).toEqual([expect.objectContaining({ unacked_ops: 2 })]);
		expect(handle.pending_count).toBe(2);
	});

	it('reports local storage that stopped saving until the document is reopened', async () => {
		network.doc(NODE_ID);
		const memory = new MemoryCrdtStorage();
		const hooks: { failWrite?: (error: DelightError) => void } = {};
		const storage: CrdtStorage = {
			available: true,
			list: () => memory.list(),
			remove: (node_id) => memory.remove(node_id),
			usage: () => memory.usage(),
			async open(node_id) {
				const store = await memory.open(node_id);
				return {
					node_id: store.node_id,
					load: () => store.load(),
					appendUpdate: (record) => store.appendUpdate(record),
					appendAck: (op_id) => store.appendAck(op_id),
					writeSnapshot: (snapshot) => store.writeSnapshot(snapshot),
					flush: () => store.flush(),
					byteSize: () => store.byteSize(),
					close: () => store.close(),
					onWriteError(handler) {
						hooks.failWrite = handler;
						return () => {
							hooks.failWrite = undefined;
						};
					},
				};
			},
		};
		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();

		hooks.failWrite?.(
			new DelightError({
				message: 'Local storage stopped saving this document.',
				status: 507,
				code: 'storage_write_failed',
			}),
		);
		expect(client.sync_state).toBe('error');
		expect(client.last_error).toMatchObject({
			code: 'storage_write_failed',
			node_id: NODE_ID,
		});

		// A healthy round trip does not hide it: the edit reached the server,
		// but nothing says it would survive a reload here.
		write(handle, 0, 'x');
		await waitFor(() => handle.pending_count === 0, { label: 'the ack' });
		expect(client.sync_state).toBe('error');

		// Reopening gets a fresh store.
		await client.evict(NODE_ID);
		await client.open(NODE_ID);
		expect(client.last_error).toBeNull();
	});

	it('an error without an op_id keeps the update queued, and still clears', async () => {
		network.ack_enabled = false;
		const transport = network.transport('device-a');
		const client = new CrdtClient({
			transport,
			storage: new MemoryCrdtStorage(),
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'kept');
		await waitFor(() => network.doc(NODE_ID).received.length === 1, {
			label: 'the send',
		});

		transport.deliver({ type: 'error', code: 'server_busy', message: 'try later' });
		expect(client.sync_state).toBe('error');
		expect(handle.pending_count).toBe(1);

		network.ack_enabled = true;
		transport.setConnected(false);
		transport.setConnected(true);
		await waitFor(() => client.sync_state === 'synced', {
			label: 'the resend to be acked',
		});
		expect(handle.pending_count).toBe(0);
		expect(client.last_error).toBeNull();
	});
});

describe('unsent work stays resident', () => {
	let network: LoopbackNetwork;

	beforeEach(() => {
		network = new LoopbackNetwork();
		return () => network.close();
	});

	/**
	 * Leave `text` on disk as one unacked commit, the way a tab that wrote
	 * offline and then closed leaves it.
	 */
	async function storeUnsent(storage: MemoryCrdtStorage, text: string): Promise<void> {
		const transport = network.transport('device-a');
		transport.connected = false;
		const writer = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
		});
		const handle = await writer.open(NODE_ID);
		await handle.ready();
		write(handle, 0, text);
		await writer.destroy();
		network.transports.delete(transport);
		expect(
			(await storage.list()).find((meta) => meta.node_id === NODE_ID)?.has_unacked,
		).toBe(true);
	}

	function updatesFor(transport: LoopbackTransport): number {
		return transport.sent.filter(
			(message) => message.type === 'update' && message.node_id === NODE_ID,
		).length;
	}

	function subscribesFor(transport: LoopbackTransport): number {
		return transport.sent.filter(
			(message) => message.type === 'subscribe' && message.node_id === NODE_ID,
		).length;
	}

	it('is not evicted offline, is sent and acked on reconnect, and is evicted after', async () => {
		const served = network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		const transport = network.transport('device-a');
		transport.connected = false;
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			idle_evict_ms: 5,
		});
		const handle = await client.open(NODE_ID);
		await handle.ready();
		write(handle, 0, 'written offline');
		client.close(NODE_ID);

		// Several idle windows pass with the connection down.
		await tick(40);
		expect(client.listOpen()).toEqual([NODE_ID]);
		expect(client.pending_count).toBe(1);

		transport.setConnected(true);
		await waitFor(() => client.pending_count === 0, { label: 'the commit to be acked' });
		expect(textOf(served.server.document)).toBe('written offline');

		await waitFor(() => client.listOpen().length === 0, {
			label: 'the eviction after the ack',
		});
		expect(storage.docs.get(NODE_ID)?.snapshot).toBeTruthy();
		expect((await storage.list())[0]?.has_unacked).toBe(false);
	});

	it('a fresh client sends stored unsent commits once connected, without an open()', async () => {
		const served = network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		await storeUnsent(storage, 'left on disk');

		network.ack_enabled = false;
		const transport = network.transport('device-a');
		transport.connected = false;
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			idle_evict_ms: 5,
		});

		await waitFor(() => client.pending_count === 1, {
			label: 'startup to load the stored document',
		});
		expect(client.listOpen()).toEqual([NODE_ID]);
		expect(client.sync_state).toBe('offline');
		// Offline, and past several idle windows: still resident.
		await tick(20);
		expect(client.listOpen()).toEqual([NODE_ID]);
		expect(served.received).toHaveLength(0);

		// Connected, but the server is not acking yet: sent, still pending.
		transport.setConnected(true);
		await waitFor(() => served.received.length >= 1, {
			label: 'the stored commit to be sent',
		});
		expect(client.pending_count).toBe(1);
		expect(client.sync_state).toBe('syncing');
		expect(textOf(served.server.document)).toBe('left on disk');

		network.ack_enabled = true;
		transport.setConnected(false);
		transport.setConnected(true);
		await waitFor(() => client.pending_count === 0, { label: 'the ack' });
		expect(client.sync_state).toBe('synced');
		// One op_id however many times it went out, so the server holds it once.
		expect(new Set(served.received).size).toBe(1);
		expect(served.server.listUpdates({})).toHaveLength(1);

		await waitFor(() => client.listOpen().length === 0, {
			label: 'the eviction after the ack',
		});
		expect((await storage.list())[0]?.has_unacked).toBe(false);
	});

	it('syncs stored unsent commits over a transport that is connected from the start', async () => {
		const served = network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		await storeUnsent(storage, 'no connection event');

		// Connected at construction and never toggled, like a transport that
		// starts optimistic: no `onConnectionChange` ever fires.
		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		await waitFor(() => textOf(served.server.document) === 'no connection event', {
			label: 'the stored commit to reach the server',
		});
		await waitFor(() => client.pending_count === 0, { label: 'the ack' });
		expect(client.sync_state).toBe('synced');
	});

	it('an open() while startup is loading the document gets the same handle and a reference', async () => {
		network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		await storeUnsent(storage, 'joined');

		// Hold startup's load of the store until the caller's open() is waiting.
		let release_open!: () => void;
		const open_gate = new Promise<void>((resolve) => {
			release_open = resolve;
		});
		let store_opens = 0;
		const gated: CrdtStorage = {
			available: true,
			list: () => storage.list(),
			remove: (node_id) => storage.remove(node_id),
			usage: () => storage.usage(),
			async open(node_id) {
				store_opens += 1;
				await open_gate;
				return storage.open(node_id);
			},
		};
		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage: gated,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			idle_evict_ms: 5,
		});
		await waitFor(() => store_opens === 1, { label: 'startup to open the store' });
		const opening = client.open(NODE_ID);
		release_open();
		const handle = await opening;
		expect(store_opens).toBe(1);
		expect(textOf(handle.doc)).toBe('joined');

		await waitFor(() => client.pending_count === 0, { label: 'the ack' });
		// Acked, and well past the idle window, but the caller still holds it.
		await tick(20);
		expect(client.listOpen()).toEqual([NODE_ID]);

		client.close(NODE_ID);
		await waitFor(() => client.listOpen().length === 0, {
			label: 'the eviction after the last reader',
		});
	});

	it('a stored document whose commit is refused reports it once and sends nothing more', async () => {
		network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		await storeUnsent(storage, 'not yours');

		// The server refuses this document's updates for good, as a 403 would.
		const route = network.handle.bind(network);
		network.handle = (from, message) => {
			if (message.type === 'update' && message.node_id === NODE_ID) {
				throw new DelightError({ status: 403, code: 'forbidden', message: 'Not yours.' });
			}
			route(from, message);
		};

		const resets: { node_id: string; unacked_ops: number; reason: string }[] = [];
		const transport = network.transport('device-a');
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			idle_evict_ms: 5,
			on_reset: (info) => resets.push(info),
		});
		await waitFor(() => resets.length > 0, { label: 'the refusal' });
		expect(resets).toEqual([{ node_id: NODE_ID, unacked_ops: 1, reason: 'refused' }]);
		expect(client.sync_state).toBe('error');
		expect(client.last_error).toMatchObject({ code: 'forbidden', node_id: NODE_ID });
		const updates = updatesFor(transport);
		const subscribes = subscribesFor(transport);
		expect(updates).toBe(1);

		// Idle windows and a reconnect: no resend, no second report.
		await tick(30);
		transport.setConnected(false);
		transport.setConnected(true);
		await tick(30);
		expect(updatesFor(transport)).toBe(updates);
		expect(subscribesFor(transport)).toBe(subscribes);
		expect(resets).toHaveLength(1);
		// Kept for the app's recovery: the unsent work is still readable.
		expect(client.listOpen()).toEqual([NODE_ID]);
		expect(client.pending_count).toBe(1);
	});

	it('a stored document whose subscribe is refused reports it with its node_id and does not retry on its own', async () => {
		network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		await storeUnsent(storage, 'gone elsewhere');

		// A transport that answers a refused HTTP sync the way DelightWrite's
		// does: an error naming the node, and no `op_id`.
		let refusals = 0;
		const route = network.handle.bind(network);
		network.handle = (from, message) => {
			if (message.type === 'subscribe' && message.node_id === NODE_ID) {
				refusals += 1;
				from.deliver({
					type: 'error',
					node_id: NODE_ID,
					code: 'http_404',
					message: 'The server refused this document (404).',
				});
				return;
			}
			route(from, message);
		};

		const transport = network.transport('device-a');
		const client = new CrdtClient({
			transport,
			storage,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
			idle_evict_ms: 5,
		});
		await waitFor(() => refusals === 1, { label: 'the refusal' });
		expect(client.sync_state).toBe('error');
		expect(client.last_error).toMatchObject({ code: 'http_404', node_id: NODE_ID });

		// Several idle windows: nothing asks again, and nothing is sent.
		await tick(40);
		expect(refusals).toBe(1);
		expect(subscribesFor(transport)).toBe(1);
		expect(updatesFor(transport)).toBe(0);
		expect(client.listOpen()).toEqual([NODE_ID]);
		expect(client.pending_count).toBe(1);
	});

	it('open() after destroy() rejects, including for a caller waiting on startup', async () => {
		network.doc(NODE_ID);
		const storage = new MemoryCrdtStorage();
		await storeUnsent(storage, 'never loaded');

		// Startup's load of the stored document is held at the store open.
		let release_open: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release_open = resolve));
		let store_opens = 0;
		const gated: CrdtStorage = {
			available: true,
			list: () => storage.list(),
			remove: (node_id) => storage.remove(node_id),
			usage: () => storage.usage(),
			async open(node_id) {
				store_opens += 1;
				await gate;
				return storage.open(node_id);
			},
		};
		const client = new CrdtClient({
			transport: network.transport('device-a'),
			storage: gated,
			actor: 'user:a',
			bootstrap_timeout_ms: 5,
			send_debounce_ms: 0,
		});
		await waitFor(() => store_opens === 1, { label: 'startup to open the store' });
		const waiting = client.open(NODE_ID);
		const destroyed = client.destroy();
		release_open();
		await destroyed;

		await expect(waiting).rejects.toMatchObject({ code: 'client_destroyed' });
		await expect(client.open('another')).rejects.toMatchObject({
			code: 'client_destroyed',
		});
		// Nothing was loaded into the dead client: one store open, startup's own.
		expect(store_opens).toBe(1);
		expect(client.listOpen()).toEqual([]);
	});

	it('a client with nothing stored, or memory only, starts as before', async () => {
		// No storage given, and Node has no OPFS: the memory fallback.
		const transport = network.transport('device-a');
		const memory_only = new CrdtClient({ transport, actor: 'user:a' });
		await tick(5);
		expect(memory_only.listOpen()).toEqual([]);
		expect(memory_only.pending_count).toBe(0);
		expect(memory_only.sync_state).toBe('synced');
		expect(memory_only.last_error).toBeNull();
		expect(transport.sent).toHaveLength(0);

		// A backend that is not available here is never listed.
		let lists = 0;
		const unavailable: CrdtStorage = {
			available: false,
			async list() {
				lists += 1;
				throw new DelightError({ status: 500, code: 'no_storage', message: 'none' });
			},
			open: (node_id) => new MemoryCrdtStorage().open(node_id),
			remove: async () => {},
			usage: async () => 0,
		};
		const without = new CrdtClient({
			transport: network.transport('device-b'),
			storage: unavailable,
			actor: 'user:a',
		});
		await tick(5);
		expect(lists).toBe(0);
		expect(without.last_error).toBeNull();
		expect(without.listOpen()).toEqual([]);
	});
});

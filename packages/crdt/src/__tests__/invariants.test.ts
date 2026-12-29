// @vitest-environment node
/**
 * One test per invariant in `04-crdt-and-history.md`.
 *
 * These are the properties the rest of the system is allowed to assume. Each is
 * a thing that, when it breaks, breaks silently and loses somebody's writing —
 * which is exactly why they are stated as invariants rather than left implicit
 * in the implementation.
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

import { LoroDoc } from '../loro.server.js';
import { CrdtDocumentServer, MAX_INLINE_BLOB_BYTES } from '../server/document.server.js';
import { encodeFrontier } from '../server/frontier.js';
import { applyRandomEdit, makeRandom, projectMarkdown } from './peer.js';
import { createDurableObjectState } from './do_harness.js';
import { Client, createServer, MemoryBucket, type Fixture } from './server_fixture.js';

/** A Loro document's frontier, encoded the way the server reports it. */
function encodeFrontierOf(doc: LoroDoc): string {
	return encodeFrontier(doc.frontiers());
}

/** Project a version blob the way a consumer would: import it, then serialize. */
function markdownOf(blob: Uint8Array): string {
	const doc = new LoroDoc();
	doc.import(blob);
	return projectMarkdown(doc);
}

describe('invariant 1 — updates converge whatever order they arrive in', () => {
	it('two clients through one server end up identical to it', () => {
		const { server, close } = createServer();
		const a = new Client('a', '101');
		const b = new Client('b', '102');
		a.peer.appendBlock('the lamp was out');
		a.push(server);

		// b bootstraps from the server, then both edit concurrently.
		b.doc.import(server.syncFor('b', null).payload);
		b.peer.capture();
		a.peer.textAt(0)?.insert(0, 'A');
		b.peer.textAt(0)?.insert(0, 'B');
		a.push(server);
		b.push(server);

		// Each pulls what it is missing, in the opposite order.
		a.doc.import(server.syncFor('a', a.doc.oplogVersion().encode()).payload);
		b.doc.import(server.syncFor('b', b.doc.oplogVersion().encode()).payload);

		expect(projectMarkdown(a.doc)).toBe(projectMarkdown(b.doc));
		// …and the server agrees with both of them.
		expect(markdownOf(server.syncFor('c', null).payload)).toBe(projectMarkdown(a.doc));
		close();
	});
});

describe('invariant 2 — projection is deterministic and idempotent', () => {
	it('runs once per frontier and produces byte-identical output', async () => {
		const seen: { frontier: string; markdown: string }[] = [];
		const { server, close } = createServer({
			project: (doc, frontier) => {
				seen.push({ frontier, markdown: projectMarkdown(doc) });
			},
		});
		const a = new Client('a', '101');
		a.peer.appendBlock('the lamp was out');
		a.push(server);

		expect(await server.runProjection()).toBe(true);
		// Same frontier — nothing to do, and nothing downstream is touched.
		expect(await server.runProjection()).toBe(false);
		expect(seen).toHaveLength(1);

		// Forcing a re-run at the same frontier must produce the same bytes.
		expect(await server.runProjection({ force: true })).toBe(true);
		expect(seen[1].markdown).toBe(seen[0].markdown);
		expect(seen[1].frontier).toBe(seen[0].frontier);

		a.peer.textAt(0)?.insert(0, 'more ');
		a.push(server);
		expect(await server.runProjection()).toBe(true);
		expect(seen).toHaveLength(3);
		close();
	});
});

describe('invariant 3 — every checkpoint stays checkoutable forever', () => {
	/**
	 * The real thing, not a gesture: ~10,000 edits with 50 checkpoints scattered
	 * through them, compaction run to completion, then all 50 checked out and
	 * compared against what the document actually said at the time.
	 *
	 * This is the invariant that makes "restore any checkpoint" a promise rather
	 * than a hope, and it is the one that compaction is most able to break —
	 * which is why compaction materialises each checkpoint's snapshot *before*
	 * it deletes a single blob.
	 */
	it('10k edits, 50 checkpoints, compacted, all still readable', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 100_000 });
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out when she arrived');
		client.push(server);

		const random = makeRandom(20260818);
		const expected: { frontier: string; markdown: string }[] = [];
		const EDITS = 10_000;
		const CHECKPOINT_EVERY = EDITS / 50;

		for (let index = 1; index <= EDITS; index++) {
			applyRandomEdit(client.peer, random);
			client.push(server);
			if (index % CHECKPOINT_EVERY === 0) {
				const checkpoint = server.checkpoint({
					kind: 'auto_daily',
					label: `checkpoint ${expected.length + 1}`,
					actor: 'user:a',
				});
				expected.push({
					frontier: checkpoint.frontier,
					markdown: projectMarkdown(client.doc),
				});
			}
		}
		expect(expected).toHaveLength(50);

		const before = server.storageStats();
		// Not every random edit is a real change (joining the last block, moving
		// a lone block), so the log is shorter than the script.
		const logged = server.listUpdates().length;
		expect(logged).toBeGreaterThan(2000);
		// `force`, because at this shape compaction genuinely does not shrink:
		// 50 snapshots of a large document cost more than the 10,000 small op
		// blobs they replace. That is invariant 7 doing its job (the unforced
		// run below declines), and it is a real fact about checkpoint density
		// rather than a bug — see the README's retention section.
		expect((await server.compact()).skipped_reason).toBe('would_not_shrink');
		const result = await server.compact({ force: true });
		expect(result.skipped, result.skipped_reason).toBe(false);
		expect(result.updates_discarded).toBe(logged);
		expect(server.listUpdates()).toHaveLength(0);
		expect(server.storageStats().update_bytes).toBe(0);
		expect(before.update_bytes).toBeGreaterThan(0);

		// The whole point: all fifty are still exactly what they were.
		for (const point of expected) {
			expect(markdownOf(await server.getVersion(point.frontier))).toBe(point.markdown);
		}
		close();
	});

	it('a non-checkpoint version whose blobs were discarded is reported, not approximated', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 1 });
		const client = new Client('a', '101');
		client.peer.appendBlock('one');
		client.push(server);
		const mid = server.frontier;
		client.peer.textAt(0)?.insert(0, 'two ');
		client.push(server);
		server.checkpoint({ kind: 'manual', label: 'keep me', actor: 'user:a' });

		await server.compact({ force: true });
		await expect(server.getVersion(mid)).rejects.toMatchObject({
			code: 'frontier_unreachable',
			status: 410,
		});
		close();
	});

	it('keeps a checkpoint taken where a snapshot already stood', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		await server.snapshot('full');
		const checkpoint = server.checkpoint({
			kind: 'manual',
			label: 'kept',
			actor: 'user:a',
		});
		// Pinned by the checkpoint itself, not only by a later compaction.
		const stored = state.db
			.prepare('SELECT pinned FROM crdt_snapshot WHERE frontier = ?')
			.get(checkpoint.frontier) as { pinned: number };
		expect(stored.pinned).toBe(1);
		const expected = projectMarkdown(client.doc);
		for (let index = 0; index < 20; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
		}

		const result = await server.compact({ force: true });
		expect(result.skipped, result.skipped_reason).toBe(false);
		expect(markdownOf(await server.getVersion(checkpoint.frontier))).toBe(expected);
		close();
	});

	it('keeps a checkpoint taken on the boundary of a compaction that trimmed the whole log', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		for (let index = 0; index < 20; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
		}
		expect((await server.compact({ force: true })).skipped).toBe(false);
		expect(server.listUpdates({ from: 0 })).toHaveLength(0);
		// Lands on the boundary snapshot's frontier, which compaction wrote unpinned.
		const checkpoint = server.checkpoint({
			kind: 'manual',
			label: 'kept',
			actor: 'user:a',
		});
		const expected = projectMarkdown(client.doc);
		for (let index = 0; index < 20; index++) {
			client.peer.textAt(0)?.insert(0, 'y');
			client.push(server);
		}

		const result = await server.compact({ force: true });
		expect(result.skipped, result.skipped_reason).toBe(false);
		expect(markdownOf(await server.getVersion(checkpoint.frontier))).toBe(expected);
		close();
	});

	it('repairs an unpinned snapshot at a checkpoint on the next compaction', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		await server.snapshot('full');
		// The rows `checkpoint()` used to leave: the checkpoint, and the snapshot
		// at its frontier still unpinned.
		const frontier = server.frontier;
		state.db
			.prepare(
				`INSERT INTO crdt_checkpoint (id, kind, label, actor, frontier, covers_seq, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				'old-checkpoint',
				'manual',
				'kept',
				'user:a',
				frontier,
				server.head_seq,
				Date.now(),
			);
		const pinnedAt = () =>
			(
				state.db
					.prepare('SELECT pinned FROM crdt_snapshot WHERE frontier = ?')
					.get(frontier) as { pinned: number } | undefined
			)?.pinned;
		expect(pinnedAt()).toBe(0);
		const expected = projectMarkdown(client.doc);
		for (let index = 0; index < 20; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
		}

		const result = await server.compact({ force: true });
		expect(result.skipped, result.skipped_reason).toBe(false);
		expect(pinnedAt()).toBe(1);
		expect(markdownOf(await server.getVersion(frontier))).toBe(expected);
		close();
	});

	it('still deletes a snapshot no checkpoint stands on', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		const incidental = await server.snapshot('full');
		for (let index = 0; index < 20; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
		}

		const result = await server.compact({ force: true });
		expect(result.skipped, result.skipped_reason).toBe(false);
		expect(server.listSnapshots().map((snapshot) => snapshot.frontier)).not.toContain(
			incidental.frontier,
		);
		await expect(server.getVersion(incidental.frontier)).rejects.toMatchObject({
			code: 'frontier_unreachable',
			status: 410,
		});
		close();
	});
});

describe('invariant 4 — restore never removes history', () => {
	it('writes forward and leaves every earlier op in place', async () => {
		const { server, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('first line');
		client.push(server);
		const checkpoint = server.checkpoint({
			kind: 'manual',
			label: 'before',
			actor: 'user:a',
		});
		const before_markdown = projectMarkdown(client.doc);

		client.peer.textAt(0)?.insert(10, ' and a second clause');
		client.push(server);
		const ops_before_restore = server.listUpdates().length;
		expect(markdownOf(await server.getVersion(server.frontier))).not.toBe(
			before_markdown,
		);

		const restore_checkpoint = server.restore(checkpoint.frontier, 'user:a');

		expect(server.listUpdates().length).toBeGreaterThan(ops_before_restore);
		// Every op that existed still exists — history only grew.
		expect(server.listUpdates({ to: ops_before_restore })).toHaveLength(
			ops_before_restore,
		);
		expect(restore_checkpoint.kind).toBe('restore');
		// The document now says what it said at the checkpoint…
		expect(markdownOf(await server.getVersion(server.frontier))).toBe(before_markdown);
		// …and the earlier checkpoint is still there.
		expect(server.listCheckpoints().map((point) => point.id)).toContain(checkpoint.id);
		close();
	});

	it('restoring a restore is just another restore', async () => {
		const { server, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('alpha');
		client.push(server);
		const original = server.frontier;
		const original_markdown = markdownOf(await server.getVersion(original));

		client.peer.textAt(0)?.insert(5, ' beta');
		client.push(server);
		const with_beta = server.frontier;

		server.restore(original, 'user:a');
		expect(markdownOf(await server.getVersion(server.frontier))).toBe(original_markdown);

		server.restore(with_beta, 'user:a');
		expect(markdownOf(await server.getVersion(server.frontier))).toContain('beta');
		close();
	});
});

describe('invariant 5 — a duplicate op_id is a no-op', () => {
	it('does not apply twice and does not append a second row', () => {
		const { server, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('once');
		const blob = client.peer.capture() as Uint8Array;

		const first = server.applyUpdate('op-1', 'user:a', blob);
		const second = server.applyUpdate('op-1', 'user:a', blob);
		const third = server.applyUpdate('op-1', 'user:a', blob);

		expect(first.applied).toBe(true);
		expect(second.applied).toBe(false);
		expect(third.applied).toBe(false);
		expect(second.seq).toBe(first.seq);
		expect(second.frontier).toBe(first.frontier);
		expect(server.listUpdates()).toHaveLength(1);
		// The row carries the Loro peer that produced it, read from the blob's
		// own header — an out-of-order update never moves the frontier, so the
		// frontier cannot be used to identify its author.
		expect(server.listUpdates()[0].peer_id).toBe(client.doc.peerIdStr);
		close();
	});

	it('rejects an update with no op_id rather than logging an undedupable row', () => {
		const { server, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('once');
		const blob = client.peer.capture() as Uint8Array;
		expect(() => server.applyUpdate('', 'user:a', blob)).toThrowError(/op_id/);
		close();
	});
});

describe('the live document never holds an op the log does not', () => {
	/** Text that does not compress, so the blob is as large as the string. */
	function noise(length: number, seed = 7): string {
		const random = makeRandom(seed);
		let out = '';
		for (let index = 0; index < length; index++) {
			out += String.fromCharCode(0x4e00 + random.int(20_000));
		}
		return out;
	}

	it('refuses an update too large for a row before importing it', () => {
		const { server, close } = createServer();
		const author = new LoroDoc();
		author.getText('content').insert(0, noise(700_000));
		author.commit();
		const blob = author.export({ mode: 'update' });
		expect(blob.byteLength).toBeGreaterThan(MAX_INLINE_BLOB_BYTES);
		const before = server.frontier;

		let caught: unknown;
		try {
			server.applyUpdate('op-big', 'user:a', blob);
		} catch (error) {
			caught = error;
		}
		expect(caught).toMatchObject({ status: 413, code: 'update_too_large' });
		expect(String((caught as { detail?: string }).detail)).toContain('op-big');
		expect(server.frontier).toBe(before);
		expect(server.listUpdates()).toHaveLength(0);
		close();
	});

	it('rebuilds the document from storage when the log write fails', () => {
		const { server, state, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('kept');
		client.push(server);
		const stored_frontier = server.frontier;

		client.peer.appendBlock('lost');
		const blob = client.peer.capture() as Uint8Array;
		const storage = state.ctx.storage as unknown as {
			sql: { exec: (query: string, ...bindings: unknown[]) => unknown };
		};
		const exec = storage.sql.exec;
		storage.sql.exec = (query, ...bindings) => {
			if (query.includes('INSERT INTO crdt_update')) throw new Error('SQLITE_TOOBIG');
			return exec(query, ...bindings);
		};
		expect(() => server.applyUpdate('op-lost', 'user:a', blob)).toThrowError(
			expect.objectContaining({ code: 'update_not_persisted' }),
		);
		storage.sql.exec = exec;

		// Memory went back to what the log holds, which is what a restart sees.
		expect(server.frontier).toBe(stored_frontier);
		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(restarted.frontier).toBe(stored_frontier);

		// And the same update is accepted once storage works again.
		expect(server.applyUpdate('op-lost', 'user:a', blob).applied).toBe(true);
		expect(server.frontier).not.toBe(stored_frontier);
		close();
	});

	it('skips compaction when the boundary snapshot is too large for a row', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const author = new LoroDoc();
		for (let index = 0; index < 4; index++) {
			const from = author.oplogVersion();
			author.getText('content').insert(0, noise(180_000, index));
			author.commit();
			server.applyUpdate(
				`op-${index}`,
				'user:a',
				author.export({ mode: 'update', from }),
			);
		}
		const updates_before = server.listUpdates().length;
		const stats_before = server.storageStats();

		const result = await server.compact({ force: true });

		expect(result).toMatchObject({ skipped: true, skipped_reason: 'snapshot_too_large' });
		expect(server.listUpdates()).toHaveLength(updates_before);
		expect(server.listSnapshots()).toHaveLength(0);
		expect(server.storageStats()).toEqual(stats_before);
		close();
	});
});

describe('invariant 6 — history is unaffected by renames, moves and retagging', () => {
	it('metadata writes touch neither the op log nor the frontier', () => {
		const { server, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		const frontier = server.frontier;
		const updates = server.listUpdates();

		// A rename, a move and a retag, as this layer sees them: metadata only.
		server.setMeta('title', 'Chapter One');
		server.setMeta('parent_id', 'folder-2');
		server.setMeta('tags', JSON.stringify(['draft', 'chapter']));
		server.setMeta('title', 'Chapter One (revised)');

		expect(server.frontier).toBe(frontier);
		expect(server.listUpdates()).toEqual(updates);
		expect(server.listSessions()).toHaveLength(1);
		expect(server.meta('title')).toBe('Chapter One (revised)');
		close();
	});
});

describe('invariant 7 — compaction never increases stored bytes above the threshold', () => {
	it('rolls back a compaction that would grow a small document', async () => {
		// A handful of tiny ops, each with a checkpoint on it. Every checkpoint
		// is a mandatory snapshot, and a snapshot of even a trivial document
		// costs more than the few op blobs it stands in for — the spike measured
		// a 9-op document growing 871B → 1188B this way. Invariant 7 is only
		// true above the threshold; below it, compaction has to decline.
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const client = new Client('a', '101');
		client.peer.appendBlock('tiny');
		client.push(server);
		for (let index = 0; index < 4; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
			server.checkpoint({ kind: 'manual', label: `small ${index}`, actor: 'user:a' });
		}

		const before = server.storageStats();
		const result = await server.compact();
		expect(result.skipped).toBe(true);
		expect(result.skipped_reason).toBe('would_not_shrink');
		// Rolled back completely: nothing written, nothing deleted.
		expect(server.storageStats()).toEqual(before);
		expect(server.listUpdates()).toHaveLength(5);
		close();
	});

	it('shrinks a document whose log has outgrown its state', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 20_000 });
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		const random = makeRandom(7);
		for (let index = 0; index < 1500; index++) {
			applyRandomEdit(client.peer, random);
			client.push(server);
		}
		server.checkpoint({ kind: 'manual', label: 'mid', actor: 'user:a' });

		const before = server.storageStats();
		const result = await server.compact();
		expect(result.skipped, result.skipped_reason).toBe(false);
		expect(result.bytes_after).toBeLessThan(before.total_bytes);
		expect(result.bytes_after).toBe(server.storageStats().total_bytes);
		close();
	});

	it('does nothing below the threshold', async () => {
		const { server, close } = createServer();
		const client = new Client('a', '101');
		client.peer.appendBlock('small');
		client.push(server);
		const result = await server.compact();
		expect(result.skipped).toBe(true);
		expect(result.skipped_reason).toBe('below_threshold');
		close();
	});

	it('keeps every blob when retention is forever', async () => {
		const { server, close } = createServer({
			compact_threshold_bytes: 0,
			retention: () => 'forever',
		});
		const client = new Client('a', '101');
		client.peer.appendBlock('kept');
		client.push(server);
		const result = await server.compact();
		expect(result.skipped_reason).toBe('retention_forever');
		expect(server.listUpdates()).toHaveLength(1);
		close();
	});
});

describe('the peer floor', () => {
	let fixture: Fixture;
	beforeEach(() => {
		fixture = createServer({ compact_threshold_bytes: 0 });
	});

	it('never trims past a peer that has not caught up', async () => {
		const { server } = fixture;
		const client = new Client('a', '101');
		client.peer.appendBlock('one');
		client.push(server);
		// A second device syncs here and then goes dark.
		const stale_seq = server.head_seq;
		server.notePeer('device-b', stale_seq);

		for (let index = 0; index < 40; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
		}
		server.notePeer('device-a', server.head_seq);

		expect(server.peerFloor()).toBe(stale_seq);
		const result = await server.compact({ force: true });
		expect(result.boundary_seq).toBe(stale_seq);
		expect(result.peer_floor_seq).toBe(stale_seq);
		// Everything the dark device is missing is still on disk.
		expect(server.listUpdates({ from: stale_seq })).toHaveLength(40);

		// And it can still be caught up incrementally, which is the whole point.
		const catch_up = server.syncFor('device-b', client.doc.oplogVersion().encode());
		expect(catch_up.kind).not.toBe('reset');
		fixture.close();
	});

	it('reports peer_floor when the floor leaves nothing to discard', async () => {
		const { server } = fixture;
		const client = new Client('a', '101');
		client.peer.appendBlock('one');
		client.push(server);
		server.notePeer('device-b', 0);
		const result = await server.compact({ force: true });
		expect(result.skipped).toBe(true);
		expect(result.skipped_reason).toBe('peer_floor');
		fixture.close();
	});

	it('releases a peer that has been silent past its TTL', async () => {
		const { server, close } = createServer({
			compact_threshold_bytes: 0,
			peer_floor_ttl_ms: 1,
		});
		const client = new Client('a', '101');
		client.peer.appendBlock('one');
		client.push(server);
		server.notePeer('ghost', 1);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(server.peerFloor()).toBeNull();
		close();
	});

	it('tells a peer that fell behind the shallow start to reset', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);

		// A device that forked early and never synced again.
		const stale = new Client('stale', '150');
		stale.doc.import(server.syncFor('stale', null).payload);
		stale.peer.capture();
		const stale_version = stale.doc.oplogVersion().encode();
		server.forgetPeer('stale');

		for (let index = 0; index < 30; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped).toBe(false);

		const result = server.syncFor('stale', stale_version);
		expect(result.kind).toBe('reset');
		close();
	});

	it('does not count a reply the peer never acknowledged', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);

		// Device b bootstraps, and proves it by presenting the version it got.
		const b = new Client('b', '202');
		b.doc.import(server.syncFor('device-b', null).payload);
		const b_version = b.doc.oplogVersion().encode();
		const proven_seq = server.head_seq;
		expect(server.syncFor('device-b', b_version).acked_seq).toBe(proven_seq);

		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		// Device b is sent everything, and the socket drops before it imports it.
		const lost = server.syncFor('device-b', b_version);
		expect(lost.kind).toBe('update');
		expect(lost.acked_seq).toBe(proven_seq);

		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'y');
			a.push(server);
		}
		server.syncFor('device-a', a.doc.oplogVersion().encode());

		const compacted = await server.compact({ force: true });
		expect(compacted.boundary_seq).toBe(proven_seq);
		// Device b comes back with the version it really holds.
		const caught_up = server.syncFor('device-b', b_version);
		expect(caught_up.kind).toBe('update');
		b.doc.import(caught_up.payload);
		expect(b.doc.frontiers()).toEqual(a.doc.frontiers());
		close();
	});

	it('counts the head once the peer presents a version covering it', () => {
		const { server, close } = createServer();
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		const b = new Client('b', '202');
		b.doc.import(server.syncFor('device-b', null).payload);
		const bootstrap_seq = server.head_seq;

		for (let index = 0; index < 10; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		const middle_seq = server.head_seq;
		const middle_version = a.doc.oplogVersion().encode();
		for (let index = 0; index < 10; index++) {
			a.peer.textAt(0)?.insert(0, 'y');
			a.push(server);
		}

		// A version partway along the log is credited exactly that far.
		expect(server.syncFor('device-b', middle_version).acked_seq).toBe(middle_seq);
		// Device b catches up, and its next request is what credits the head.
		const reply = server.syncFor('device-b', b.doc.oplogVersion().encode());
		expect(reply.acked_seq).toBe(bootstrap_seq);
		b.doc.import(reply.payload);
		expect(server.syncFor('device-b', b.doc.oplogVersion().encode()).acked_seq).toBe(
			server.head_seq,
		);
		expect(
			server.listPeers().find((peer) => peer.peer_key === 'device-b')?.acked_seq,
		).toBe(server.head_seq);
		close();
	});

	it('records a cold peer at the head it is sent', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}

		// A visitor opens the document once and never comes back.
		const visited_seq = server.head_seq;
		const visit = server.syncFor('visitor', null);
		expect(visit.kind).toBe('bootstrap');
		expect(visit.acked_seq).toBe(visited_seq);
		expect(
			server.listPeers().find((peer) => peer.peer_key === 'visitor')?.acked_seq,
		).toBe(visited_seq);

		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'y');
			a.push(server);
		}
		server.syncFor('device-a', a.doc.oplogVersion().encode());

		// It holds the log at what it was sent, not at the start.
		expect(server.peerFloor()).toBe(visited_seq);
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped).toBe(false);
		expect(compacted.boundary_seq).toBe(visited_seq);
		expect(server.listUpdates({ from: 0 })).toHaveLength(20);
		close();
	});

	it('records a cold peer at the head once compaction has trimmed the whole log', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		const trimmed_seq = server.head_seq;
		const compacted = await server.compact({ force: true });
		expect(compacted.boundary_seq).toBe(trimmed_seq);
		expect(server.listUpdates({ from: 0 })).toHaveLength(0);

		expect(server.syncFor('visitor', null).acked_seq).toBe(trimmed_seq);
		close();
	});

	it('serves a bootstrapped peer incrementally after a compaction, with its unsent work', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);

		// Device b bootstraps, edits offline, and is not heard from for a while.
		const b = new Client('b', '202');
		b.doc.import(server.syncFor('device-b', null).payload);
		const bootstrap_seq = server.head_seq;
		b.peer.capture();
		b.peer.textAt(0)?.insert(0, 'B');

		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		server.syncFor('device-a', a.doc.oplogVersion().encode());
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped).toBe(false);
		expect(compacted.boundary_seq).toBe(bootstrap_seq);

		// It comes back with the version it got plus its own unsent work.
		const caught_up = server.syncFor('device-b', b.doc.oplogVersion().encode());
		expect(caught_up.kind).toBe('update');
		b.doc.import(caught_up.payload);
		b.push(server);
		a.doc.import(server.syncFor('device-a', a.doc.oplogVersion().encode()).payload);
		expect(projectMarkdown(b.doc)).toBe(projectMarkdown(a.doc));
		expect(projectMarkdown(a.doc)).toContain('B');
		close();
	});

	it('keeps the floor of a device whose unsent work has not arrived', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		for (let index = 0; index < 10; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}

		// Device b syncs here, goes offline and writes X.
		const b = new Client('b', '202');
		b.doc.import(server.syncFor('device-b', null).payload);
		const offline_seq = server.head_seq;
		b.peer.capture();
		b.peer.textAt(0)?.insert(0, 'B');
		const unsent = b.peer.capture();
		if (!unsent) throw new Error('expected an edit to capture');

		for (let index = 0; index < 40; index++) {
			a.peer.textAt(0)?.insert(0, 'y');
			a.push(server);
		}
		// It connects and is brought to the head, and the socket drops before
		// it resends X.
		const reply = server.syncFor('device-b', b.doc.oplogVersion().encode());
		expect(reply.kind).toBe('update');
		b.doc.import(reply.payload);
		// It reconnects holding the head plus X.
		const reconnect = server.syncFor('device-b', b.doc.oplogVersion().encode());
		server.syncFor('device-a', a.doc.oplogVersion().encode());

		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		// X arrives and is applied.
		expect(server.applyUpdate(b.nextOpId(), 'user:b', unsent).applied).toBe(true);
		expect(reconnect.acked_seq).toBe(offline_seq);
		expect(compacted.boundary_seq).toBe(offline_seq);
		a.doc.import(server.syncFor('device-a', a.doc.oplogVersion().encode()).payload);
		expect(projectMarkdown(a.doc)).toBe(projectMarkdown(b.doc));

		// With nothing left unsent, the device advances as before.
		const caught_up = server.syncFor('device-b', b.doc.oplogVersion().encode());
		expect(caught_up.acked_seq).toBe(server.head_seq);
		expect(
			server.listPeers().find((peer) => peer.peer_key === 'device-b')?.acked_seq,
		).toBe(server.head_seq);
		close();
	});

	it('records a peer told to reset at the head', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);

		// A device that forked early and never synced again.
		const stale = new Client('stale', '150');
		stale.doc.import(server.syncFor('stale', null).payload);
		const stale_version = stale.doc.oplogVersion().encode();
		server.forgetPeer('stale');

		for (let index = 0; index < 30; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		expect((await server.compact({ force: true })).skipped).toBe(false);
		for (let index = 0; index < 10; index++) {
			a.peer.textAt(0)?.insert(0, 'y');
			a.push(server);
		}

		const reset = server.syncFor('stale', stale_version);
		expect(reset.kind).toBe('reset');
		expect(reset.acked_seq).toBe(server.head_seq);
		server.syncFor('device-a', a.doc.oplogVersion().encode());

		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect(compacted.boundary_seq).toBe(server.head_seq);
		close();
	});
});

describe('updates that arrive before their dependencies', () => {
	/** Three updates from one peer, each depending on the one before. */
	function chain() {
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		const u0 = a.peer.capture();
		a.peer.textAt(0)?.insert(3, ' two');
		const u1 = a.peer.capture();
		a.peer.textAt(0)?.insert(0, '>');
		const u2 = a.peer.capture();
		if (!u0 || !u1 || !u2) throw new Error('expected three edits to capture');
		return { a, u0, u1, u2 };
	}

	it('holds compaction and snapshots until the dependency arrives', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const { a, u0, u1, u2 } = chain();
		server.applyUpdate('u0', 'user:a', u0);
		// u2 is logged, and Loro holds it as pending until u1 arrives.
		server.applyUpdate('u2', 'user:a', u2);

		expect(await server.compact({ force: true })).toMatchObject({
			skipped: true,
			skipped_reason: 'pending_updates',
		});
		await expect(server.snapshot('full')).rejects.toMatchObject({
			status: 409,
			code: 'pending_updates',
		});
		expect(server.listSnapshots()).toHaveLength(0);

		// A restart replays u2 into pending again, and knows it.
		const restarted = new CrdtDocumentServer(
			state.ctx,
			{},
			{ compact_threshold_bytes: 0 },
		);
		expect((await restarted.compact({ force: true })).skipped_reason).toBe(
			'pending_updates',
		);

		restarted.applyUpdate('u1', 'user:a', u1);
		const expected = projectMarkdown(a.doc);
		expect(markdownOf(await restarted.getVersion(restarted.frontier))).toBe(expected);
		const compacted = await restarted.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect((await restarted.snapshot('full')).covers_seq).toBe(restarted.head_seq);

		const again = new CrdtDocumentServer(state.ctx, {}, {});
		expect(markdownOf(await again.getVersion(again.frontier))).toBe(expected);
		close();
	});

	it('holds compaction while the boundary state has an update pending', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const { a, u0, u1, u2 } = chain();
		server.applyUpdate('u0', 'user:a', u0);
		server.applyUpdate('u2', 'user:a', u2);
		const pending_seq = server.head_seq;
		server.applyUpdate('u1', 'user:a', u1);
		const expected = projectMarkdown(a.doc);
		// The live document holds both, but a device that stopped at u2 puts
		// the boundary where u2 was still pending.
		server.notePeer('device-b', pending_seq);
		server.notePeer('device-a', server.head_seq);

		expect((await server.compact({ force: true })).skipped_reason).toBe(
			'pending_updates',
		);
		expect(markdownOf(await server.getVersion(server.frontier))).toBe(expected);

		server.notePeer('device-b', server.head_seq);
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect(markdownOf(await server.getVersion(server.frontier))).toBe(expected);
		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(markdownOf(await restarted.getVersion(restarted.frontier))).toBe(expected);
		close();
	});
});

describe('snapshots and R2 tiering', () => {
	it('reads a version back from object storage', async () => {
		const bucket = new MemoryBucket();
		const { server, close } = createServer({
			r2: () => bucket,
			inline_snapshot_max_bytes: 1,
			compact_threshold_bytes: 0,
		});
		const client = new Client('a', '101');
		client.peer.appendBlock('the lamp was out');
		client.push(server);
		const checkpoint = server.checkpoint({
			kind: 'manual',
			label: 'kept',
			actor: 'user:a',
		});
		const expected = projectMarkdown(client.doc);

		for (let index = 0; index < 30; index++) {
			client.peer.textAt(0)?.insert(0, 'x');
			client.push(server);
		}
		await server.compact({ force: true });

		expect(bucket.objects.size).toBeGreaterThan(0);
		expect(markdownOf(await server.getVersion(checkpoint.frontier))).toBe(expected);
		close();
	});

	// The snapshot already at the head went to R2; the boundary snapshot at the
	// same frontier must still land inline, or a restart has nothing to start from.
	it.each([
		[
			'a restore',
			async (server: CrdtDocumentServer, early: string) => {
				server.restore(early, 'user:a');
			},
		],
		[
			'a snapshot',
			async (server: CrdtDocumentServer) => {
				await server.snapshot('full');
			},
		],
	])(
		'keeps the boundary snapshot inline after %s at the head',
		async (_label, atHead) => {
			const bucket = new MemoryBucket();
			const config = {
				r2: () => bucket,
				inline_snapshot_max_bytes: 1,
				compact_threshold_bytes: 0,
			};
			const { server, state, close } = createServer(config);
			const client = new Client('a', '101');
			client.peer.appendBlock('the lamp was out');
			client.push(server);
			const early = server.frontier;
			for (let index = 0; index < 30; index++) {
				client.peer.textAt(0)?.insert(0, 'x');
				client.push(server);
			}
			await atHead(server, early);
			const frontier = server.frontier;
			const expected = markdownOf(await server.getVersion(frontier));

			const compacted = await server.compact({ force: true });
			expect(compacted.skipped, compacted.skipped_reason).toBe(false);
			expect(server.listUpdates({ from: 0 })).toHaveLength(0);
			// The head's snapshot is in R2, and the row at that frontier kept the
			// boundary's bytes inline as well.
			const at_head = server.listSnapshots().find((row) => row.frontier === frontier);
			expect(at_head?.r2_key).toBeDefined();
			expect(bucket.objects.size).toBeGreaterThan(0);

			const restarted = new CrdtDocumentServer(state.ctx, {}, config);
			expect(restarted.frontier).toBe(frontier);
			expect(markdownOf(await restarted.getVersion(frontier))).toBe(expected);
			close();
		},
	);

	it('a shallow snapshot does not make a restarted document shallow', async () => {
		const { server, state, close } = createServer();
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		// A device that synced here and then went quiet.
		const behind_version = a.doc.oplogVersion().encode();
		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		await server.snapshot('shallow');
		expect(server.syncFor('behind', behind_version).kind).toBe('update');

		// The next instance over the same storage serves it just the same.
		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(restarted.frontier).toBe(server.frontier);
		const result = restarted.syncFor('behind', behind_version);
		expect(result.kind).toBe('update');
		const behind = new LoroDoc();
		behind.import(await server.getVersion(server.listUpdates({ limit: 1 })[0].frontier));
		behind.import(result.payload);
		expect(behind.frontiers()).toEqual(a.doc.frontiers());
		close();
	});
});

describe('the head once compaction has trimmed the whole log', () => {
	it('stays at the trimmed head for checkpoints, snapshots and new updates', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		const earlier = server.checkpoint({
			kind: 'manual',
			label: 'earlier',
			actor: 'user:a',
		});
		for (let index = 0; index < 20; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		const trimmed_seq = server.head_seq;
		const compacted = await server.compact({ force: true });
		expect(compacted.boundary_seq).toBe(trimmed_seq);
		expect(server.listUpdates({ from: 0 })).toHaveLength(0);
		expect(server.head_seq).toBe(trimmed_seq);

		const later = server.checkpoint({ kind: 'manual', label: 'later', actor: 'user:a' });
		const stored = state.db
			.prepare('SELECT covers_seq FROM crdt_checkpoint WHERE id = ?')
			.get(later.id) as { covers_seq: number };
		expect(Number(stored.covers_seq)).toBe(trimmed_seq);
		// Oldest first: the checkpoint taken after the trim does not jump ahead.
		expect(server.listCheckpoints().map((checkpoint) => checkpoint.id)).toEqual([
			earlier.id,
			later.id,
		]);
		expect((await server.snapshot('full')).covers_seq).toBe(trimmed_seq);
		for (const snapshot of server.listSnapshots()) {
			expect(snapshot.covers_seq).toBeGreaterThan(0);
		}

		// A peer at the head leaves nothing to trim, and that is not the floor's doing.
		server.syncFor('visitor', null);
		expect((await server.compact({ force: true })).skipped_reason).toBe('nothing_to_do');

		// The next instance over the same storage holds the same document.
		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(restarted.frontier).toBe(server.frontier);
		expect(markdownOf(restarted.syncFor('fresh', null).payload)).toBe(
			projectMarkdown(a.doc),
		);
		expect(restarted.head_seq).toBe(trimmed_seq);

		// And the next update lands above the trimmed head.
		a.peer.textAt(0)?.insert(0, 'y');
		const blob = a.peer.capture();
		if (!blob) throw new Error('expected an edit to capture');
		const applied = restarted.applyUpdate(a.nextOpId(), 'user:a', blob);
		expect(applied.seq).toBeGreaterThan(trimmed_seq);
		expect(restarted.head_seq).toBe(applied.seq);
		close();
	});
});

describe('sessions', () => {
	it('splits on actor, on a long gap and on a checkpoint', () => {
		const { server, close } = createServer({ session_gap_ms: 1 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server, 'user:a');
		a.peer.textAt(0)?.insert(0, 'x');
		a.push(server, 'user:a');
		server.checkpoint({ kind: 'manual', label: 'split here', actor: 'user:a' });
		a.peer.textAt(0)?.insert(0, 'y');
		a.push(server, 'agent:claude');

		const sessions = server.listSessions({ gap_ms: 600_000 });
		expect(sessions).toHaveLength(2);
		expect(sessions[0].actor).toBe('user:a');
		expect(sessions[0].op_count).toBe(2);
		expect(sessions[1].actor).toBe('agent:claude');
		// Listing sessions never decodes a blob — every field comes from metadata.
		expect(sessions[0].byte_size).toBeGreaterThan(0);
		close();
	});
});

describe('a stored snapshot always rebuilds the document', () => {
	/** A fresh client holding the server's current document, registered as no peer. */
	async function joined(server: CrdtDocumentServer, key: string, peer_id: `${number}`) {
		const client = new Client(key, peer_id);
		client.doc.import(await server.getVersion(server.frontier));
		client.peer.capture();
		return client;
	}

	it('compacts three people typing at once and restarts to the same document', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		// Whether Loro's shallow export of a three-head frontier fails depends on
		// the peer ids; these reproduce it every time.
		const one = new Client('one', '1');
		one.peer.appendBlock('base');
		one.push(server);
		const two = await joined(server, 'two', '2');
		const three = await joined(server, 'three', '3');
		one.peer.textAt(0)?.insert(4, ' one');
		two.peer.textAt(0)?.insert(0, 'two ');
		three.peer.textAt(0)?.insert(2, '3');
		one.push(server);
		two.push(server);
		three.push(server);
		one.doc.import(await server.getVersion(server.frontier));
		const expected = projectMarkdown(one.doc);
		expect(one.doc.frontiers()).toHaveLength(3);

		const checkpoint = server.checkpoint({
			kind: 'manual',
			label: 'all three',
			actor: 'user:one',
		});
		const frontier = server.frontier;
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect(server.frontier).toBe(frontier);

		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(restarted.frontier).toBe(frontier);
		expect(markdownOf(restarted.syncFor('fresh', null).payload)).toBe(expected);
		expect(markdownOf(await restarted.getVersion(checkpoint.frontier))).toBe(expected);
		close();
	});

	it('survives checkpoint, compaction and restart over random concurrent edits', async () => {
		for (let seed = 1; seed <= 60; seed++) {
			const random = makeRandom(seed);
			const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
			// Real devices have random peer ids, and the ids decide whether
			// Loro's shallow export of a frontier with several heads fails.
			const ids = [1, 2, 3].map(
				(index) => `${index + 10 * random.int(1_000_000)}` as const,
			);
			const one = new Client('one', ids[0]);
			one.peer.appendBlock(`${random.word()} ${random.word()}`);
			one.push(server);
			const clients = [
				one,
				await joined(server, 'two', ids[1]),
				await joined(server, 'three', ids[2]),
			];
			const checkpoints: { frontier: string; markdown: string }[] = [];
			for (let round = 0; round < 3; round++) {
				for (const client of clients) {
					for (let edit = random.int(4); edit >= 0; edit--) {
						applyRandomEdit(client.peer, random);
					}
				}
				for (const client of clients) client.push(server);
				for (const client of clients) {
					client.doc.import(await server.getVersion(server.frontier));
					client.peer.capture();
				}
				const checkpoint = server.checkpoint({
					kind: 'manual',
					label: `round ${round}`,
					actor: 'user:one',
				});
				checkpoints.push({
					frontier: checkpoint.frontier,
					markdown: projectMarkdown(one.doc),
				});
				const compacted = await server.compact({ force: true });
				// A round of edits that changed nothing leaves nothing to trim.
				if (compacted.skipped_reason !== 'nothing_to_do') {
					expect(compacted.skipped, `seed ${seed}: ${compacted.skipped_reason}`).toBe(
						false,
					);
				}
			}
			const restarted = new CrdtDocumentServer(state.ctx, {}, {});
			expect(restarted.frontier, `seed ${seed}`).toBe(encodeFrontierOf(one.doc));
			expect(markdownOf(restarted.syncFor('fresh', null).payload), `seed ${seed}`).toBe(
				projectMarkdown(one.doc),
			);
			for (const point of checkpoints) {
				expect(
					markdownOf(await restarted.getVersion(point.frontier)),
					`seed ${seed}`,
				).toBe(point.markdown);
			}
			close();
		}
	});

	// Without a snapshot the state at 10 is replayed from the log, and a full
	// snapshot of it can take row 12. With a shallow snapshot at 10 the replay
	// starts from it, nothing built on it can take row 12, and the run waits.
	it.each([false, true])(
		'keeps a retained update whose dependencies are older than the boundary (shallow snapshot at it: %s)',
		async (snapshot_first) => {
			const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
			const a = new Client('a', '101');
			a.peer.appendBlock('one');
			a.push(server);
			for (let index = 0; index < 2; index++) {
				a.peer.textAt(0)?.insert(0, 'x');
				a.push(server);
			}
			// Device q takes the document at seq 3 and writes offline.
			const q = await joined(server, 'q', '150');
			q.peer.textAt(0)?.insert(q.peer.textAt(0)?.length ?? 0, ' from q');
			for (let index = 0; index < 8; index++) {
				a.peer.textAt(0)?.insert(0, 'y');
				a.push(server);
				if (snapshot_first && server.head_seq === 10) {
					expect((await server.snapshot('shallow')).kind).toBe('shallow');
				}
			}
			// Another device holds the floor at 10; q's work arrives as row 12.
			server.notePeer('p', 10);
			expect(q.push(server)).not.toBeNull();
			expect(server.head_seq).toBe(12);
			a.doc.import(await server.getVersion(server.frontier));
			const expected = projectMarkdown(a.doc);
			expect(expected).toContain('from q');
			const frontier = server.frontier;

			const compacted = await server.compact({ force: true });
			if (snapshot_first) {
				expect(compacted).toMatchObject({
					skipped: true,
					skipped_reason: 'snapshot_unverified',
				});
				expect(server.listUpdates()).toHaveLength(12);
			} else {
				// A shallow snapshot at 10 cannot take row 12, whose dependencies
				// are older than it. A full one can, so the boundary stores that.
				expect(compacted.skipped, compacted.skipped_reason).toBe(false);
				expect(compacted.boundary_seq).toBe(10);
				expect(server.listSnapshots()).toMatchObject([{ covers_seq: 10, kind: 'full' }]);
				expect(server.listUpdates().map((update) => update.seq)).toEqual([11, 12]);
			}
			expect(server.frontier).toBe(frontier);
			const restarted = new CrdtDocumentServer(state.ctx, {}, {});
			expect(restarted.frontier).toBe(frontier);
			expect(markdownOf(restarted.syncFor('fresh', null).payload)).toBe(expected);

			// Once the floor passes q's row, the next run trims the rest.
			server.notePeer('p', 12);
			const trimmed = await server.compact({ force: true });
			expect(trimmed.skipped, trimmed.skipped_reason).toBe(false);
			expect(server.listUpdates()).toHaveLength(0);
			const again = new CrdtDocumentServer(state.ctx, {}, {});
			expect(again.frontier).toBe(frontier);
			expect(markdownOf(again.syncFor('fresh', null).payload)).toBe(expected);
			close();
		},
	);

	it('replaces the bytes of a shallow snapshot already at the boundary frontier', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		// Device q takes the document at seq 1 and writes offline.
		const q = await joined(server, 'q', '150');
		q.peer.textAt(0)?.insert(3, ' from q');
		a.peer.textAt(0)?.insert(0, 'x');
		const second = a.peer.capture();
		if (!second) throw new Error('expected an edit to capture');
		server.applyUpdate('op-2', 'user:a', second);
		server.notePeer('p', 2);
		// Row 3 resends row 2, so a shallow snapshot taken now sits at row 2's
		// frontier, covering 3. Then q's work arrives as row 4.
		server.applyUpdate('op-2-again', 'user:a', second);
		expect((await server.snapshot('shallow')).kind).toBe('shallow');
		expect(q.push(server)).not.toBeNull();
		a.doc.import(await server.getVersion(server.frontier));
		const expected = projectMarkdown(a.doc);
		expect(expected).toContain('from q');
		const frontier = server.frontier;

		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect(compacted.boundary_seq).toBe(2);
		expect(server.listSnapshots()).toMatchObject([{ covers_seq: 2, kind: 'full' }]);
		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(restarted.frontier).toBe(frontier);
		expect(markdownOf(restarted.syncFor('fresh', null).payload)).toBe(expected);
		close();
	});

	it('falls back to a full snapshot when a shallow one would not rebuild', async () => {
		const { server, state, close } = createServer();
		// Whether Loro's shallow export of a three-head frontier fails depends on
		// the peer ids; these reproduce it every time.
		const one = new Client('one', '1');
		one.peer.appendBlock('base');
		one.push(server);
		const two = await joined(server, 'two', '2');
		const three = await joined(server, 'three', '3');
		one.peer.textAt(0)?.insert(4, ' one');
		two.peer.textAt(0)?.insert(0, 'two ');
		three.peer.textAt(0)?.insert(2, '3');
		one.push(server);
		two.push(server);
		three.push(server);
		const expected = markdownOf(await server.getVersion(server.frontier));

		const snapshot = await server.snapshot('shallow');
		expect(snapshot.kind).toBe('full');
		expect(markdownOf(await server.getVersion(snapshot.frontier))).toBe(expected);
		const stored = state.db
			.prepare('SELECT blob FROM crdt_snapshot WHERE frontier = ?')
			.get(snapshot.frontier) as { blob: Uint8Array };
		expect(markdownOf(stored.blob)).toBe(expected);
		close();
	});

	it('skips, writing nothing, when no snapshot it could store is proven', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		for (let index = 0; index < 5; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		const stats = server.storageStats();
		const exporter = vi
			.spyOn(LoroDoc.prototype, 'export')
			.mockImplementation(() => new Uint8Array([1, 2, 3, 4]));
		try {
			expect(await server.compact({ force: true })).toMatchObject({
				skipped: true,
				skipped_reason: 'snapshot_unverified',
			});
			await expect(server.snapshot('shallow')).rejects.toMatchObject({
				status: 500,
				code: 'snapshot_unverified',
			});
		} finally {
			exporter.mockRestore();
		}
		expect(server.storageStats()).toEqual(stats);
		expect(server.listSnapshots()).toHaveLength(0);
		close();
	});
});

describe('a document that failed to hydrate', () => {
	it('throws on every call and accepts no write', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		a.peer.textAt(0)?.insert(0, 'x');
		a.push(server);
		expect((await server.compact({ force: true })).skipped).toBe(false);
		state.db
			.prepare('UPDATE crdt_snapshot SET blob = ?')
			.run(new Uint8Array([9, 9, 9, 9]));

		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(() => restarted.frontier).toThrow();
		expect(() => restarted.frontier).toThrow();
		a.peer.textAt(0)?.insert(0, 'y');
		const blob = a.peer.capture();
		if (!blob) throw new Error('expected an edit to capture');
		expect(() => restarted.applyUpdate('op-after', 'user:a', blob)).toThrow();
		const count = state.db.prepare('SELECT COUNT(*) AS count FROM crdt_update').get() as {
			count: number;
		};
		expect(Number(count.count)).toBe(0);
		close();
	});
});

describe('one compaction at a time', () => {
	/** A bucket whose first `put` waits until the test releases it. */
	class HeldBucket extends MemoryBucket {
		release: () => void = () => {};
		started: Promise<void>;
		#started: () => void = () => {};
		#held = true;
		constructor() {
			super();
			this.started = new Promise((resolve) => (this.#started = resolve));
		}
		override async put(key: string, value: ArrayBuffer | Uint8Array) {
			if (this.#held) {
				this.#held = false;
				const released = new Promise<void>((resolve) => (this.release = resolve));
				this.#started();
				await released;
			}
			return super.put(key, value);
		}
	}

	it('keeps an update that arrives while a compaction waits on R2', async () => {
		const bucket = new HeldBucket();
		const config = {
			r2: () => bucket,
			inline_snapshot_max_bytes: 1,
			compact_threshold_bytes: 0,
		};
		const { server, state, close } = createServer(config);
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		for (let index = 0; index < 10; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		server.checkpoint({ kind: 'manual', label: 'tiered', actor: 'user:a' });

		const first = server.compact({ force: true });
		await bucket.started;
		a.peer.textAt(0)?.insert(0, 'late ');
		a.push(server);
		const expected = projectMarkdown(a.doc);
		const frontier = server.frontier;
		const second = server.compact({ force: true });
		expect(second).toBe(first);
		bucket.release();
		const [one, two] = await Promise.all([first, second]);
		expect(one.skipped, one.skipped_reason).toBe(false);
		expect(two).toBe(one);

		expect(server.frontier).toBe(frontier);
		expect((await server.compact({ force: true })).skipped).toBe(false);
		const restarted = new CrdtDocumentServer(state.ctx, {}, config);
		expect(restarted.frontier).toBe(frontier);
		expect(markdownOf(restarted.syncFor('fresh', null).payload)).toBe(expected);
		close();
	});
});

describe('a snapshot row never covers more than the rows it replaced', () => {
	it('restarts to the same document after a resend shares the boundary frontier', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		a.peer.textAt(0)?.insert(0, 'x');
		const second = a.peer.capture();
		if (!second) throw new Error('expected an edit to capture');
		server.applyUpdate('op-2', 'user:a', second);
		server.notePeer('p', 2);
		// The same update resent under a new op_id: row 3, at row 2's frontier.
		server.applyUpdate('op-2-again', 'user:a', second);
		expect(server.head_seq).toBe(3);
		const frontier = server.frontier;
		const expected = projectMarkdown(a.doc);

		expect((await server.snapshot('shallow')).covers_seq).toBe(3);
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect(compacted.boundary_seq).toBe(2);
		expect(server.listSnapshots().map((snapshot) => snapshot.covers_seq)).toEqual([2]);

		const restarted = new CrdtDocumentServer(state.ctx, {}, {});
		expect(restarted.frontier).toBe(frontier);
		expect(markdownOf(restarted.syncFor('fresh', null).payload)).toBe(expected);
		close();
	});
});

describe('a peer that always has unsent work', () => {
	it('adds the column that holds a presented version to an existing document', () => {
		const state = createDurableObjectState();
		state.db.exec(
			'CREATE TABLE crdt_peer (peer_key TEXT PRIMARY KEY, acked_seq INTEGER NOT NULL, seen_at INTEGER NOT NULL)',
		);
		state.db
			.prepare('INSERT INTO crdt_peer VALUES (?, ?, ?)')
			.run('device-old', 4, Date.now());
		const server = new CrdtDocumentServer(state.ctx, {}, {});
		const columns = state.db.prepare('PRAGMA table_info(crdt_peer)').all() as {
			name: string;
		}[];
		expect(columns.map((column) => column.name)).toContain('presented_version');
		expect(server.peerFloor()).toBe(4);
		// A second instance over the same storage leaves it alone.
		new CrdtDocumentServer(state.ctx, {}, {});
		state.close();
	});

	it('moves its floor once the work that held it has arrived', async () => {
		const { server, state, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		a.peer.textAt(0)?.insert(0, 'x');
		a.push(server);
		const b = new Client('b', '202');
		b.doc.import(server.syncFor('device-b', null).payload);
		b.peer.capture();
		const b_floor = server.head_seq;
		for (let index = 0; index < 8; index++) {
			a.peer.textAt(0)?.insert(0, 'y');
			a.push(server);
		}
		// Device b catches up with nothing unsent, then writes X offline.
		b.doc.import(server.syncFor('device-b', b.doc.oplogVersion().encode()).payload);
		expect(
			server.listPeers().find((peer) => peer.peer_key === 'device-b')?.acked_seq,
		).toBe(b_floor);
		b.peer.textAt(0)?.insert(0, 'X');
		const unsent_x = b.peer.capture();
		if (!unsent_x) throw new Error('expected an edit to capture');

		// It connects with X unsent: the floor is kept.
		expect(server.syncFor('device-b', b.doc.oplogVersion().encode()).acked_seq).toBe(
			b_floor,
		);
		server.applyUpdate(b.nextOpId(), 'user:b', unsent_x);
		const x_seq = server.head_seq;
		// More offline work, and it connects with that unsent too.
		b.peer.textAt(0)?.insert(0, 'Y');
		const unsent_y = b.peer.capture();
		if (!unsent_y) throw new Error('expected an edit to capture');
		const second = server.syncFor('device-b', b.doc.oplogVersion().encode());
		expect(second.acked_seq).toBe(x_seq);
		server.applyUpdate(b.nextOpId(), 'user:b', unsent_y);
		const y_seq = server.head_seq;

		for (let index = 0; index < 5; index++) {
			a.peer.textAt(0)?.insert(0, 'z');
			a.push(server);
		}
		// Device a catches up and proves it, so device b is the floor.
		a.doc.import(server.syncFor('device-a', a.doc.oplogVersion().encode()).payload);
		server.syncFor('device-a', a.doc.oplogVersion().encode());
		// Computing the floor credits Y, which has arrived since.
		expect(server.peerFloor()).toBe(y_seq);
		const compacted = await server.compact({ force: true });
		expect(compacted.skipped, compacted.skipped_reason).toBe(false);
		expect(compacted.boundary_seq).toBe(y_seq);
		const stored = state.db
			.prepare('SELECT presented_version FROM crdt_peer WHERE peer_key = ?')
			.get('device-b') as { presented_version: unknown };
		expect(stored.presented_version).toBeNull();

		// A sync with nothing unsent clears a stored version too.
		b.peer.textAt(0)?.insert(0, 'W');
		server.syncFor('device-b', b.doc.oplogVersion().encode());
		b.doc.import(server.syncFor('device-b', b.doc.oplogVersion().encode()).payload);
		const kept = state.db
			.prepare('SELECT presented_version FROM crdt_peer WHERE peer_key = ?')
			.get('device-b') as { presented_version: unknown };
		expect(kept.presented_version).not.toBeNull();
		const w = b.peer.capture();
		if (!w) throw new Error('expected an edit to capture');
		server.applyUpdate(b.nextOpId(), 'user:b', w);
		server.syncFor('device-b', b.doc.oplogVersion().encode());
		const cleared = state.db
			.prepare('SELECT presented_version FROM crdt_peer WHERE peer_key = ?')
			.get('device-b') as { presented_version: unknown };
		expect(cleared.presented_version).toBeNull();
		close();
	});
});

describe('an update that cannot be applied yet', () => {
	it('says so, and says when the gap is filled', () => {
		const { server, close } = createServer();
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		const u0 = a.peer.capture();
		a.peer.textAt(0)?.insert(3, ' two');
		const u1 = a.peer.capture();
		a.peer.textAt(0)?.insert(0, '>');
		const u2 = a.peer.capture();
		if (!u0 || !u1 || !u2) throw new Error('expected three edits to capture');

		expect(server.applyUpdate('u0', 'user:a', u0)).toMatchObject({
			applied: true,
			left_pending: false,
		});
		expect(server.has_pending_updates).toBe(false);
		const parked = server.applyUpdate('u2', 'user:a', u2);
		expect(parked).toMatchObject({ applied: true, left_pending: true });
		expect(server.has_pending_updates).toBe(true);
		expect(server.applyUpdate('u1', 'user:a', u1)).toMatchObject({
			applied: true,
			left_pending: false,
		});
		expect(server.has_pending_updates).toBe(false);
		expect(projectMarkdown(a.doc)).toBe(
			markdownOf(server.syncFor('fresh', null).payload),
		);
		close();
	});
});

describe('a restore that cannot be stored', () => {
	it('leaves the document, frontier and log as they were', async () => {
		const { server, state, close } = createServer();
		const a = new Client('a', '101');
		a.peer.appendBlock('first line');
		a.push(server);
		const early = server.frontier;
		a.peer.textAt(0)?.insert(10, ' and more');
		a.push(server);
		const frontier = server.frontier;
		const updates = server.listUpdates();
		const checkpoints = server.listCheckpoints();
		const expected = projectMarkdown(a.doc);

		const storage = state.ctx.storage as unknown as {
			sql: { exec: (query: string, ...bindings: unknown[]) => unknown };
		};
		const exec = storage.sql.exec;
		storage.sql.exec = (query, ...bindings) => {
			if (query.includes('INSERT INTO crdt_update')) throw new Error('SQLITE_TOOBIG');
			return exec(query, ...bindings);
		};
		try {
			expect(() => server.restore(early, 'user:a')).toThrowError(
				expect.objectContaining({ code: 'update_not_persisted' }),
			);
		} finally {
			storage.sql.exec = exec;
		}

		expect(server.frontier).toBe(frontier);
		expect(server.listUpdates()).toEqual(updates);
		expect(server.listCheckpoints()).toEqual(checkpoints);
		expect(markdownOf(await server.getVersion(server.frontier))).toBe(expected);
		close();
	});
});

describe('an update whose history was trimmed', () => {
	it('tells the device to reset, and still calls garbage invalid', async () => {
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new Client('a', '101');
		a.peer.appendBlock('one');
		a.push(server);
		const stale = new Client('stale', '150');
		stale.doc.import(server.syncFor('stale', null).payload);
		stale.peer.capture();
		server.forgetPeer('stale');
		for (let index = 0; index < 10; index++) {
			a.peer.textAt(0)?.insert(0, 'x');
			a.push(server);
		}
		expect((await server.compact({ force: true })).skipped).toBe(false);

		stale.peer.textAt(0)?.insert(0, 'S');
		const blob = stale.peer.capture();
		if (!blob) throw new Error('expected an edit to capture');
		expect(() => server.applyUpdate('op-stale', 'user:stale', blob)).toThrowError(
			expect.objectContaining({ status: 410, code: 'reset_required' }),
		);
		expect(() =>
			server.applyUpdate('op-garbage', 'user:x', new Uint8Array([1, 2, 3, 4, 5])),
		).toThrowError(expect.objectContaining({ status: 400, code: 'invalid_update' }));
		close();
	});

	it('survives the update Loro panics on, and tells that device to reset', async () => {
		// For this shape of trimmed dependency Loro 1.14.1 traps instead of throwing
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { server, close } = createServer({ compact_threshold_bytes: 0 });
		const a = new LoroDoc();
		a.setPeerId(101n);
		a.getText('t').insert(0, 'one');
		a.commit();
		const first = a.export({ mode: 'update' });
		const after_first = a.oplogVersion();
		const q = new LoroDoc();
		q.setPeerId(150n);
		q.import(first);
		q.getText('t').insert(3, ' from q');
		q.commit();
		const from_q = q.export({ mode: 'update', from: after_first });
		a.getText('t').insert(0, 'x');
		a.commit();
		const second = a.export({ mode: 'update', from: after_first });
		const after_second = a.oplogVersion();

		server.applyUpdate('op-1', 'user:a', first);
		server.applyUpdate('op-2', 'user:a', second);
		expect((await server.compact({ force: true })).skipped).toBe(false);
		const frontier = server.frontier;

		expect(() => server.applyUpdate('op-q', 'user:q', from_q)).toThrowError(
			expect.objectContaining({ status: 410, code: 'reset_required' }),
		);
		// The document was rebuilt from the log and still takes edits
		expect(server.frontier).toEqual(frontier);
		a.getText('t').insert(0, 'y');
		a.commit();
		const third = a.export({ mode: 'update', from: after_second });
		expect(server.applyUpdate('op-3', 'user:a', third).applied).toBe(true);
		const copy = new LoroDoc();
		copy.import(server.syncFor('reader', null).payload);
		expect(copy.getText('t').toString()).toBe('yxone');
		close();
	});
});

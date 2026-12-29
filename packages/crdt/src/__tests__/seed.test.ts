/**
 * Two devices seeding one empty document.
 *
 * The bootstrap gate stops a device writing before it has heard from the
 * server, and it cannot stop this: A creates a note offline and types in it
 * (its gate opened on the timeout, which is what the timeout is for), and B
 * opens the note before A's body has reached the server (its gate opened on a
 * real answer, the server's empty document). Each seeds the root. When each
 * seed was the device's own write, the root's `children` key held two lists and
 * Loro kept one, so about half the time everything A wrote was gone, on A, on B
 * and on the server.
 */

import { describe, expect, it } from 'vitest';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { LoroDoc } from '../loro.client.js';
import {
	commitPmDoc,
	crdtBindingFromDoc,
	LoroPmMapping,
	loroPlugins,
	loroSyncKey,
	pmDocFromLoro,
	ROOT_KEY,
	undo,
} from '../prosemirror/index.js';
import { seedUpdate } from '../prosemirror/sync.js';
import { TEST_SCHEMA, TestHost, createPeer, sync, type Peer } from './pm_harness.js';

const S = TEST_SCHEMA;

/**
 * Enough rounds that a coin flip per round cannot pass by luck: the old seed
 * lost A's text in about half of them, so twenty clean rounds by chance is one
 * in a million.
 */
const ROUNDS = 20;

/** A device that created a note offline and typed into it. */
function writer(text: string): Peer {
	const a = createPeer(new LoroDoc());
	a.edit((tr) => tr.insertText(text, 1));
	return a;
}

describe('two devices seeding one empty document', () => {
	it('keeps what the first device wrote when the second device’s seed reaches the server first', () => {
		for (let round = 0; round < ROUNDS; round++) {
			const a = writer('Written offline');
			const b = createPeer(new LoroDoc());
			const server = new LoroDoc();

			sync(b.doc, server);
			sync(a.doc, server);
			sync(server, a.doc);
			sync(server, b.doc);

			expect(pmDocFromLoro(S, server).textContent).toBe('Written offline');
			expect(a.pm_doc.textContent).toBe('Written offline');
			expect(b.pm_doc.toJSON()).toEqual(a.pm_doc.toJSON());
		}
	});

	it('keeps what the first device wrote when its body reaches the server first', () => {
		for (let round = 0; round < ROUNDS; round++) {
			const a = writer('Written offline');
			const b = createPeer(new LoroDoc());
			const server = new LoroDoc();

			sync(a.doc, server);
			sync(b.doc, server);
			sync(server, a.doc);
			sync(server, b.doc);

			expect(pmDocFromLoro(S, server).textContent).toBe('Written offline');
			expect(a.pm_doc.textContent).toBe('Written offline');
			expect(b.pm_doc.toJSON()).toEqual(a.pm_doc.toJSON());
		}
	});

	it('gives way to a capture written without an editor, when the other device only opened the note', () => {
		// Quick capture and templates write the whole document through
		// `commitPmDoc`, with no editor and so no seed: their own `children` list,
		// stamped like the seed's. The seed must lose that tie every time, or a
		// device that merely opened the note discards the capture.
		for (let round = 0; round < ROUNDS; round++) {
			const a = new LoroDoc();
			const captured = S.node('doc', null, [
				S.node('paragraph', null, [S.text('Captured')]),
			]);
			commitPmDoc(crdtBindingFromDoc(a), captured, new LoroPmMapping());
			const b = createPeer(new LoroDoc());
			const server = new LoroDoc();

			if (round % 2 === 0) {
				sync(b.doc, server);
				sync(a, server);
			} else {
				sync(a, server);
				sync(b.doc, server);
			}
			sync(server, a);
			sync(server, b.doc);

			expect(pmDocFromLoro(S, server).textContent).toBe('Captured');
			expect(b.pm_doc.textContent).toBe('Captured');
		}
	});

	/**
	 * The seed's exact bytes, pinned.
	 *
	 * Every device that seeds must produce these same bytes for the same schema,
	 * or two seeds stop being one. If this fails, the seed's operations changed —
	 * `write.ts`, the Loro version, or `SEED_TAG`. The peer id is hashed from
	 * these bytes, so the new seed lands under a new peer and nothing is
	 * corrupted; but while two builds are live together (a deploy, a stale
	 * tab), a device on each seeds under its own peer and the two meet as the
	 * old last-writer-wins race: an offline writer's text on one build can be
	 * hidden by a seed from the other. Update the literal only knowing that.
	 */
	it('produces exactly these bytes for the test schema', () => {
		const bytes = seedUpdate(S);
		expect(bytes).not.toBeNull();
		const hex = Array.from(bytes ?? [], (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('');
		expect(hex).toBe(
			'6c6f726f000000000000000000000000b881171900049201000600060110017dbb6f460000000001010000000000050100000100150404010000080400010002040000000404000000082a086e6f64654e616d65086368696c6472656e0a6174747269627574657308626c6f636b5f696403646f63001801040704000402030002070b000201000402020c0b020c0100190503646f630901070109000509706172616772617068090000',
		);
	});

	it('builds byte-identical seeds from two separately constructed but equal schemas', () => {
		// Not the cache: two `Schema` instances are two cache entries, so each
		// seed is built from scratch, as on two devices.
		const one = new Schema(S.spec);
		const two = new Schema(S.spec);
		expect(one).not.toBe(two);
		const a = seedUpdate(one);
		const b = seedUpdate(two);
		expect(a).not.toBeNull();
		expect(a).toEqual(b);
		expect(a).toEqual(seedUpdate(S));
	});

	it('writes the same operations on every device, so two seeds are one', () => {
		const a = createPeer(new LoroDoc());
		const b = createPeer(new LoroDoc());
		// The harness editor starts from the schema's own empty document, so
		// nothing is reconciled on top and each device holds the seed alone.
		expect(a.doc.oplogVersion().toJSON()).toEqual(b.doc.oplogVersion().toJSON());
		expect(seedUpdate(S)).toEqual(seedUpdate(S));

		const before = a.doc.oplogVersion().toJSON();
		sync(b.doc, a.doc);
		expect(a.doc.oplogVersion().toJSON()).toEqual(before);
	});

	it('reconciles the editor’s own document on top of the seed', () => {
		// An editor's empty document is not the schema's: `@delightstack/editor`
		// mints a block id while it parses, so each device's first paragraph
		// carries its own. The seed leaves that out, and the id lands in the
		// seeded paragraph as an attribute.
		function minted(block_id: string, peer: bigint): { doc: LoroDoc; host: TestHost } {
			const doc = new LoroDoc();
			doc.setPeerId(peer);
			const state = EditorState.create({
				doc: S.node('doc', null, [S.node('paragraph', { block_id })]),
				plugins: loroPlugins({ crdt: crdtBindingFromDoc(doc), merge_interval_ms: 0 }),
			});
			const host = new TestHost(state);
			loroSyncKey.getState(state)?.binding.attach(host);
			return { doc, host };
		}

		// Both orders of the two peer ids and both orders of arrival, so every
		// outcome of a last-writer-wins tie is exercised every run rather than by
		// chance. Device-sized ids, above 2^32 like Loro's own.
		const LOW = 0x1000_0000_0001n;
		const HIGH = 0x7000_0000_0001n;
		for (const [peer_a, peer_b] of [
			[LOW, HIGH],
			[HIGH, LOW],
		]) {
			for (const a_first of [true, false]) {
				const a = minted('from_a', peer_a);
				expect(pmDocFromLoro(S, a.doc).child(0).attrs.block_id).toBe('from_a');
				a.host.dispatch(a.host.state.tr.insertText('typed on A', 1));

				const b = minted('from_b', peer_b);
				const server = new LoroDoc();
				if (a_first) {
					sync(a.doc, server);
					sync(b.doc, server);
				} else {
					sync(b.doc, server);
					sync(a.doc, server);
				}
				sync(server, a.doc);
				sync(server, b.doc);

				// One paragraph, not two, with A's text: both ids were written into
				// the one seeded block, and the larger peer's won, as an attribute's
				// value does.
				const merged = pmDocFromLoro(S, server);
				expect(merged.childCount).toBe(1);
				expect(merged.textContent).toBe('typed on A');
				expect(merged.child(0).attrs.block_id).toBe(
					peer_a > peer_b ? 'from_a' : 'from_b',
				);
				expect(a.host.state.doc.toJSON()).toEqual(merged.toJSON());
				expect(b.host.state.doc.toJSON()).toEqual(merged.toJSON());
			}
		}
	});

	/**
	 * Not fixed, and pinned so `04`'s account of it stays true: a document whose
	 * root was written before the seed existed, by the old binding, under a
	 * device's random peer. A device that opens it with nothing cached, offline,
	 * seeds on the bootstrap timeout and types into the seed. When the two meet
	 * the old root's list wins the root's `children` key — the seed is built to
	 * lose ties, so that content already there always wins — and the typing is
	 * hidden. It used to be a coin flip; now it is every time.
	 */
	it('loses typing done on a seed when it meets a root written before seeding existed', () => {
		for (let round = 0; round < ROUNDS; round++) {
			// The old binding's first write: the editor's own empty document, under
			// the device's random peer, and then a sentence typed into it.
			const old = new LoroDoc();
			commitPmDoc(
				crdtBindingFromDoc(old),
				S.node('doc', null, [S.node('paragraph', { block_id: 'old_block' })]),
				new LoroPmMapping(),
			);
			commitPmDoc(
				crdtBindingFromDoc(old),
				S.node('doc', null, [
					S.node('paragraph', { block_id: 'old_block' }, [S.text('Already there')]),
				]),
				new LoroPmMapping(),
			);

			const x = writer('Typed offline');
			const server = new LoroDoc();
			sync(old, server);
			sync(x.doc, server);
			sync(server, x.doc);

			expect(pmDocFromLoro(S, server).textContent).toBe('Already there');
			expect(x.pm_doc.textContent).toBe('Already there');
		}
	});

	it('is never undone: undoing everything typed leaves the seeded root', () => {
		const a = writer('typed');
		expect(undo(a.host.state, (tr) => a.host.dispatch(tr))).toBe(true);
		expect(a.pm_doc.textContent).toBe('');
		expect(a.doc.getMap(ROOT_KEY).keys().length).toBeGreaterThan(0);
	});
});

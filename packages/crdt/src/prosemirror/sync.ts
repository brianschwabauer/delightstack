/**
 * The binding itself: a `LoroDoc` and an `EditorState`, kept equal.
 *
 * Two directions, each with one rule that took a spike to learn.
 *
 * **ProseMirror → Loro** happens in `appendTransaction`, and is a
 * reconciliation (`write.ts`), not a rewrite. Every write is stamped with the
 * `PM_ORIGIN` commit origin, which is the only thing that distinguishes "this
 * editor already knows" from "this editor must be told" — `event.by === 'local'`
 * does not, because an undo, a restore, and any `handle.transact()` from app
 * code are all local and all have to reach the editor.
 *
 * **Loro → ProseMirror** rebuilds the projection (reusing every untouched
 * subtree by reference), diffs it into the **minimal** set of steps
 * (`diff.ts`), and restores the caret from an anchor minted *before* the
 * import (`cursor.ts`) — in the same transaction, not a `setTimeout` later.
 */

import { DelightError } from '@delightstack/utilities';
import type { Node as PmNode, Schema } from 'prosemirror-model';
import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state';
import type { Transaction } from 'prosemirror-state';
import type { ContainerID, LoroDoc, LoroEventBatch } from 'loro-crdt';
import { LoroDoc as ScratchDoc } from '../loro.client.js';
import type { Actor } from '../types.js';
import {
	LoroPmMapping,
	PM_INIT_ORIGIN,
	PM_ORIGIN,
	PM_STRUCTURE_ORIGIN,
	ROOT_KEY,
	type CrdtBinding,
} from './types.js';
import { containerIdOf, kindOf, pmDocFromLoro, type LoroNodeMap } from './convert.js';
import { configureTextStyle, createScaffolding, writePmDocToLoro } from './write.js';
import { applyPmDiff } from './diff.js';
import { caretAnchorAt, resolveCaretAnchor, type CaretAnchor } from './cursor.js';

/**
 * The editor surface the binding drives.
 *
 * An `EditorView` satisfies it as-is. It is an interface rather than the view
 * itself so the binding can be exercised — and reasoned about — without a DOM,
 * which is what the convergence tests do.
 */
export interface PmHost {
	readonly state: EditorState;
	dispatch(tr: Transaction): void;
	readonly isDestroyed?: boolean;
}

export interface LoroSyncOptions {
	/** The open document. A `CrdtHandle` from `/client` satisfies this. */
	crdt: CrdtBinding;
	/** Recorded on updates this editor produces. Defaults to the client's. */
	actor?: Actor;
}

export interface LoroSyncState {
	binding: LoroPmBinding;
}

/** Meta set on every transaction the binding dispatches for a remote change. */
export interface LoroSyncMeta {
	remote: true;
}

export const loroSyncKey = new PluginKey<LoroSyncState>('delight_loro_sync');

/**
 * Drive a `LoroDoc` from a bare document, with no client, transport or
 * persistence behind it.
 *
 * For a Durable Object deriving a `pm_doc`, and for tests. In an app, pass the
 * `CrdtHandle` — it is what makes an edit durable and sent.
 */
export function crdtBindingFromDoc(doc: LoroDoc): CrdtBinding {
	return {
		doc,
		transact(fn: (doc: LoroDoc) => void): void {
			fn(doc);
			doc.commit();
		},
		subscribe(fn: (event: LoroEventBatch) => void): () => void {
			return doc.subscribe(fn);
		},
	};
}

/**
 * Write a `pm_doc` into a document as at most three commits.
 *
 * Almost always one: the second and third only happen when a node is missing a
 * container the encoding needs, which is the first character typed into an
 * empty block and nothing else. When that does happen the containers are
 * created under {@link PM_STRUCTURE_ORIGIN}, which the undo manager excludes —
 * see `createScaffolding` for the data loss that prevents.
 */
export function commitPmDoc(
	crdt: CrdtBinding,
	pm_doc: PmNode,
	mapping: LoroPmMapping,
	opts: {
		actor?: Actor;
		/**
		 * Omit to have the binding **project the result back into the editor** —
		 * which is what a restore wants, and what any write the editor did not
		 * itself originate wants. Pass `PM_ORIGIN` for a write that came *from*
		 * the editor, so it is not echoed back.
		 */
		origin?: string;
	} = {},
): void {
	const origin = opts.origin;
	const write_opts = opts.actor === undefined ? undefined : { actor: opts.actor };
	const deferred = new Map<ContainerID, PmNode>();

	crdt.transact((doc) => {
		if (origin !== undefined) doc.setNextCommitOrigin(origin);
		writePmDocToLoro(doc, pm_doc, mapping, deferred);
	}, write_opts);
	if (deferred.size === 0) return;

	crdt.transact((doc) => {
		doc.setNextCommitOrigin(PM_STRUCTURE_ORIGIN);
		createScaffolding(doc, deferred);
	}, write_opts);
	// No deferral sink this time: the containers exist now, and anything still
	// missing is created inline rather than postponed a second time.
	crdt.transact((doc) => {
		if (origin !== undefined) doc.setNextCommitOrigin(origin);
		writePmDocToLoro(doc, pm_doc, mapping);
	}, write_opts);
}

/**
 * Mixed into the hash that names the seed's peer. Bump it only to force every
 * seed onto a new peer; a change to the operations moves the peer by itself.
 */
const SEED_TAG = 'delight:pm:seed:v1';

/**
 * The peer the seed is first built under, to be measured. Fixed, so the
 * measurement is a function of the operations alone.
 */
const PROVISIONAL_SEED_PEER = 1n;

/** One seed per schema: building it costs two scratch `LoroDoc`s. */
const SEEDS = new WeakMap<Schema, Uint8Array | null>();

/**
 * An FNV-1a hash of {@link SEED_TAG} and the seed's own encoded operations,
 * kept to its low 32 bits, as a Loro peer id.
 *
 * **Named by what it writes, not by what it was asked to write.** Loro treats a
 * change it already holds under the same (peer, counter) as known and drops
 * the second copy. A peer derived from the input — the empty document — would
 * let two builds whose writer encodes that same document differently put two
 * different operations under one id, and devices on the two builds would
 * diverge without a word. Hashed from the operations, different operations
 * are always a different peer: the two seeds are then merely concurrent, which
 * is the old last-writer-wins race, never a silent split.
 *
 * **Small on purpose: a seed must lose every tie.** A whole-document write
 * outside an editor — a quick capture, a template — onto a root this device
 * never seeded creates its own `children` list, and if the other device only
 * opened the note, all it holds there is the seed. Both lists were made by a
 * first write into an empty document, so they carry the same Lamport stamp and
 * Loro settles the key on the peer id, larger wins. Loro draws a device's peer
 * id from all 64 bits, so below 2^32 the seed loses to a real write about
 * every time (the odds against are one in four billion per device), and the
 * capture survives the other device having opened the note. Two real writes
 * still settle between themselves as before.
 *
 * Two different seeds colliding in 32 bits would put two contents under one
 * id; the odds are one in four billion per pair.
 */
function seedPeerId(operations: Uint8Array): bigint {
	const MASK = (1n << 64n) - 1n;
	const PRIME = 0x100000001b3n;
	let hash = 0xcbf29ce484222325n;
	const step = (byte: number) => {
		hash ^= BigInt(byte);
		hash = (hash * PRIME) & MASK;
	};
	for (const byte of new TextEncoder().encode(`${SEED_TAG}\n`)) step(byte);
	for (const byte of operations) step(byte);
	const peer = hash & ((1n << 32n) - 1n);
	// The provisional peer is spoken for.
	return peer === PROVISIONAL_SEED_PEER ? PROVISIONAL_SEED_PEER + 1n : peer;
}

/** The writer's operations for `empty`, under `peer`, as one exported update. */
function buildSeed(empty: PmNode, peer: bigint): Uint8Array {
	const doc = new ScratchDoc();
	doc.setPeerId(peer);
	writePmDocToLoro(doc, empty);
	doc.commit();
	return doc.export({ mode: 'update' });
}

/**
 * The operations that seed an empty document, identical on every device.
 *
 * **Why the seed cannot be each device's own write.** Seeding creates the
 * root's `children` list, a container at a map key, and Loro settles a map key
 * last-writer-wins. Two devices that each seed the same empty document before
 * either has seen the other — one wrote a new note offline, the other opened
 * it before that note's body reached the server — create two lists at one key,
 * and the merge keeps one of them. Everything written under the other is gone,
 * on both devices and on the server: about half the time, all of it.
 *
 * So the seed is built from the schema's empty document, never from an
 * editor's (an editor's blocks carry freshly minted ids), and the caller
 * imports it. It is built twice: once under a fixed provisional peer, to
 * measure the operations, and again under a peer hashed from those bytes (see
 * `seedPeerId`). Two devices whose builds produce the same operations — the
 * same `write.ts` output for the same empty document, encoded the same way by
 * the same Loro — therefore build identical changes under identical ids, Loro
 * keeps one copy, and whatever each device writes afterwards lands inside the
 * one list. Builds that produce different operations seed under different
 * peers, and meet as the last-writer-wins race this replaced.
 *
 * `null` when the schema cannot build an empty document; the caller then seeds
 * from the editor as before.
 */
export function seedUpdate(schema: Schema): Uint8Array | null {
	const cached = SEEDS.get(schema);
	if (cached !== undefined) return cached;
	const empty = schema.topNodeType.createAndFill();
	const seed = empty
		? buildSeed(empty, seedPeerId(buildSeed(empty, PROVISIONAL_SEED_PEER)))
		: null;
	SEEDS.set(schema, seed);
	return seed;
}

interface CaretState {
	anchor: CaretAnchor | null;
	head: CaretAnchor | null;
	collapsed: boolean;
}

export class LoroPmBinding {
	readonly crdt: CrdtBinding;
	readonly schema: Schema;
	readonly mapping = new LoroPmMapping();

	#actor?: Actor;
	#host: PmHost | null = null;
	#unsubscribe: (() => void) | null = null;
	#writing = false;
	#caret: CaretState = { anchor: null, head: null, collapsed: true };

	constructor(options: { crdt: CrdtBinding; schema: Schema; actor?: Actor }) {
		this.crdt = options.crdt;
		this.schema = options.schema;
		this.#actor = options.actor;
	}

	get attached(): boolean {
		return this.#host !== null;
	}

	/**
	 * True while the Loro document is checked out to an old version.
	 *
	 * Time travel is a read: nothing may be typed into a detached document,
	 * because the ops would be written at a point history has already moved past.
	 * Getting back is `checkoutToLatest()`, and getting the old version *back*
	 * into the document is a restore, which writes forward.
	 */
	get detached(): boolean {
		return this.crdt.doc.isDetached();
	}

	/**
	 * Take over a host, seeding whichever side is empty.
	 *
	 * **Await `handle.ready()` first.** `transact()` throws `bootstrap_pending`
	 * while a document is still opening, and seeding an empty CRDT from an empty
	 * editor before the first sync is exactly the failure the bootstrap gate
	 * exists to prevent.
	 *
	 * An empty document is seeded with {@link seedUpdate}, the same operations
	 * on every device, and the editor's own document is reconciled on top.
	 */
	attach(host: PmHost): () => void {
		if (this.#host)
			throw new DelightError({
				message: 'This document is already bound to an editor.',
				status: 409,
				code: 'pm_already_attached',
			});
		this.#host = host;
		configureTextStyle(this.crdt.doc, this.schema);

		const root = this.crdt.doc.getMap(ROOT_KEY) as LoroNodeMap;
		const empty = root.keys().length === 0;
		// Before the subscription, so the import is not projected over the
		// editor's own document: the write below is what reconciles the two.
		if (empty) {
			const seed = seedUpdate(this.schema);
			if (seed) {
				this.crdt.transact(
					(doc) => {
						doc.import(seed);
					},
					this.#actor === undefined ? undefined : { actor: this.#actor },
				);
			}
		}
		this.#unsubscribe = this.crdt.subscribe((event) => this.#onLoroEvent(event));

		if (empty) this.writeFromPm(host.state.doc, PM_INIT_ORIGIN);
		else this.projectToPm();
		this.captureCaret(host.state);

		return () => this.detach();
	}

	detach(): void {
		this.#unsubscribe?.();
		this.#unsubscribe = null;
		this.#host = null;
	}

	/** Reconcile the CRDT with a locally-edited `pm_doc`. */
	writeFromPm(pm_doc: PmNode, origin: string = PM_ORIGIN): void {
		if (this.#writing) return;
		this.#writing = true;
		try {
			commitPmDoc(this.crdt, pm_doc, this.mapping, { actor: this.#actor, origin });
		} finally {
			this.#writing = false;
		}
	}

	/**
	 * Mint the caret anchors for the current selection.
	 *
	 * Called on every transaction. That cadence is the point: the anchor must
	 * always be older than the next remote import, and the editor is
	 * single-threaded, so "taken while handling a transaction" guarantees it.
	 */
	captureCaret(state: EditorState): void {
		const { anchor, head } = state.selection;
		const anchor_ref = caretAnchorAt(this.crdt.doc, state.doc, anchor, this.mapping);
		this.#caret = {
			anchor: anchor_ref,
			head:
				head === anchor
					? anchor_ref
					: caretAnchorAt(this.crdt.doc, state.doc, head, this.mapping),
			collapsed: head === anchor,
		};
	}

	/** Project the current CRDT state into the host, minimally. */
	projectToPm(): void {
		const host = this.#host;
		if (!host || host.isDestroyed) return;
		const next = pmDocFromLoro(this.schema, this.crdt.doc, this.mapping);
		const tr = host.state.tr;
		applyPmDiff(tr, host.state.doc, next);
		if (!tr.docChanged) return;
		tr.setMeta(loroSyncKey, { remote: true } satisfies LoroSyncMeta);
		tr.setMeta('addToHistory', false);
		this.#restoreCaret(tr, next);
		host.dispatch(tr);
	}

	/**
	 * `projected` is the document `pmDocFromLoro` just built, not `tr.doc`.
	 *
	 * They are equal in content — that is what the diff guarantees — but only the
	 * projected one holds the *same node objects* the mapping points at.
	 * ProseMirror mints a fresh parent for every node a step touches, so looking
	 * the caret's block up in `tr.doc` by identity fails for exactly the commonest
	 * case: a peer typing inside the paragraph the caret is in.
	 */
	#restoreCaret(tr: Transaction, projected: PmNode): void {
		const { anchor, head, collapsed } = this.#caret;
		if (!anchor) return;
		const resolved_anchor = resolveCaretAnchor(
			this.crdt.doc,
			projected,
			anchor,
			this.mapping,
		);
		if (!resolved_anchor) return;
		const resolved_head = collapsed
			? resolved_anchor
			: head && resolveCaretAnchor(this.crdt.doc, projected, head, this.mapping);

		// Loro hands back a rebased cursor when the character an anchor named was
		// deleted. Keeping it is what stops the caret drifting a second time.
		if (resolved_anchor.cursor) anchor.cursor = resolved_anchor.cursor;
		if (!collapsed && head && resolved_head && resolved_head.cursor) {
			head.cursor = resolved_head.cursor;
		}

		const size = tr.doc.content.size;
		const anchor_pos = Math.min(Math.max(resolved_anchor.position, 0), size);
		const head_pos = Math.min(
			Math.max(resolved_head ? resolved_head.position : anchor_pos, 0),
			size,
		);
		try {
			tr.setSelection(
				TextSelection.between(tr.doc.resolve(anchor_pos), tr.doc.resolve(head_pos)),
			);
		} catch {
			// The block the caret was in no longer exists. ProseMirror's own step
			// mapping already moved the selection somewhere valid; leave it there.
		}
	}

	#onLoroEvent(event: LoroEventBatch): void {
		if (event.by === 'local' && event.origin?.startsWith(PM_ORIGIN)) return;
		for (const inner of event.events) this.#invalidate(inner.target);
		this.projectToPm();
	}

	/** Forget the changed container and every ancestor that contains it. */
	#invalidate(container_id: ContainerID): void {
		this.mapping.invalidate(container_id);
		let container = this.crdt.doc.getContainerById(container_id);
		while (container) {
			const parent: unknown = container.parent();
			if (!parent || kindOf(parent) === null) break;
			this.mapping.invalidate(containerIdOf(parent as object));
			container = parent as typeof container;
		}
	}
}

/**
 * The sync plugin.
 *
 * Install it **before** {@link loroUndo}, which reads this plugin's state to
 * find the document. `loroPlugins()` does that for you.
 */
export function loroSync(options: LoroSyncOptions): Plugin<LoroSyncState> {
	return new Plugin<LoroSyncState>({
		key: loroSyncKey,
		state: {
			init: (_config, state) => ({
				binding: new LoroPmBinding({
					crdt: options.crdt,
					schema: state.schema,
					actor: options.actor,
				}),
			}),
			apply: (_tr, value) => value,
		},
		props: {
			editable: (state) => !loroSyncKey.getState(state)?.binding.detached,
		},
		appendTransaction: (transactions, _old_state, new_state) => {
			const binding = loroSyncKey.getState(new_state)?.binding;
			if (!binding?.attached) return null;
			// A batch is "local" unless every document change in it came from the
			// binding itself. An id-stamping or normalising plugin that appends to
			// a remote transaction is a local change and must be written through.
			const local = transactions.some((tr) => tr.docChanged && !tr.getMeta(loroSyncKey));
			if (local) binding.writeFromPm(new_state.doc);
			binding.captureCaret(new_state);
			return null;
		},
		view: (view) => {
			const binding = loroSyncKey.getState(view.state)?.binding;
			if (!binding) return {};
			const detach = binding.attach(view);
			return { destroy: detach };
		},
	});
}

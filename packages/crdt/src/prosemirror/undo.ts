/**
 * Undo, scoped to the local peer.
 *
 * `prosemirror-history` is wrong for a collaborative document and wrong in a
 * way that is easy to miss: its stack is a list of *steps applied to this
 * editor*, so a remote peer's paragraph and an agent's rewrite are both on it.
 * `Cmd+Z` then deletes someone else's work. This is the bug `06-editor.md`
 * calls out by name.
 *
 * Loro's `UndoManager` is bound to one peer id and cannot revert another peer's
 * changes — it rebases its stack over them instead. So when a CRDT is bound,
 * the editor must not install its own history plugin; `@delightstack/editor`
 * exposes the `history` option as exactly that seam.
 */

import { DelightError } from '@delightstack/utilities';
import { Plugin, PluginKey, type Command, type EditorState } from 'prosemirror-state';
import { UndoManager, type LoroDoc } from '../loro.client.js';
import { PM_INIT_ORIGIN, PM_STRUCTURE_ORIGIN } from './types.js';
import { loroSyncKey } from './sync.js';

/** Undo steps closer together than this merge into one. Loro's own default. */
export const DEFAULT_UNDO_MERGE_INTERVAL_MS = 1_000;

/** How many undo steps are retained. Loro's own default. */
export const DEFAULT_MAX_UNDO_STEPS = 100;

export interface LoroUndoOptions {
	merge_interval_ms?: number;
	max_steps?: number;
}

export interface LoroUndoState {
	/**
	 * The live manager, or `null` while it is released: every view of the state
	 * has been destroyed and none has been built since. Building a view over the
	 * state again makes a new one, with an empty stack.
	 */
	readonly manager: UndoManager | null;
}

export const loroUndoKey = new PluginKey<LoroUndoState>('delight_loro_undo');

/**
 * The manager, and how many views are holding it.
 *
 * It is a wasm object, so something has to free it, and the only teardown
 * ProseMirror offers is a plugin view's `destroy`. But the manager lives in
 * the plugin's *state*, and a state outlives its views: ProseMirror destroys
 * and rebuilds every plugin view on a reconfigure, and `@delightstack/editor`
 * keeps its state across `unmount()` and `mount()` and goes on applying
 * transactions in between. Each of those reads `canUndo(state)`, and a manager
 * freed under a state still in use answers `null pointer passed to rust`.
 *
 * So the views are counted, and a manager that a view has held is freed only
 * once the count has stayed at zero until the microtasks queued with the last
 * `destroy` have run — long enough for a reconfigure or an unmount-then-mount
 * to have built the next view. A view built after that makes a new manager.
 *
 * Only a `destroy` frees it. A state that never gets a view keeps its manager,
 * subscribed to the document, until the manager object is garbage collected:
 * loro-crdt registers every `UndoManager` it constructs with a
 * `FinalizationRegistry` that frees the wasm side, where the runtime has one.
 * Tying the manager to the binding's attach and detach instead would close
 * that gap.
 */
class UndoLifetime implements LoroUndoState {
	readonly #doc: LoroDoc;
	readonly #options: LoroUndoOptions;
	#manager: UndoManager | null;
	#views = 0;

	constructor(doc: LoroDoc, options: LoroUndoOptions) {
		this.#doc = doc;
		this.#options = options;
		// Made now rather than with the first view: an editor answers `can_undo`
		// and runs commands before it is mounted, and a binding attached to a
		// bare `PmHost` writes edits into the document with no plugin view at
		// all, which this manager must record.
		this.#manager = this.#create();
	}

	get manager(): UndoManager | null {
		return this.#manager;
	}

	/** A view has been built over the state. */
	hold(): void {
		this.#views++;
		this.#manager ??= this.#create();
	}

	/** A view of the state has been destroyed. */
	release(): void {
		this.#views--;
		queueMicrotask(() => {
			if (this.#views > 0 || !this.#manager) return;
			this.#manager.free();
			this.#manager = null;
		});
	}

	#create(): UndoManager {
		return new UndoManager(this.#doc, {
			mergeInterval: this.#options.merge_interval_ms ?? DEFAULT_UNDO_MERGE_INTERVAL_MS,
			maxUndoSteps: this.#options.max_steps ?? DEFAULT_MAX_UNDO_STEPS,
			// Neither of these is an edit anybody made, and both create
			// containers. Undoing a container's creation deletes it, and a
			// deleted container takes every concurrent edit inside it —
			// which is how a peer's paragraph disappears when you press
			// Cmd+Z. See `createScaffolding` in `write.ts`.
			excludeOriginPrefixes: [PM_INIT_ORIGIN, PM_STRUCTURE_ORIGIN],
		});
	}
}

/**
 * The undo plugin. Must be installed **after** {@link loroSync}, whose state it
 * reads to find the document — `loroPlugins()` does that ordering for you.
 */
export function loroUndo(options: LoroUndoOptions = {}): Plugin<LoroUndoState> {
	return new Plugin<LoroUndoState>({
		key: loroUndoKey,
		state: {
			init: (_config, state) => {
				const sync = loroSyncKey.getState(state);
				if (!sync) {
					throw new DelightError({
						message: 'Undo needs the Loro sync plugin.',
						status: 500,
						code: 'pm_sync_plugin_missing',
						detail: 'Install loroSync() before loroUndo(), or use loroPlugins().',
					});
				}
				return new UndoLifetime(sync.binding.crdt.doc, options);
			},
			apply: (_tr, value) => value,
		},
		view: (view) => {
			// The state's own object, which every state applied from it shares —
			// not whatever `view.state` holds by the time this view is destroyed.
			const lifetime = loroUndoKey.getState(view.state);
			if (!(lifetime instanceof UndoLifetime)) return {};
			lifetime.hold();
			return { destroy: () => lifetime.release() };
		},
	});
}

function step(state: EditorState, kind: 'undo' | 'redo', dispatch: boolean): boolean {
	const manager = loroUndoKey.getState(state)?.manager;
	const sync_state = loroSyncKey.getState(state);
	if (!manager || !sync_state) return false;
	const available = kind === 'undo' ? manager.canUndo() : manager.canRedo();
	if (!available) return false;
	if (!dispatch) return true;
	// Through `transact()`, not straight at the document: the resulting ops have
	// to be persisted and sent like any other edit. The editor learns about them
	// the same way it learns about a remote change — through the Loro event.
	sync_state.binding.crdt.transact(() => {
		if (kind === 'undo') manager.undo();
		else manager.redo();
	});
	return true;
}

/** ProseMirror command: undo this peer's last edit. */
export const undo: Command = (state, dispatch) =>
	step(state, 'undo', dispatch !== undefined);

/** ProseMirror command: redo this peer's last undone edit. */
export const redo: Command = (state, dispatch) =>
	step(state, 'redo', dispatch !== undefined);

/** Whether there is a local edit to undo. `false` while no view holds the state. */
export function canUndo(state: EditorState): boolean {
	return loroUndoKey.getState(state)?.manager?.canUndo() ?? false;
}

/** Whether there is an undone edit to redo. `false` while no view holds the state. */
export function canRedo(state: EditorState): boolean {
	return loroUndoKey.getState(state)?.manager?.canRedo() ?? false;
}

/**
 * The bindings `prosemirror-history` would have owned.
 *
 * Pass to `keymap()` from `prosemirror-keymap`; this package does not depend on
 * it, so the object is plain.
 */
export const loroUndoKeymap: Record<string, Command> = {
	'Mod-z': undo,
	'Mod-y': redo,
	'Mod-Shift-z': redo,
};

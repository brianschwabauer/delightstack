/**
 * How long the undo plugin's `UndoManager` lives.
 *
 * The manager is a wasm object in the plugin's *state*, and the state outlives
 * any one view of it. `@delightstack/editor`'s `Editor` keeps its state across
 * `unmount()` and `mount()`, and keeps applying transactions and reconfiguring
 * while it has no view at all; its `<Editor>` component unmounts and mounts the
 * same editor in one go whenever its attachment re-runs. Every one of those
 * reads `canUndo(state)`, and a manager freed under a live state answers with
 * `null pointer passed to rust` — which, thrown from inside a Svelte flush,
 * took the whole page's next note down with it in DelightWrite.
 */

import { describe, expect, it } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { LoroDoc } from '../loro.client.js';
import {
	canRedo,
	canUndo,
	crdtBindingFromDoc,
	loroPlugins,
	loroUndoKey,
	undo,
} from '../prosemirror/index.js';
import { TEST_SCHEMA } from './pm_harness.js';

type PluginView = {
	update?: (view: EditorView, prev: EditorState) => void;
	destroy?: () => void;
};

/**
 * What `EditorView` does with plugin views, minus the DOM: built in the
 * constructor, destroyed on `destroy()`, and rebuilt when the plugin list
 * changes. The same shape `prosemirror.test.ts` uses.
 */
class ViewHost {
	state: EditorState;
	isDestroyed = false;
	#views: PluginView[] = [];

	constructor(state: EditorState) {
		this.state = state;
		this.#build();
	}

	dispatch(tr: Transaction): void {
		this.updateState(this.state.apply(tr));
	}

	/** `EditorView.updateState`: same plugins update their views, new ones rebuild them. */
	updateState(state: EditorState): void {
		const prev = this.state;
		this.state = state;
		if (prev.plugins !== state.plugins) {
			for (const view of this.#views.splice(0)) view.destroy?.();
			this.#build();
			return;
		}
		for (const view of this.#views) view.update?.(this as unknown as EditorView, prev);
	}

	destroy(): void {
		for (const view of this.#views.splice(0)) view.destroy?.();
		this.isDestroyed = true;
	}

	#build(): void {
		for (const plugin of this.state.plugins) {
			const view = plugin.spec.view?.(this as unknown as EditorView);
			if (view) this.#views.push(view);
		}
	}
}

/** Let queued microtasks run. */
function settle() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function editorState() {
	return EditorState.create({
		schema: TEST_SCHEMA,
		plugins: loroPlugins({
			crdt: crdtBindingFromDoc(new LoroDoc()),
			merge_interval_ms: 0,
		}),
	});
}

describe('the undo manager outlives a view of its state', () => {
	it('survives the view being replaced by a new one in the same tick', async () => {
		// `Editor.unmount()` then `Editor.mount()`: the old view goes, a new view
		// over the very same state arrives before any microtask runs.
		const first = new ViewHost(editorState());
		first.dispatch(first.state.tr.insertText('alpha', 1));
		expect(canUndo(first.state)).toBe(true);

		first.destroy();
		const second = new ViewHost(first.state);
		await settle();

		expect(() => canUndo(second.state)).not.toThrow();
		expect(canUndo(second.state)).toBe(true);
		expect(undo(second.state, (tr) => second.dispatch(tr))).toBe(true);
		expect(second.state.doc.textContent).toBe('');
		expect(canRedo(second.state)).toBe(true);
		second.destroy();
		await settle();
	});

	it('can be asked about while no view holds the state', async () => {
		// `Editor.unmount()` (or `destroy()`) followed by anything that runs a
		// transaction or reconfigures — an effect's cleanup calling
		// `removePlugins`, say — reads `canUndo` with no view in sight.
		const host = new ViewHost(editorState());
		host.dispatch(host.state.tr.insertText('alpha', 1));
		host.destroy();
		await settle();

		expect(() => canUndo(host.state)).not.toThrow();
		expect(() => canRedo(host.state)).not.toThrow();
		expect(() => undo(host.state, () => {})).not.toThrow();
	});

	it('works again when a view is built over the state later', async () => {
		const host = new ViewHost(editorState());
		host.destroy();
		await settle();

		const again = new ViewHost(host.state);
		again.dispatch(again.state.tr.insertText('beta', 1));
		expect(canUndo(again.state)).toBe(true);
		expect(undo(again.state, (tr) => again.dispatch(tr))).toBe(true);
		expect(again.state.doc.textContent).toBe('');
		again.destroy();
		await settle();
	});

	it('moves to a fresh state set on the same view', async () => {
		// `EditorView.updateState` with a state made by `EditorState.create` over
		// the same plugins: a new plugin list, so the view rebuilds its plugin
		// views, and the new state brings its own manager. The old one goes.
		const host = new ViewHost(editorState());
		const old_manager = loroUndoKey.getState(host.state)?.manager;
		host.updateState(
			EditorState.create({ schema: TEST_SCHEMA, plugins: host.state.plugins }),
		);
		const new_manager = loroUndoKey.getState(host.state)?.manager;
		expect(new_manager).toBeTruthy();
		expect(new_manager).not.toBe(old_manager);
		await settle();

		expect(() => old_manager?.canUndo()).toThrow();
		host.dispatch(host.state.tr.insertText('gamma', 1));
		expect(canUndo(host.state)).toBe(true);

		host.destroy();
		await settle();
		expect(() => new_manager?.canUndo()).toThrow();
	});

	it('is still released once the last view is gone', async () => {
		const host = new ViewHost(editorState());
		const manager = loroUndoKey.getState(host.state)?.manager;
		expect(manager).toBeTruthy();
		host.destroy();
		await settle();
		expect(() => manager?.canUndo()).toThrow();
	});
});

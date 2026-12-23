import { mount, unmount } from 'svelte';
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView, NodeView, NodeViewConstructor } from 'prosemirror-view';
import type { BlockSpec } from '../../types/index.js';
import type { Editor } from '../editor.svelte.js';
import { BlockViewProps } from './block-props.svelte.js';
import BlockWrapper from '../../components/BlockWrapper.svelte';
import TodoItemView from '../../components/blocks/TodoItemView.svelte';

/**
 * Builds the ProseMirror `nodeViews` map from the editor's block specs.
 * Every spec with a Svelte `component` gets a bridge NodeView; specs without
 * one render statically through their schema `toDOM`.
 */
export function svelteNodeViews(editor: Editor): Record<string, NodeViewConstructor> {
	const views: Record<string, NodeViewConstructor> = {};
	for (const [name, spec] of editor.blocks) {
		if (!spec.component) continue;
		views[name] = (node, view, getPos) =>
			new SvelteNodeView(spec, editor, node, view, getPos);
	}
	// Base-schema todo items render the design system's Checkbox (animations
	// and all) instead of a CSS-drawn box. Registered here — not a BlockSpec —
	// because todo_item is part of the base schema, not a registered block.
	if (editor.schema.nodes.todo_item && !views.todo_item) {
		const spec = {
			name: 'todo_item',
			schema: {},
			component: TodoItemView,
			interactive: false,
			wrapper_tag: 'li',
		} as unknown as BlockSpec;
		views.todo_item = (node, view, getPos) =>
			new SvelteNodeView(spec, editor, node, view, getPos);
	}
	return views;
}

/**
 * NodeView ↔ Svelte 5 bridge. Fixes the prior-art pain of hand-rolled
 * imperative node views:
 * - the bridge owns the wrapper `dom` (never the component's root, so Svelte
 *   re-renders can't desync ProseMirror)
 * - `contentDOM` is built here, synchronously, for non-leaf nodes, and sits at
 *   the end of `dom` until the component's `content` attachment adopts it. It is
 *   in the document from the start because ProseMirror puts the caret in it right
 *   away: a browser ignores a selection in a detached element, so Enter in a
 *   to-do would leave the caret in the old item. Adopting moves the element,
 *   which drops a selection inside it, so that puts the selection back. No
 *   `flushSync`: ProseMirror builds node views from inside view updates, and
 *   those run inside Svelte effects (`<Editor>`'s mount attachment, every
 *   `suggest()` menu's `$effect`). A nested synchronous flush there re-enters
 *   the batch being processed, and in async mode the batch it starts next
 *   time-travels the outer batch's uncommitted writes away — the parent's
 *   props read their previous values mid-mount.
 * - node updates mutate ONE reactive props object; the component is never
 *   re-mounted
 * - everything outside `contentDOM` is opaque to ProseMirror
 *   (stopEvent/ignoreMutation), so component UI can't corrupt the document
 */
class SvelteNodeView implements NodeView {
	dom: HTMLElement;
	contentDOM: HTMLElement | undefined;

	#spec: BlockSpec;
	#props: BlockViewProps;
	#instance: Record<string, unknown>;

	constructor(
		spec: BlockSpec,
		editor: Editor,
		node: PMNode,
		view: EditorView,
		getPos: () => number | undefined,
	) {
		this.#spec = spec;
		this.dom = document.createElement(
			spec.wrapper_tag ?? (node.isInline ? 'span' : 'div'),
		);
		this.dom.classList.add('ds-block');
		this.dom.dataset.block = spec.name;

		this.#props = new BlockViewProps({
			editor,
			attrs: node.attrs,
			pos: getPos,
			content: (el) => {
				// Adopt the hole: the element ProseMirror already renders into
				// moves under the component's. Moving it again (a component that
				// re-renders its hole) is the same call.
				if (!this.contentDOM || this.contentDOM.parentElement === el) return;
				el.appendChild(this.contentDOM);
				restoreSelection(view, getPos());
			},
		});

		// ProseMirror reads `contentDOM` once, right after this constructor
		// returns, so it has to exist now — not when an attachment gets round to
		// running. A leaf has none; ProseMirror then treats the view as opaque.
		if (!node.isLeaf) {
			this.contentDOM = document.createElement(node.inlineContent ? 'span' : 'div');
			this.contentDOM.setAttribute('data-editor-content', '');
		}

		const interactive = spec.interactive === false ? false : (spec.interactive ?? {});
		// `mount` builds the template synchronously; only effects and
		// attachments wait for the batch, and nothing ProseMirror needs now is
		// in either.
		this.#instance =
			interactive === false
				? (mount(spec.component!, {
						target: this.dom,
						props: this.#props as never,
					}) as Record<string, unknown>)
				: (mount(BlockWrapper, {
						target: this.dom,
						props: { props: this.#props, spec, interactive },
					}) as Record<string, unknown>);
		if (this.contentDOM && !this.contentDOM.parentElement)
			this.dom.appendChild(this.contentDOM);
	}

	update(node: PMNode): boolean {
		if (node.type.name !== this.#spec.name) return false;
		this.#props.syncAttrs(node.attrs);
		return true;
	}

	selectNode(): void {
		this.#props.selected = true;
		this.dom.classList.add('selected');
	}

	deselectNode(): void {
		this.#props.selected = false;
		this.#props.settings_open = false;
		this.dom.classList.remove('selected');
	}

	stopEvent(event: Event): boolean {
		// Let ProseMirror handle events inside the editable content hole and
		// drag events (so block reordering works); everything else belongs to
		// the component's own UI.
		if (event.type.startsWith('drag')) return false;
		const target = event.target;
		if (!(target instanceof Node)) return true;
		return !this.contentDOM?.contains(target);
	}

	ignoreMutation(
		mutation: MutationRecord | { type: 'selection'; target: Node },
	): boolean {
		if (mutation.type === 'selection') {
			return !this.contentDOM?.contains(mutation.target);
		}
		return !this.contentDOM || !this.contentDOM.contains(mutation.target);
	}

	destroy(): void {
		unmount(this.#instance, { outro: false });
	}
}

/**
 * Puts the browser's selection back where ProseMirror's is, when that is inside
 * the node at `pos` whose content just moved. `focus()` is what re-reads the
 * selection from the state; the view has focus already, so nothing else changes.
 */
function restoreSelection(view: EditorView, pos: number | undefined): void {
	if (pos === undefined || view.isDestroyed || view.composing || !view.hasFocus()) return;
	const node = view.state.doc.nodeAt(pos);
	const { head } = view.state.selection;
	if (!node || head <= pos || head >= pos + node.nodeSize) return;
	view.focus();
}

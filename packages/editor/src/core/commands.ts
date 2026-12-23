import {
	chainCommands,
	exitCode,
	joinBackward,
	lift,
	liftEmptyBlock,
	selectNodeBackward,
	selectNodeForward,
	setBlockType,
	toggleMark,
	wrapIn,
} from 'prosemirror-commands';
import {
	liftListItem,
	sinkListItem,
	splitListItem,
	wrapInList,
} from 'prosemirror-schema-list';
import {
	NodeSelection,
	Selection,
	TextSelection,
	type Command,
	type Transaction,
} from 'prosemirror-state';
import { canJoin } from 'prosemirror-transform';
import { findScroller } from './plugins/drop.js';
import {
	Fragment,
	type Attrs,
	type Node as PMNode,
	type NodeType,
	type ResolvedPos,
	type Schema,
} from 'prosemirror-model';

/**
 * Schema-aware ProseMirror commands used by the keymap, input rules, and the
 * built-in EditorCommand registry entries. Pure `Command` functions with no
 * Svelte dependencies, unit-testable with `EditorState.apply` alone (only
 * `pageJump` needs the view, for coordinate math).
 */

/** Sets the selected blocks to `type`, or back to paragraph if already active. */
export function toggleBlockType(type: NodeType, attrs?: Attrs): Command {
	return (state, dispatch, view) => {
		const paragraph = state.schema.nodes.paragraph;
		if (isBlockActive(state.schema, type, attrs)(state)) {
			return setBlockType(paragraph)(state, dispatch, view);
		}
		return setBlockType(type, attrs)(state, dispatch, view);
	};
}

function isBlockActive(schema: Schema, type: NodeType, attrs?: Attrs) {
	return (state: Parameters<Command>[0]): boolean => {
		const { from, to } = state.selection;
		let active = false;
		state.doc.nodesBetween(from, to, (node) => {
			if (node.type !== type) return;
			if (
				attrs &&
				Object.entries(attrs).some(([key, value]) => node.attrs[key] !== value)
			)
				return;
			active = true;
		});
		return active;
	};
}

/** Wraps in / unwraps from a list type, converting between list types. */
export function toggleList(listType: NodeType, itemType: NodeType): Command {
	return (state, dispatch, view) => {
		const { $from, $to } = state.selection;
		const range = $from.blockRange($to);
		if (!range) return false;
		// Already in this list type → lift out
		const parentList = findParentList(state);
		if (parentList?.node.type === listType) {
			return liftListItem(itemType)(state, dispatch, view);
		}
		// In a different list type → retype the list and its items together.
		// One at a time can't work: a todo_item is invalid inside a
		// bullet_list and a list_item inside a todo_list, so whichever goes
		// first fails the content check.
		if (parentList) {
			const list = parentList.node;
			const items: PMNode[] = [];
			list.forEach((item) => {
				items.push(
					itemType.create(sharedAttrs(item, itemType), item.content, item.marks),
				);
			});
			if (!listType.validContent(Fragment.from(items))) return false;
			if (dispatch) {
				const retyped = listType.create(sharedAttrs(list, listType), items, list.marks);
				const tr = state.tr.replaceWith(
					parentList.pos,
					parentList.pos + list.nodeSize,
					retyped,
				);
				// Same sizes, so every position inside is unchanged — put the
				// selection back where it was rather than where mapping a
				// whole-node replace would push it
				tr.setSelection(Selection.fromJSON(tr.doc, state.selection.toJSON()));
				dispatch(tr.scrollIntoView());
			}
			return true;
		}
		return wrapInList(listType)(state, dispatch, view);
	};
}

/**
 * The attrs `node` has in common with `type` (`block_id` above all, so a
 * retyped list keeps its identity); the rest take `type`'s defaults.
 */
function sharedAttrs(node: PMNode, type: NodeType): Attrs {
	const attrs: Record<string, unknown> = {};
	for (const name of Object.keys(type.spec.attrs ?? {})) {
		if (name in node.attrs) attrs[name] = node.attrs[name];
	}
	return attrs;
}

function findParentList(state: Parameters<Command>[0]) {
	const { $from } = state.selection;
	for (let depth = $from.depth; depth > 0; depth--) {
		const node = $from.node(depth);
		if (
			node.type.spec.content?.includes('list_item') ||
			node.type.spec.content?.includes('todo_item')
		) {
			return { node, pos: $from.before(depth), depth };
		}
	}
	return null;
}

/** Toggles the `checked` attr of the todo_item containing the selection. */
export function toggleTodoChecked(): Command {
	return (state, dispatch) => {
		const { $from } = state.selection;
		for (let depth = $from.depth; depth > 0; depth--) {
			const node = $from.node(depth);
			if (node.type.name === 'todo_item') {
				dispatch?.(
					state.tr.setNodeMarkup($from.before(depth), null, {
						...node.attrs,
						checked: !node.attrs.checked,
					}),
				);
				return true;
			}
		}
		return false;
	};
}

/** Inserts a node (e.g. horizontal_rule, image) at the selection or `pos`. */
export function insertNode(type: NodeType, attrs?: Attrs, pos?: number): Command {
	return (state, dispatch) => {
		const node = type.createAndFill(attrs);
		if (!node) return false;
		if (!dispatch) return true;
		if (pos === undefined && type.isBlock) pos = afterTable(state.selection.$from);
		let tr;
		let insertedAt;
		if (pos === undefined) {
			tr = state.tr.replaceSelectionWith(node);
			insertedAt = insertedPos(tr, node) ?? tr.selection.from;
		} else {
			tr = state.tr.insert(pos, node);
			insertedAt = pos;
		}
		// Put the cursor on/inside the inserted node when we can find it
		const clamped = Math.max(0, Math.min(insertedAt, tr.doc.content.size));
		const $at = tr.doc.resolve(clamped);
		if ($at.nodeAfter?.type === type) {
			if (isFinished(node, attrs)) {
				tr = caretBelow(tr, clamped + node.nodeSize);
			} else if (node.isAtom && node.type.spec.selectable !== false) {
				tr = tr.setSelection(new NodeSelection($at));
			} else if (!node.isAtom) {
				tr = tr.setSelection(TextSelection.near(tr.doc.resolve(clamped + 1)));
			}
		}
		dispatch(tr.scrollIntoView());
		return true;
	};
}

/**
 * Where `node` ended up. A block inserted with the caret in a line of text lands
 * before, after or between the halves of that line, so the caret's old position
 * does not say.
 */
function insertedPos(tr: Transaction, node: PMNode): number | undefined {
	let found: number | undefined;
	tr.mapping.maps.at(-1)?.forEach((_old_start, _old_end, start, end) => {
		tr.doc.nodesBetween(start, end, (at, pos) => {
			if (at === node) found = pos;
			return found === undefined;
		});
	});
	return found;
}

/** Below the table `$pos` is in: a cell holds no blocks. */
function afterTable($pos: ResolvedPos): number | undefined {
	for (let depth = $pos.depth; depth > 0; depth -= 1) {
		if ($pos.node(depth).type.spec.tableRole === 'table') return $pos.after(depth);
	}
	return undefined;
}

/**
 * A block with no text and nothing left to fill in: a divider, or an image or a
 * video inserted with its address. Selecting one after inserting it only means
 * the next key typed replaces it. One inserted bare stays selected, so it can
 * ask for what it needs.
 */
function isFinished(node: PMNode, attrs?: Attrs): boolean {
	return (
		node.isBlock &&
		node.isLeaf &&
		(Object.keys(attrs ?? {}).length > 0 ||
			Object.keys(node.type.spec.attrs ?? {}).every((name) => name === 'block_id'))
	);
}

/**
 * Puts the caret in the block that starts at `pos`, adding a paragraph there
 * when that block holds no prose (or there is none).
 */
export function caretBelow(tr: Transaction, pos: number): Transaction {
	const $pos = tr.doc.resolve(pos);
	const next = $pos.nodeAfter;
	if (!next?.isTextblock || next.type.spec.code) {
		const paragraph = tr.doc.type.schema.nodes.paragraph;
		const index = $pos.index();
		if (!paragraph || !$pos.parent.canReplaceWith(index, index, paragraph)) {
			return tr.setSelection(Selection.near($pos));
		}
		tr.insert(pos, paragraph.create());
	}
	return tr.setSelection(TextSelection.create(tr.doc, pos + 1));
}

/**
 * The caret at the end of the document, on a fresh line when the document ends
 * in something a paragraph can't continue (a divider, code, a table, a quote).
 * What a click on the empty page below the last block means.
 */
export function caretAtEnd(): Command {
	return (state, dispatch) => {
		const last = state.doc.lastChild;
		const end = state.doc.content.size;
		if (!dispatch) return true;
		const tr =
			last?.isTextblock && !last.type.spec.code
				? state.tr.setSelection(TextSelection.create(state.doc, end - 1))
				: caretBelow(state.tr, end);
		dispatch(tr.scrollIntoView());
		return true;
	};
}

/**
 * Enter after ` ``` ` or ` ```ts ` turns the line into a code block. The typing
 * rule only fires on a space, and Enter is what most people press.
 */
export function openCodeFence(schema: Schema): Command {
	const { code_block, paragraph } = schema.nodes;
	return (state, dispatch) => {
		const { $from, empty } = state.selection;
		if (!code_block || !empty || $from.parent.type !== paragraph) return false;
		if ($from.parentOffset < $from.parent.content.size) return false;
		const match = /^(?:```|~~~)([^\s`]*)$/.exec($from.parent.textContent);
		if (!match) return false;
		const index = $from.index(-1);
		if (!$from.node(-1).canReplaceWith(index, index + 1, code_block)) return false;
		if (!dispatch) return true;
		const start = $from.start();
		dispatch(
			state.tr
				.delete(start, $from.end())
				.setBlockType(start, start, code_block, { language: match[1] })
				.scrollIntoView(),
		);
		return true;
	};
}

/** Enter on the second empty line at the end of a code block leaves the block. */
export const exitCodeOnEmptyLines: Command = (state, dispatch) => {
	const { $from, empty } = state.selection;
	const code = $from.parent;
	if (!empty || !code.type.spec.code || $from.parentOffset < code.content.size) {
		return false;
	}
	if (!code.textContent.endsWith('\n\n')) return false;
	if (!dispatch) return true;
	const tr = state.tr.delete($from.pos - 2, $from.pos);
	dispatch(caretBelow(tr, tr.mapping.map($from.after())).scrollIntoView());
	return true;
};

/** Arrow-down on the last line of a code block with nothing below it. */
export const exitCodeDown: Command = (state, dispatch) => {
	const { $from, empty } = state.selection;
	const code = $from.parent;
	if (!empty || !code.type.spec.code) return false;
	if (code.textContent.includes('\n', $from.parentOffset)) return false;
	const after = $from.after();
	if (state.doc.resolve(after).nodeAfter) return false;
	dispatch?.(caretBelow(state.tr, after).scrollIntoView());
	return true;
};

/**
 * Delete at the end of a list item pulls the next item's text up, in one press.
 * ProseMirror's own `joinForward` first makes the next item's paragraph a second
 * paragraph of this one.
 */
export const joinNextListItem: Command = (state, dispatch) => {
	const { $from, empty } = state.selection;
	if (!empty || !$from.parent.isTextblock || $from.depth < 3) return false;
	if ($from.parentOffset < $from.parent.content.size) return false;
	const item = $from.node(-1);
	const list = $from.node(-2);
	if (item.type.name !== 'list_item' && item.type.name !== 'todo_item') return false;
	if ($from.index(-1) < item.childCount - 1) return false;
	const next = list.maybeChild($from.index(-2) + 1);
	const first = next?.firstChild;
	if (!next || !first?.isTextblock) return false;
	if (!dispatch) return true;
	const next_start = $from.after(-1);
	const rest = next.content.cut(first.nodeSize);
	const tr = state.tr.delete(next_start, next_start + next.nodeSize);
	if (rest.size) tr.insert($from.after(), rest);
	if (first.content.size) tr.insert($from.pos, first.content);
	dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.pos)).scrollIntoView());
	return true;
};

/** Enter inside a list item: split it; in a checked todo item the new item is unchecked. */
export function splitListItemCommand(itemType: NodeType): Command {
	return splitListItem(itemType, { checked: false });
}

/** Wrapper containers a lone block can be unwrapped from, one line at a time */
function isWrapper(node: { type: NodeType }): boolean {
	const content = node.type.spec.content ?? '';
	return content.includes('block') && !content.includes('item');
}

/** A leaf/atom block (image, hr, embed) — deleting one should take two steps */
function isLeafBlock(node: PMNode): boolean {
	return node.isBlock && (node.isAtom || node.type.isLeaf) && !node.isText;
}

function findCutBefore($pos: ResolvedPos): ResolvedPos | null {
	for (let depth = $pos.depth - 1; depth >= 0; depth--) {
		if ($pos.index(depth) > 0) return $pos.doc.resolve($pos.before(depth + 1));
		if ($pos.node(depth).type.spec.isolating) break;
	}
	return null;
}

function findCutAfter($pos: ResolvedPos): ResolvedPos | null {
	for (let depth = $pos.depth - 1; depth >= 0; depth--) {
		const parent = $pos.node(depth);
		if ($pos.index(depth) + 1 < parent.childCount)
			return $pos.doc.resolve($pos.after(depth + 1));
		if (parent.type.spec.isolating) break;
	}
	return null;
}

/**
 * Backspace at the start of a non-empty textblock preceded by a leaf block
 * (image, divider, embed): SELECT the leaf instead of letting `joinBackward`
 * delete it instantly. The second press deletes — nothing vanishes without a
 * visible warning. Empty textblocks are left to `joinBackward`, which
 * correctly removes the empty line rather than touching the leaf.
 */
export const selectLeafBackward: Command = (state, dispatch, view) => {
	const { $from, empty } = state.selection;
	if (!empty || $from.parentOffset > 0 || !$from.parent.isTextblock) return false;
	if ($from.parent.content.size === 0) return false;
	const cut = findCutBefore($from);
	const before = cut?.nodeBefore;
	if (!before || !isLeafBlock(before) || before.type.spec.selectable === false)
		return false;
	return selectNodeBackward(state, dispatch, view);
};

/** Forward-delete mirror of {@link selectLeafBackward}. */
export const selectLeafForward: Command = (state, dispatch, view) => {
	const { $from, empty } = state.selection;
	if (!empty || !$from.parent.isTextblock) return false;
	if ($from.parentOffset < $from.parent.content.size) return false;
	if ($from.parent.content.size === 0) return false;
	const cut = findCutAfter($from);
	const after = cut?.nodeAfter;
	if (!after || !isLeafBlock(after) || after.type.spec.selectable === false) return false;
	return selectNodeForward(state, dispatch, view);
};

/** A block that Backspace can merge a following paragraph into (its last textblock) */
function isJoinTarget(node: {
	isTextblock: boolean;
	isAtom: boolean;
	isBlock: boolean;
	childCount: number;
}): boolean {
	return node.isBlock && !node.isTextblock && !node.isAtom && node.childCount > 0;
}

/**
 * Backspace at the very start of a block. The goal is Notion-like
 * predictability — repeated presses always make progress, never oscillate:
 * 1. a non-paragraph textblock (heading/code) becomes a paragraph first
 * 2. a list item lifts out of its list
 * 3. the first line of a quote/callout unwraps out of the container
 * 4. a paragraph after a quote/callout/list merges INTO the container's
 *    last line (empty paragraphs simply disappear) — instead of ProseMirror's
 *    default "pull the whole paragraph in as a new line", which alternates
 *    with liftEmptyBlock forever
 */
export function backspaceCommand(schema: Schema): Command {
	const listLifts: Command[] = [];
	if (schema.nodes.list_item) listLifts.push(liftListItem(schema.nodes.list_item));
	if (schema.nodes.todo_item) listLifts.push(liftListItem(schema.nodes.todo_item));
	const fallback = chainCommands(
		selectLeafBackward,
		joinBackward,
		liftEmptyBlock,
		selectNodeBackward,
	);
	return (state, dispatch, view) => {
		// Only take over at the start of a textblock with an empty selection
		const { $from, empty } = state.selection;
		if (!empty || $from.parentOffset > 0) return false;
		// Gap cursor (e.g. before a leading image) — depth 0, no textblock
		// parent; the steps below would throw on `$from.before(1)`
		if ($from.depth === 0 || !$from.parent.isTextblock) {
			return fallback(state, dispatch, view);
		}
		const parent = $from.parent;
		// 1. Convert heading/code/etc. back to a paragraph in place. A
		//    multi-line code block splits into one paragraph per line — a
		//    single wholesale paragraph would mangle 40 lines of code into one.
		if (parent.isTextblock && parent.type !== schema.nodes.paragraph) {
			if (parent.type.spec.code && parent.textContent.includes('\n')) {
				if (dispatch) {
					const paragraphs = parent.textContent
						.split('\n')
						.map((line) =>
							schema.nodes.paragraph.create(null, line ? schema.text(line) : undefined),
						);
					const start = $from.before();
					let tr = state.tr.replaceWith(start, start + parent.nodeSize, paragraphs);
					tr = tr.setSelection(TextSelection.create(tr.doc, start + 1));
					dispatch(tr.scrollIntoView());
				}
				return true;
			}
			if (setBlockType(schema.nodes.paragraph)(state, dispatch, view)) return true;
		}
		// 2. Lift list items out of their list
		for (const command of listLifts) {
			if ($from.depth > 1 && command(state, dispatch, view)) return true;
		}
		if ($from.depth > 1) {
			// 3. First line of a quote/callout → unwrap it from the container
			const container = $from.node($from.depth - 1);
			if (isWrapper(container) && $from.index($from.depth - 1) === 0) {
				if (lift(state, dispatch, view)) return true;
			}
			// Inside containers, join lines before lifting empties — lifting a
			// mid-container empty paragraph would split the container
			return fallback(state, dispatch, view);
		}
		// 4. Top-level paragraph following a container: merge into its last line
		const block_start = $from.before(1);
		const prev = state.doc.resolve(block_start).nodeBefore;
		if (parent.type === schema.nodes.paragraph && prev && isJoinTarget(prev)) {
			const target = TextSelection.near(state.doc.resolve(block_start), -1);
			if (target.$head.parent.isTextblock && target.$head.pos < block_start) {
				if (dispatch) {
					const join_pos = target.$head.pos;
					let tr = state.tr;
					if (parent.content.size) tr = tr.insert(join_pos, parent.content);
					const mapped = tr.mapping.map(block_start);
					tr = tr.delete(mapped, mapped + parent.nodeSize);
					// Nothing is left between two lists of one kind: they are one list
					const below = tr.doc.resolve(mapped).nodeAfter;
					if (
						!parent.content.size &&
						below?.type === prev.type &&
						prev.type.spec.content?.includes('item') &&
						canJoin(tr.doc, mapped)
					) {
						tr = tr.join(mapped);
					}
					tr = tr.setSelection(TextSelection.create(tr.doc, join_pos));
					dispatch(tr.scrollIntoView());
				}
				return true;
			}
		}
		return fallback(state, dispatch, view);
	};
}

/**
 * Start of the block the vertical line commands (move/duplicate/delete) act
 * on: the selected node itself, the immediate list/todo item under the
 * cursor (users expect the bullet under the cursor, not the entire list),
 * or the top-level block.
 */
function currentBlockStart(state: Parameters<Command>[0]): number | null {
	const { selection } = state;
	if (selection instanceof NodeSelection) return selection.from;
	const { $from } = selection;
	for (let depth = $from.depth; depth > 0; depth--) {
		const name = $from.node(depth).type.name;
		if (name === 'list_item' || name === 'todo_item') return $from.before(depth);
	}
	return $from.depth > 0 ? $from.before(1) : null;
}

/**
 * Moves the selection's top-level block up or down one sibling. Dispatched
 * with the `drop` uiEvent meta so the view runs the same FLIP animation as
 * drag-and-drop reordering.
 */
export function moveBlock(direction: -1 | 1): Command {
	return (state, dispatch) => {
		const { selection } = state;
		const block_start = currentBlockStart(state);
		if (block_start === null) return false;
		const $block = state.doc.resolve(block_start);
		const node = $block.nodeAfter;
		if (!node) return false;
		// Where the block starts after deletion + re-insertion (sibling swap)
		let insert_pos: number;
		if (direction === -1) {
			const prev = $block.nodeBefore;
			if (!prev) return false;
			insert_pos = block_start - prev.nodeSize;
		} else {
			const next = state.doc.resolve(block_start + node.nodeSize).nodeAfter;
			if (!next) return false;
			insert_pos = block_start + next.nodeSize;
		}
		if (!dispatch) return true;
		const offset = selection.from - block_start;
		let tr = state.tr.delete(block_start, block_start + node.nodeSize);
		tr = tr.insert(insert_pos, node);
		tr =
			selection instanceof NodeSelection
				? tr.setSelection(NodeSelection.create(tr.doc, insert_pos))
				: tr.setSelection(TextSelection.create(tr.doc, insert_pos + offset));
		tr.setMeta('uiEvent', 'drop');
		dispatch(tr.scrollIntoView());
		return true;
	};
}

/**
 * Duplicates the current line/block (same granularity as {@link moveBlock})
 * above (`-1`) or below (`1`). The caret lands in the copy, so duplicating
 * up keeps it at the same visual spot and duplicating down rides along with
 * the new line. The copied block_id is deduped by the block-id plugin.
 */
export function duplicateBlock(direction: -1 | 1): Command {
	return (state, dispatch) => {
		const { selection } = state;
		const block_start = currentBlockStart(state);
		if (block_start === null) return false;
		const node = state.doc.resolve(block_start).nodeAfter;
		if (!node) return false;
		if (!dispatch) return true;
		const insert_pos = direction === -1 ? block_start : block_start + node.nodeSize;
		const offset = selection.from - block_start;
		let tr = state.tr.insert(insert_pos, node.copy(node.content));
		tr =
			selection instanceof NodeSelection
				? tr.setSelection(NodeSelection.create(tr.doc, insert_pos))
				: tr.setSelection(TextSelection.create(tr.doc, insert_pos + offset));
		dispatch(tr.scrollIntoView());
		return true;
	};
}

/**
 * Opens an empty line above (`-1`) or below (`1`) the current one — from any
 * column, without splitting it — and moves the caret there. Inside a list
 * the new line is a sibling item; elsewhere it's a paragraph after the
 * top-level block (which also serves as the exit hatch below a code block).
 */
export function insertLine(direction: -1 | 1): Command {
	return (state, dispatch) => {
		const { selection } = state;
		const paragraph = state.schema.nodes.paragraph;
		if (!paragraph) return false;
		let pos: number;
		let item_type: NodeType | null = null;
		if (selection instanceof NodeSelection || selection.$from.depth === 0) {
			pos = direction === -1 ? selection.from : selection.to;
		} else {
			const { $from } = selection;
			let depth = 1;
			for (let d = $from.depth; d > 0; d--) {
				const name = $from.node(d).type.name;
				if (name === 'list_item' || name === 'todo_item') {
					depth = d;
					item_type = $from.node(d).type;
					break;
				}
			}
			pos = direction === -1 ? $from.before(depth) : $from.after(depth);
		}
		const node = item_type ? item_type.createAndFill() : paragraph.create();
		if (!node) return false;
		if (!dispatch) return true;
		let tr = state.tr.insert(pos, node);
		tr = tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
		dispatch(tr.scrollIntoView());
		return true;
	};
}

/**
 * Deletes the current line/block (same granularity as {@link moveBlock}).
 * `deleteRange` grows the range as needed so an emptied container (a list
 * whose only item was deleted) goes with it.
 */
export function deleteLine(): Command {
	return (state, dispatch) => {
		const { selection } = state;
		let from: number;
		let to: number;
		if (selection instanceof NodeSelection) {
			from = selection.from;
			to = selection.to;
		} else {
			const block_start = currentBlockStart(state);
			if (block_start === null) return false;
			const node = state.doc.resolve(block_start).nodeAfter;
			if (!node) return false;
			from = block_start;
			to = block_start + node.nodeSize;
		}
		if (!dispatch) return true;
		let tr = state.tr.deleteRange(from, to);
		// Deleting the only block leaves an empty doc — keep a line to type in
		if (tr.doc.childCount === 0) {
			tr = tr.insert(0, state.schema.nodes.paragraph.create());
		}
		tr = tr.setSelection(
			TextSelection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))),
		);
		dispatch(tr.scrollIntoView());
		return true;
	};
}

/**
 * Moves the caret `lines` textblocks up or down (a fast vertical jump —
 * multi-line paragraphs count as one). Past either end it lands at the
 * document start/end.
 */
export function jumpCaret(direction: -1 | 1, lines: number): Command {
	return (state, dispatch) => {
		const { $head } = state.selection;
		const blocks: number[] = [];
		state.doc.descendants((node, pos) => {
			if (node.isTextblock) {
				blocks.push(pos + 1);
				return false;
			}
			return true;
		});
		if (!blocks.length) return false;
		let index = 0;
		for (let i = 0; i < blocks.length; i++) {
			if (blocks[i] <= $head.pos) index = i;
			else break;
		}
		const target = index + direction * lines;
		if (!dispatch) return true;
		let selection: Selection;
		if (target < 0) selection = Selection.atStart(state.doc);
		else if (target >= blocks.length) selection = Selection.atEnd(state.doc);
		else selection = TextSelection.near(state.doc.resolve(blocks[target]));
		dispatch(state.tr.setSelection(selection).scrollIntoView());
		return true;
	};
}

/**
 * PageUp/PageDown caret movement: jumps roughly one viewport (of the
 * editor's scroll container, or the window) and keeps the horizontal
 * position. Needs the view for coordinate math — a no-op headless.
 */
export function pageJump(direction: -1 | 1): Command {
	return (state, dispatch, view) => {
		if (!view || typeof window === 'undefined') return false;
		let coords: { left: number; top: number };
		try {
			coords = view.coordsAtPos(state.selection.head);
		} catch {
			return false;
		}
		const scroller = findScroller(view.dom);
		const page = (scroller?.clientHeight ?? window.innerHeight) * 0.8;
		const doc_rect = view.dom.getBoundingClientRect();
		const target_y = coords.top + direction * page;
		if (!dispatch) return true;
		let selection: Selection;
		if (target_y < doc_rect.top) {
			selection = Selection.atStart(state.doc);
		} else if (target_y > doc_rect.bottom) {
			selection = Selection.atEnd(state.doc);
		} else {
			const found = view.posAtCoords({ left: coords.left, top: target_y });
			if (!found) return false;
			selection = TextSelection.near(state.doc.resolve(found.pos), direction);
		}
		dispatch(state.tr.setSelection(selection).scrollIntoView());
		return true;
	};
}

export {
	chainCommands,
	exitCode,
	lift,
	liftListItem,
	setBlockType,
	sinkListItem,
	toggleMark,
	wrapIn,
	wrapInList,
};

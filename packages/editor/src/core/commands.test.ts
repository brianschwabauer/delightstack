import { describe, expect, it } from 'vitest';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { Node as PMNode } from 'prosemirror-model';
import { buildSchema } from '../schema/index.js';
import {
	backspaceCommand,
	deleteLine,
	duplicateBlock,
	insertLine,
	joinNextListItem,
	jumpCaret,
	moveBlock,
	selectLeafBackward,
	selectLeafForward,
	toggleList,
} from './commands.js';
import type { JSONContent } from '../types/index.js';

const schema = buildSchema([]);

function docFrom(content: JSONContent[]): PMNode {
	return PMNode.fromJSON(schema, { type: 'doc', content });
}

function stateAt(doc: PMNode, pos: number): EditorState {
	return EditorState.create({
		doc,
		schema,
		selection: TextSelection.create(doc, pos),
	});
}

function apply(state: EditorState, command: ReturnType<typeof moveBlock>) {
	let next = state;
	const handled = command(state, (tr) => (next = state.apply(tr)));
	return { handled, state: next };
}

const paragraph = (text?: string): JSONContent => ({
	type: 'paragraph',
	content: text ? [{ type: 'text', text }] : undefined,
});
const quote = (...content: JSONContent[]): JSONContent => ({
	type: 'blockquote',
	content,
});

describe('backspaceCommand', () => {
	const backspace = backspaceCommand(schema);

	it('merges a paragraph after a blockquote into its last line', () => {
		const doc = docFrom([quote(paragraph('inside')), paragraph('after')]);
		// Start of "after": quote(1 + [1 + 6 + 1] + 1) = 10, paragraph start 10, text at 11
		const { handled, state } = apply(stateAt(doc, 11), backspace);
		expect(handled).toBe(true);
		expect(state.doc.toJSON()).toEqual(
			docFrom([quote(paragraph('insideafter'))]).toJSON(),
		);
		// Caret sits at the join point
		expect(state.doc.textBetween(0, state.selection.from)).toBe('inside');
	});

	it('deletes an empty paragraph after a blockquote (no oscillation)', () => {
		const doc = docFrom([quote(paragraph('inside')), paragraph()]);
		const first = apply(stateAt(doc, 11), backspace);
		expect(first.handled).toBe(true);
		expect(first.state.doc.toJSON()).toEqual(
			docFrom([quote(paragraph('inside'))]).toJSON(),
		);
		// The caret ends INSIDE the quote at the end of its text — the next
		// backspace deletes a character instead of re-creating the paragraph
		expect(first.state.selection.$from.parent.textContent).toBe('inside');
		const second = apply(first.state, backspace);
		// parentOffset > 0 → the command defers to the default char delete
		expect(second.handled).toBe(false);
	});

	it('unwraps the first line of a blockquote', () => {
		const doc = docFrom([quote(paragraph('one'), paragraph('two'))]);
		const { handled, state } = apply(stateAt(doc, 2), backspace);
		expect(handled).toBe(true);
		expect(state.doc.toJSON()).toEqual(
			docFrom([paragraph('one'), quote(paragraph('two'))]).toJSON(),
		);
	});

	it('removes an empty line in the middle of a blockquote without splitting it', () => {
		const doc = docFrom([quote(paragraph('one'), paragraph(), paragraph('two'))]);
		// positions: quote 0, p1 1..6, p2 6..8 (empty), start inside p2 = 7
		const { handled, state } = apply(stateAt(doc, 7), backspace);
		expect(handled).toBe(true);
		expect(state.doc.toJSON()).toEqual(
			docFrom([quote(paragraph('one'), paragraph('two'))]).toJSON(),
		);
	});

	it('converts a heading back to a paragraph before joining', () => {
		const doc = docFrom([
			paragraph('before'),
			{
				type: 'heading',
				attrs: { level: 2 },
				content: [{ type: 'text', text: 'title' }],
			},
		]);
		const { handled, state } = apply(stateAt(doc, 9), backspace);
		expect(handled).toBe(true);
		expect(state.doc.child(1).type.name).toBe('paragraph');
		expect(state.doc.child(1).textContent).toBe('title');
	});

	it('splits a multi-line code block into one paragraph per line', () => {
		const doc = docFrom([
			{
				type: 'code_block',
				attrs: { language: '' },
				content: [{ type: 'text', text: 'one\ntwo\nthree' }],
			},
		]);
		const { handled, state } = apply(stateAt(doc, 1), backspace);
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(3);
		expect(state.doc.child(0).type.name).toBe('paragraph');
		expect(state.doc.child(1).textContent).toBe('two');
	});

	it('still converts a single-line code block to a paragraph', () => {
		const doc = docFrom([
			{
				type: 'code_block',
				attrs: { language: '' },
				content: [{ type: 'text', text: 'only' }],
			},
		]);
		const { handled, state } = apply(stateAt(doc, 1), backspace);
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.child(0).type.name).toBe('paragraph');
		expect(state.doc.child(0).textContent).toBe('only');
	});

	it('selects (not deletes) a divider before a non-empty paragraph', () => {
		const doc = docFrom([
			paragraph('above'),
			{ type: 'horizontal_rule' },
			paragraph('below'),
		]);
		// "below" starts after p(7) + hr(1) = 8; text starts at 9
		const { handled, state } = apply(stateAt(doc, 9), backspace);
		expect(handled).toBe(true);
		expect(state.selection).toBeInstanceOf(NodeSelection);
		expect((state.selection as NodeSelection).node.type.name).toBe('horizontal_rule');
		// Nothing was deleted
		expect(state.doc.childCount).toBe(3);
	});

	it('deletes an empty paragraph after a divider instead of selecting it', () => {
		const doc = docFrom([paragraph('above'), { type: 'horizontal_rule' }, paragraph()]);
		const { handled, state } = apply(stateAt(doc, 9), backspace);
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(2);
		expect(state.doc.child(1).type.name).toBe('horizontal_rule');
	});

	it('merges a paragraph after a list into the last item', () => {
		const doc = docFrom([
			{
				type: 'bullet_list',
				content: [{ type: 'list_item', content: [paragraph('item')] }],
			},
			paragraph('tail'),
		]);
		// list(1 + item(1 + [1+4+1] + 1) + 1) = 10; paragraph text starts at 11
		const { handled, state } = apply(stateAt(doc, 11), backspace);
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.firstChild?.textContent).toBe('itemtail');
	});
});

describe('selectLeaf commands', () => {
	it('selectLeafForward selects a following divider from the end of a paragraph', () => {
		const doc = docFrom([paragraph('above'), { type: 'horizontal_rule' }]);
		// end of "above" = 6
		const { handled, state } = apply(stateAt(doc, 6), selectLeafForward);
		expect(handled).toBe(true);
		expect((state.selection as NodeSelection).node.type.name).toBe('horizontal_rule');
	});

	it('selectLeafBackward does nothing when the previous block is a textblock', () => {
		const doc = docFrom([paragraph('one'), paragraph('two')]);
		const { handled } = apply(stateAt(doc, 6), selectLeafBackward);
		expect(handled).toBe(false);
	});
});

describe('moveBlock', () => {
	it('moves a block up and keeps the caret inside it', () => {
		const doc = docFrom([paragraph('one'), paragraph('two')]);
		// caret inside "two" (starts at 5, text at 6)
		const { handled, state } = apply(stateAt(doc, 8), moveBlock(-1));
		expect(handled).toBe(true);
		expect(state.doc.child(0).textContent).toBe('two');
		expect(state.doc.child(1).textContent).toBe('one');
		expect(state.selection.$from.parent.textContent).toBe('two');
	});

	it('moves a block down past a larger sibling', () => {
		const doc = docFrom([paragraph('a'), quote(paragraph('long quote'))]);
		const { handled, state } = apply(stateAt(doc, 1), moveBlock(1));
		expect(handled).toBe(true);
		expect(state.doc.child(0).type.name).toBe('blockquote');
		expect(state.doc.child(1).textContent).toBe('a');
		expect(state.selection.$from.parent.textContent).toBe('a');
	});

	it('refuses to move the first block up', () => {
		const doc = docFrom([paragraph('only'), paragraph('two')]);
		const { handled } = apply(stateAt(doc, 1), moveBlock(-1));
		expect(handled).toBe(false);
	});

	it('duplicateBlock(1) copies the line below and moves the caret into the copy', () => {
		const doc = docFrom([paragraph('one'), paragraph('two')]);
		// caret in "one" at offset 2
		const { handled, state } = apply(stateAt(doc, 3), duplicateBlock(1));
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(3);
		expect(state.doc.child(0).textContent).toBe('one');
		expect(state.doc.child(1).textContent).toBe('one');
		expect(state.doc.child(2).textContent).toBe('two');
		// Caret is in the copy (second block), same offset
		expect(state.selection.from).toBe(8);
	});

	it('duplicateBlock(-1) copies above and keeps the caret at the same visual spot', () => {
		const doc = docFrom([paragraph('one')]);
		const { handled, state } = apply(stateAt(doc, 3), duplicateBlock(-1));
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(2);
		expect(state.doc.child(0).textContent).toBe('one');
		expect(state.doc.child(1).textContent).toBe('one');
		// Caret stays in the first (new) copy
		expect(state.selection.from).toBe(3);
	});

	it('duplicateBlock copies a single list item, not the whole list', () => {
		const doc = docFrom([
			{
				type: 'bullet_list',
				content: [{ type: 'list_item', content: [paragraph('item')] }],
			},
		]);
		const { handled, state } = apply(stateAt(doc, 3), duplicateBlock(1));
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.child(0).childCount).toBe(2);
	});

	it('insertLine(1) opens an empty paragraph below from mid-line', () => {
		const doc = docFrom([paragraph('one'), paragraph('two')]);
		const { handled, state } = apply(stateAt(doc, 2), insertLine(1));
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(3);
		expect(state.doc.child(0).textContent).toBe('one');
		expect(state.doc.child(1).textContent).toBe('');
		// Caret sits in the new empty line
		expect(state.selection.$from.parent.content.size).toBe(0);
	});

	it('insertLine(-1) opens an empty paragraph above and moves the caret there', () => {
		const doc = docFrom([paragraph('one')]);
		const { handled, state } = apply(stateAt(doc, 2), insertLine(-1));
		expect(handled).toBe(true);
		expect(state.doc.child(0).textContent).toBe('');
		expect(state.doc.child(1).textContent).toBe('one');
		expect(state.selection.from).toBe(1);
	});

	it('insertLine adds a sibling list item inside a list', () => {
		const doc = docFrom([
			{
				type: 'bullet_list',
				content: [{ type: 'list_item', content: [paragraph('item')] }],
			},
		]);
		const { handled, state } = apply(stateAt(doc, 3), insertLine(1));
		expect(handled).toBe(true);
		const list = state.doc.child(0);
		expect(list.childCount).toBe(2);
		expect(list.child(1).type.name).toBe('list_item');
		expect(list.child(1).textContent).toBe('');
	});

	it('deleteLine removes the current block and lands on the next', () => {
		const doc = docFrom([paragraph('one'), paragraph('two')]);
		const { handled, state } = apply(stateAt(doc, 2), deleteLine());
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.child(0).textContent).toBe('two');
		expect(state.selection.$from.parent.textContent).toBe('two');
	});

	it('deleteLine on the only block leaves an empty paragraph to type in', () => {
		const doc = docFrom([paragraph('only')]);
		const { handled, state } = apply(stateAt(doc, 2), deleteLine());
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.child(0).textContent).toBe('');
	});

	it('deleteLine removes a lone list item together with its emptied list', () => {
		const doc = docFrom([
			{
				type: 'bullet_list',
				content: [{ type: 'list_item', content: [paragraph('item')] }],
			},
			paragraph('after'),
		]);
		const { handled, state } = apply(stateAt(doc, 3), deleteLine());
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.child(0).textContent).toBe('after');
	});

	it('jumpCaret moves n textblocks and clamps to the document ends', () => {
		const doc = docFrom([
			paragraph('one'),
			paragraph('two'),
			paragraph('three'),
			paragraph('four'),
		]);
		const down = apply(stateAt(doc, 1), jumpCaret(1, 2));
		expect(down.handled).toBe(true);
		expect(down.state.selection.$from.parent.textContent).toBe('three');
		// Past the end → document end
		const past = apply(stateAt(doc, 1), jumpCaret(1, 10));
		expect(past.state.selection.$from.parent.textContent).toBe('four');
		const up = apply(past.state, jumpCaret(-1, 10));
		expect(up.state.selection.$from.parent.textContent).toBe('one');
	});

	it('moves a single list item among its siblings, not the whole list', () => {
		const doc = docFrom([
			paragraph('before'),
			{
				type: 'bullet_list',
				content: [
					{ type: 'list_item', content: [paragraph('first')] },
					{ type: 'list_item', content: [paragraph('second')] },
				],
			},
		]);
		// before(8) + list open(1) + item open(1) + p open(1) = caret in "first" at 11
		const { handled, state } = apply(stateAt(doc, 11), moveBlock(1));
		expect(handled).toBe(true);
		expect(state.doc.child(0).textContent).toBe('before');
		const list = state.doc.child(1);
		expect(list.child(0).textContent).toBe('second');
		expect(list.child(1).textContent).toBe('first');
		expect(state.selection.$from.parent.textContent).toBe('first');
	});
});

describe('toggleList', () => {
	const item = (
		type: string,
		text: string,
		block_id: string,
		attrs = {},
	): JSONContent => ({
		type,
		attrs: { block_id, ...attrs },
		content: [paragraph(text)],
	});
	const list = (
		type: string,
		block_id: string,
		...items: JSONContent[]
	): JSONContent => ({
		type,
		attrs: { block_id },
		content: items,
	});
	const { bullet_list, ordered_list, todo_list, list_item, todo_item } = schema.nodes;
	// list open(1) + item open(1) + paragraph open(1) → caret in the first item at 3
	const CARET = 3;

	it('turns a bullet list into a to-do list, keeping every block id', () => {
		const doc = docFrom([
			list('bullet_list', 'L', item('list_item', 'a', 'A'), item('list_item', 'b', 'B')),
		]);
		const { handled, state } = apply(
			stateAt(doc, CARET),
			toggleList(todo_list, todo_item),
		);
		expect(handled).toBe(true);
		const retyped = state.doc.child(0);
		expect(retyped.type.name).toBe('todo_list');
		expect(retyped.attrs.block_id).toBe('L');
		expect(retyped.child(0).type.name).toBe('todo_item');
		expect([retyped.child(0).attrs.block_id, retyped.child(1).attrs.block_id]).toEqual([
			'A',
			'B',
		]);
		expect(retyped.child(0).attrs.checked).toBe(false);
		// The caret stays in the item it was in
		expect(state.selection.from).toBe(CARET);
	});

	it('turns a to-do list back into a bullet or numbered list with ids intact', () => {
		const doc = docFrom([
			list('todo_list', 'L', item('todo_item', 'a', 'A', { checked: true })),
		]);
		const bullet = apply(stateAt(doc, CARET), toggleList(bullet_list, list_item));
		expect(bullet.handled).toBe(true);
		expect(bullet.state.doc.child(0).type.name).toBe('bullet_list');
		expect(bullet.state.doc.child(0).attrs.block_id).toBe('L');
		expect(bullet.state.doc.child(0).child(0).attrs.block_id).toBe('A');

		const numbered = apply(bullet.state, toggleList(ordered_list, list_item));
		expect(numbered.handled).toBe(true);
		expect(numbered.state.doc.child(0).type.name).toBe('ordered_list');
		expect(numbered.state.doc.child(0).attrs.block_id).toBe('L');
		expect(numbered.state.doc.child(0).attrs.start).toBe(1);
		expect(numbered.state.doc.child(0).child(0).attrs.block_id).toBe('A');
	});
});

describe('joinNextListItem', () => {
	const item = (...content: JSONContent[]): JSONContent => ({
		type: 'list_item',
		content,
	});
	const list = (...content: JSONContent[]): JSONContent => ({
		type: 'bullet_list',
		content,
	});

	it('pulls the next item up in one press, with what is nested in it', () => {
		const nested = list(item(paragraph('deep')));
		const doc = docFrom([list(item(paragraph('one')), item(paragraph('two'), nested))]);
		const { handled, state } = apply(stateAt(doc, 6), joinNextListItem);
		expect(handled).toBe(true);
		expect(state.doc.toJSON()).toEqual(
			docFrom([list(item(paragraph('onetwo'), nested))]).toJSON(),
		);
		expect(state.selection.from).toBe(6);
	});

	it('leaves the last item alone', () => {
		const doc = docFrom([list(item(paragraph('one')))]);
		expect(joinNextListItem(stateAt(doc, 6))).toBe(false);
	});
});

describe('backspace between two lists', () => {
	it('makes them one list again', () => {
		const list = (text: string): JSONContent => ({
			type: 'bullet_list',
			content: [{ type: 'list_item', content: [paragraph(text)] }],
		});
		const doc = docFrom([list('one'), paragraph(), list('two')]);
		// list('one') is 9 long, so the empty paragraph's inside is at 10
		const { handled, state } = apply(stateAt(doc, 10), backspaceCommand(schema));
		expect(handled).toBe(true);
		expect(state.doc.childCount).toBe(1);
		expect(state.doc.firstChild?.childCount).toBe(2);
	});
});

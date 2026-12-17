import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { Node as PMNode } from 'prosemirror-model';
import type { DecorationSet } from 'prosemirror-view';
import { buildSchema } from '../../schema/index.js';
import { buildDecorations, codeHighlight, codeHighlightKey } from './code-highlight.js';

const schema = buildSchema([]);

const code = (text: string, language = 'ts') => ({
	type: 'code_block',
	attrs: { language },
	content: [{ type: 'text', text }],
});
const paragraph = (text: string) => ({
	type: 'paragraph',
	content: [{ type: 'text', text }],
});

function create(content: unknown[]) {
	const doc = PMNode.fromJSON(schema, { type: 'doc', content });
	return EditorState.create({ doc, schema, plugins: [codeHighlight()] });
}

/** A set's decorations, comparable across two sets */
function flatten(set: DecorationSet, doc: PMNode) {
	return set
		.find(0, doc.content.size)
		.map(
			(d) =>
				`${d.from}-${d.to}:${(d as unknown as { type: { attrs: { class: string } } }).type.attrs.class}`,
		)
		.sort();
}

function expectInSync(state: EditorState) {
	const live = codeHighlightKey.getState(state)!;
	expect(flatten(live, state.doc)).toEqual(
		flatten(buildDecorations(state.doc), state.doc),
	);
}

/** Positions of every code block, start of content */
function codeStarts(doc: PMNode): number[] {
	const starts: number[] = [];
	doc.descendants((node, pos) => {
		if (node.type.name === 'code_block') starts.push(pos + 1);
		return node.type.name !== 'code_block';
	});
	return starts;
}

describe('code highlight', () => {
	it('matches a full rebuild after every kind of edit', () => {
		let state = create([
			code('const a = 1;\nlet b = "x";'),
			paragraph('between'),
			code('function f() { return 2; }', 'js'),
			paragraph('after'),
			code('SELECT 1', 'sql'),
		]);
		expectInSync(state);

		// Type into the second block
		const [, second] = codeStarts(state.doc);
		state = state.apply(state.tr.insertText('const ', second));
		expectInSync(state);

		// Type into a paragraph: code blocks only shift
		state = state.apply(state.tr.insertText('// ', 1 + state.doc.child(0).nodeSize));
		expectInSync(state);

		// Delete across the end of one block into the next node
		const first_end = state.doc.child(0).nodeSize - 3;
		state = state.apply(state.tr.delete(first_end, first_end + 6));
		expectInSync(state);

		// Change a block's language
		const third_pos = codeStarts(state.doc).at(-1)! - 1;
		state = state.apply(state.tr.setNodeMarkup(third_pos, undefined, { language: 'ts' }));
		expectInSync(state);

		// Insert a code block, then paste a copy of an existing block's node
		state = state.apply(
			state.tr.insert(0, schema.nodeFromJSON(code('var z = 3;', 'js'))),
		);
		expectInSync(state);
		const copy = state.doc.child(0);
		state = state.apply(state.tr.insert(state.doc.content.size, copy));
		expectInSync(state);

		// Delete a whole block
		state = state.apply(state.tr.delete(0, state.doc.child(0).nodeSize));
		expectInSync(state);

		// Several steps in one transaction
		const starts = codeStarts(state.doc);
		const tr = state.tr.insertText('let ', starts[0]);
		tr.insertText('return ', tr.mapping.map(starts[1]));
		state = state.apply(tr.setSelection(TextSelection.create(tr.doc, 1)));
		expectInSync(state);
	});

	it('leaves blocks the edit did not touch as they were', () => {
		let state = create([code('const a = 1;'), paragraph('p'), code('const b = 2;')]);
		const before = codeHighlightKey.getState(state)!;
		const last = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize;
		const untouched = before.find(last, state.doc.content.size);
		const [first] = codeStarts(state.doc);
		state = state.apply(state.tr.insertText('x', first));
		const after = codeHighlightKey.getState(state)!;
		// Same decoration objects (shifted by one), not rebuilt ones
		const moved = after.find(last + 1, state.doc.content.size);
		expect(moved.length).toBe(untouched.length);
		expect(moved.map((d) => d.spec)).toEqual(untouched.map((d) => d.spec));
		expect(
			moved.every(
				(d, i) =>
					(d as unknown as { type: unknown }).type ===
					(untouched[i] as unknown as { type: unknown }).type,
			),
		).toBe(true);
	});
});

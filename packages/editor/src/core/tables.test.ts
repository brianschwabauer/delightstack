import { afterEach, describe, expect, it } from 'vitest';
import { DOMParser as PMDOMParser, Slice, type Node as PMNode } from 'prosemirror-model';
import { TextSelection, type Command } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { Editor } from './editor.svelte.js';
import { cleanPastedHTML } from './plugins/paste-html.js';
import {
	addTableColumn,
	addTableRow,
	alignTableColumn,
	deleteTableColumn,
	deleteTableRow,
	moveTableColumn,
	moveTableRow,
	tableAt,
} from './tables.js';
import type { BlockSpec, JSONContent } from '../types/index.js';

const cell_attrs = { align: { default: null } };
const BLOCKS = [
	{
		name: 'table',
		schema: {
			group: 'block',
			content: 'table_row+',
			tableRole: 'table',
			isolating: true,
			parseDOM: [{ tag: 'table' }],
			toDOM: () => ['table', ['tbody', 0]],
		},
	},
	{
		name: 'table_row',
		schema: {
			content: '(table_cell | table_header)+',
			tableRole: 'row',
			parseDOM: [{ tag: 'tr' }],
			toDOM: () => ['tr', 0],
		},
	},
	...(['table_header', 'table_cell'] as const).map((name) => ({
		name,
		schema: {
			content: 'inline*',
			attrs: cell_attrs,
			tableRole: name === 'table_header' ? 'header_cell' : 'cell',
			isolating: true,
			parseDOM: [{ tag: name === 'table_header' ? 'th' : 'td' }],
			toDOM: () => [name === 'table_header' ? 'th' : 'td', 0],
		},
	})),
] as unknown as BlockSpec[];

let open: Editor[] = [];
afterEach(() => {
	for (const editor of open) editor.destroy();
	open = [];
});

const text = (value: string): JSONContent[] =>
	value ? [{ type: 'text', text: value }] : [];

/** `'a b|c d'` is two rows of two; `_` is an empty cell. */
function mount(rows: string, around: { before?: string; after?: string } = {}) {
	const paragraph = (value: string) => ({ type: 'paragraph', content: text(value) });
	const editor = new Editor({
		blocks: BLOCKS,
		content: {
			type: 'doc',
			content: [
				...(around.before === undefined ? [] : [paragraph(around.before)]),
				{
					type: 'table',
					content: rows.split('|').map((row, index) => ({
						type: 'table_row',
						content: row.split(' ').map((value) => ({
							type: index === 0 ? 'table_header' : 'table_cell',
							content: text(value === '_' ? '' : value),
						})),
					})),
				},
				...(around.after === undefined ? [] : [paragraph(around.after)]),
			],
		},
	});
	const el = document.createElement('div');
	document.body.appendChild(el);
	editor.mount(el);
	open.push(editor);
	const view = editor.view!;
	return { editor, view, shape: () => shape(view.state.doc) };
}

/** The document in the notation `mount` reads, blocks separated by ` / `. */
function shape(doc: PMNode): string {
	const blocks: string[] = [];
	doc.forEach((block) => {
		if (block.type.name !== 'table') return blocks.push(`<${block.textContent}>`);
		const rows: string[] = [];
		block.forEach((row, _offset, index) => {
			const cells: string[] = [];
			row.forEach((cell) => {
				expect(cell.type.name).toBe(index === 0 ? 'table_header' : 'table_cell');
				const breaks = cell.textBetween(0, cell.content.size, '', '~');
				cells.push(breaks || '_');
			});
			rows.push(cells.join(' '));
		});
		blocks.push(rows.join('|'));
	});
	return blocks.join(' / ');
}

function find(doc: PMNode, value: string): number {
	let found = -1;
	doc.descendants((node, pos) => {
		if (found < 0 && node.isText && node.text!.includes(value)) {
			found = pos + node.text!.indexOf(value);
		}
	});
	return found;
}

/** Caret after `from`, or a selection from before it to after `to`. */
function select(view: EditorView, from: string, to?: string) {
	const { doc } = view.state;
	const start = find(doc, from) + (to ? 0 : from.length);
	const end = to ? find(doc, to) + to.length : start;
	view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, start, end)));
}

function press(
	view: EditorView,
	key: string,
	modifiers: KeyboardEventInit = {},
): boolean {
	const event = new KeyboardEvent('keydown', { key, cancelable: true, ...modifiers });
	return view.someProp('handleKeyDown', (f) => f(view, event)) ?? false;
}

function type(view: EditorView, value: string) {
	const { from, to } = view.state.selection;
	const insert = () => view.state.tr.insertText(value);
	if (!view.someProp('handleTextInput', (f) => f(view, from, to, value, insert))) {
		view.dispatch(insert());
	}
}

function run(view: EditorView, command: Command) {
	return command(view.state, view.dispatch);
}

function paste(view: EditorView, data: { text?: string; html?: string }) {
	const { schema } = view.state;
	let slice = Slice.empty;
	if (data.html) {
		const el = document.createElement('div');
		el.innerHTML = cleanPastedHTML(data.html, { inline_cells: true });
		slice = PMDOMParser.fromSchema(schema).parseSlice(el);
	} else if (data.text) {
		slice = new Slice(
			schema.nodes.paragraph.create(null, schema.text(data.text)).content,
			0,
			0,
		);
	}
	const event = {
		clipboardData: {
			types: Object.keys(data).map((kind) => `text/${kind === 'text' ? 'plain' : kind}`),
			getData: (kind: string) =>
				(kind === 'text/plain' ? data.text : kind === 'text/html' ? data.html : '') ?? '',
		},
	} as unknown as ClipboardEvent;
	return view.someProp('handlePaste', (f) => f(view, event, slice)) ?? false;
}

describe('moving between cells', () => {
	it('Tab goes on through the rows and adds one at the end', () => {
		const { view, shape } = mount('a b|c d');
		select(view, 'b');
		press(view, 'Tab');
		type(view, '1');
		press(view, 'Tab');
		press(view, 'Tab');
		type(view, '2');
		expect(shape()).toBe('a b|c1 d|2 _');
		press(view, 'Tab', { shiftKey: true });
		type(view, '3');
		expect(shape()).toBe('a b|c1 d3|2 _');
	});

	it('Enter goes down the column, adds a row, and leaves on an empty one', () => {
		const { view, shape } = mount('a b|c d');
		select(view, 'b');
		press(view, 'Enter');
		type(view, '1');
		press(view, 'Enter');
		expect(shape()).toBe('a b|c d1|_ _');
		press(view, 'Enter');
		type(view, 'x');
		expect(shape()).toBe('a b|c d1 / <x>');
	});
});

describe('rows and columns', () => {
	it.each<[string, Command, string]>([
		['add a row above the header', addTableRow(-1), '_ _|a b|c d'],
		['add a row below', addTableRow(1), 'a b|_ _|c d'],
		['add a column before', addTableColumn(-1), 'a _ b|c _ d'],
		['add a column after', addTableColumn(1), 'a b _|c d _'],
		['delete a row', deleteTableRow(), 'c d'],
		['delete a column', deleteTableColumn(), 'a|c'],
		['move a row', moveTableRow(1), 'c d|a b'],
		['move a column', moveTableColumn(0), 'b a|d c'],
	])('%s', (_name, command, expected) => {
		const { view, shape } = mount('a b|c d');
		select(view, 'b');
		expect(run(view, command)).toBe(true);
		expect(shape()).toBe(expected);
		// The caret is still in the table, wherever its row or column went
		expect(tableAt(view.state.selection.$head)).not.toBeNull();
	});

	it('aligns the whole column, rows added later included', () => {
		const { view } = mount('a b|c d');
		select(view, 'b');
		run(view, alignTableColumn('right'));
		run(view, addTableRow(1));
		const aligns: unknown[] = [];
		view.state.doc.descendants((node) => {
			if (node.type.name.startsWith('table_') && node.inlineContent) {
				aligns.push(node.attrs.align);
			}
		});
		expect(aligns).toEqual([null, 'right', null, 'right', null, 'right']);
	});

	it('deleting the last row or column deletes the table', () => {
		const { view, shape } = mount('a', { after: 'x' });
		select(view, 'a');
		run(view, deleteTableRow());
		expect(shape()).toBe('<x>');
	});
});

describe('deleting', () => {
	it('clears text across cells and keeps the cells', () => {
		const { view, shape } = mount('one two|three four');
		select(view, 'ne', 'thr');
		press(view, 'Backspace');
		expect(shape()).toBe('o _|ee four');
	});

	it('typing over cells does the same', () => {
		const { view, shape } = mount('one two|three four');
		select(view, 'two', 'three');
		type(view, 'x');
		expect(shape()).toBe('one x|_ four');
	});

	it('keeps the rest of a table a selection only reaches into', () => {
		const { view, shape } = mount('a b|c d', { before: 'words', after: 'after' });
		select(view, 'ords', 'b');
		press(view, 'Backspace');
		expect(shape()).toBe('<w> / _ _|c d / <after>');
		select(view, 'd', 'aft');
		press(view, 'Backspace');
		expect(shape()).toBe('<w> / _ _|c _ / <er>');
	});

	it('Backspace at the start of a cell stays in it, and removes an empty table', () => {
		const full = mount('a b');
		full.view.dispatch(
			full.view.state.tr.setSelection(
				TextSelection.create(full.view.state.doc, find(full.view.state.doc, 'b')),
			),
		);
		expect(press(full.view, 'Backspace')).toBe(true);
		expect(full.shape()).toBe('a b');
		const empty = mount('_ _|_ _', { after: 'x' });
		empty.view.dispatch(
			empty.view.state.tr.setSelection(TextSelection.create(empty.view.state.doc, 3)),
		);
		press(empty.view, 'Backspace');
		expect(empty.shape()).toBe('<x>');
	});
});

describe('keeping the grid whole', () => {
	it('fills in a row that lost a cell, and leaves a remote edit alone', () => {
		const { view, shape } = mount('a b|c d');
		const at = find(view.state.doc, 'd') - 1;
		view.dispatch(view.state.tr.delete(at, at + 3).setMeta('addToHistory', false));
		expect(shape()).toBe('a b|c');
		select(view, 'c');
		type(view, '1');
		expect(shape()).toBe('a b|c1 _');
	});
});

describe('pasting into a cell', () => {
	it('spreads a table over the cells, growing it where it has to', () => {
		const { view, shape } = mount('a b|c d');
		select(view, 'd');
		paste(view, {
			html: '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>',
		});
		expect(shape()).toBe('a b _|c 1 2|_ 3 4');
	});

	it('reads tab-separated text the same way', () => {
		const { view, shape } = mount('a b|c d');
		select(view, 'a');
		paste(view, { text: '1\t2\n3\t4\n' });
		expect(shape()).toBe('1 2|3 4');
	});

	it('keeps blocks inside the cell, one line each', () => {
		const { view, shape } = mount('a b|c d');
		select(view, 'c');
		paste(view, { html: '<h2>H</h2><ul><li>i</li><li>j</li></ul>' });
		expect(shape()).toBe('a b|cH~i~j d');
	});
});

it('inserting a block from a cell puts it below the table', () => {
	const { editor, view, shape } = mount('a b');
	select(view, 'a');
	editor.insertBlock('horizontal_rule');
	type(view, 'x');
	expect(shape()).toBe('a b / <> / <x>');
});

import type { Command, EditorState, Transaction } from 'prosemirror-state';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import {
	Fragment,
	Slice,
	type Node as PMNode,
	type NodeType,
	type ResolvedPos,
	type Schema,
} from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { caretBelow } from './commands.js';

/**
 * Table editing for markdown-shaped tables: a header row, a grid with no merged
 * cells, and text only in each cell. The nodes are found by their `tableRole`
 * (`table`, `row`, `cell`, `header_cell`), so an app names and registers its own.
 */

export const tablesKey = new PluginKey('tables');

export type ColumnAlign = 'left' | 'center' | 'right' | null;

interface TableTypes {
	table: NodeType;
	row: NodeType;
	cell: NodeType;
	header_cell: NodeType;
}

/** The schema's table nodes, or `null` when it has none this module can edit. */
export function tableTypes(schema: Schema): TableTypes | null {
	const by_role = (role: string) =>
		Object.values(schema.nodes).find((type) => type.spec.tableRole === role);
	const table = by_role('table');
	const row = by_role('row');
	const cell = by_role('cell');
	if (!table || !row || !cell?.inlineContent) return null;
	return { table, row, cell, header_cell: by_role('header_cell') ?? cell };
}

/** Where a position is in its table. Rows and columns count from zero. */
export interface TablePlace {
	table: PMNode;
	/** Position of the table node itself */
	pos: number;
	row: number;
	column: number;
}

export function tableAt($pos: ResolvedPos): TablePlace | null {
	for (let depth = $pos.depth; depth > 0; depth -= 1) {
		if ($pos.node(depth).type.spec.tableRole !== 'table') continue;
		const table = $pos.node(depth);
		const row = Math.min($pos.index(depth), table.childCount - 1);
		const column = $pos.depth > depth ? $pos.index(depth + 1) : 0;
		return { table, pos: $pos.before(depth), row, column };
	}
	return null;
}

/** Position of the cell at `row`, `column`, clamped to the table. */
function cellPos(table: PMNode, pos: number, row: number, column: number): number {
	const row_index = Math.max(0, Math.min(row, table.childCount - 1));
	let at = pos + 1;
	for (let i = 0; i < row_index; i += 1) at += table.child(i).nodeSize;
	const row_node = table.child(row_index);
	const column_index = Math.max(0, Math.min(column, row_node.childCount - 1));
	at += 1;
	for (let i = 0; i < column_index; i += 1) at += row_node.child(i).nodeSize;
	return at;
}

function columnsOf(table: PMNode): number {
	let columns = 0;
	table.forEach((row) => (columns = Math.max(columns, row.childCount)));
	return columns;
}

/** A row's cells, short rows filled out, in the types its place asks for. */
function gridOf(table: PMNode, types: TableTypes): PMNode[][] {
	const columns = columnsOf(table);
	const rows: PMNode[][] = [];
	table.forEach((row) => {
		const cells: PMNode[] = [];
		for (let i = 0; i < columns; i += 1)
			cells.push(row.maybeChild(i) ?? types.cell.create());
		rows.push(cells);
	});
	return rows;
}

/**
 * The table those cells make: the first row a header, and every column aligned
 * the way its header is. Row nodes that did not change are reused, so a row that
 * only moved is the same row to anything comparing documents.
 */
function buildTable(source: PMNode, grid: PMNode[][], types: TableTypes): PMNode {
	const aligns = grid[0].map((cell) => (cell.attrs.align as ColumnAlign) ?? null);
	const rows = grid.map((cells, row_index) => {
		const type = row_index === 0 ? types.header_cell : types.cell;
		const next = cells.map((cell, column) => {
			const align = aligns[column] ?? null;
			if (cell.type === type && (cell.attrs.align ?? null) === align) return cell;
			const attrs = 'align' in (type.spec.attrs ?? {}) ? { align } : null;
			return type.create(attrs, cell.content);
		});
		const content = Fragment.fromArray(next);
		const before = source.maybeChild(row_index);
		return before?.content.eq(content) ? before : types.row.create(null, content);
	});
	return source.copy(Fragment.fromArray(rows));
}

/** Replaces only the rows that differ, so an edit elsewhere in the table merges. */
function replaceTable(tr: Transaction, pos: number, next: PMNode): Transaction {
	const old = tr.doc.nodeAt(pos)!;
	const start = old.content.findDiffStart(next.content);
	if (start === null) return tr;
	let from = 0;
	while (
		from < Math.min(old.childCount, next.childCount) &&
		old.child(from).eq(next.child(from))
	) {
		from += 1;
	}
	let same_after = 0;
	while (
		same_after < Math.min(old.childCount, next.childCount) - from &&
		old
			.child(old.childCount - 1 - same_after)
			.eq(next.child(next.childCount - 1 - same_after))
	) {
		same_after += 1;
	}
	const offset = (table: PMNode, index: number) => {
		let at = pos + 1;
		for (let i = 0; i < index; i += 1) at += table.child(i).nodeSize;
		return at;
	};
	const rows: PMNode[] = [];
	for (let i = from; i < next.childCount - same_after; i += 1) rows.push(next.child(i));
	return tr.replaceWith(
		offset(old, from),
		offset(old, old.childCount - same_after),
		rows,
	);
}

interface GridEdit {
	grid: PMNode[][];
	row: number;
	column: number;
}

/**
 * A command that rewrites the grid of the table the caret is in, or of the one
 * at `target`. The edit returns the new grid and where the caret goes, or `null`
 * to refuse.
 */
function editGrid(
	edit: (grid: PMNode[][], place: TablePlace, types: TableTypes) => GridEdit | null,
	target?: TableTarget,
): Command {
	return (state, dispatch) => {
		const types = tableTypes(state.schema);
		const place = target ? placeOf(state, target) : tableAt(state.selection.$from);
		if (!types || !place) return false;
		const result = edit(gridOf(place.table, types), place, types);
		if (!result) return false;
		if (!dispatch) return true;
		const next = buildTable(place.table, result.grid, types);
		const tr = replaceTable(state.tr, place.pos, next);
		dispatch(caretInCell(tr, place.pos, result.row, result.column).scrollIntoView());
		return true;
	};
}

/** A cell named from outside the selection: a handle in the table's own UI. */
export interface TableTarget {
	pos: number;
	row: number;
	column: number;
}

function placeOf(state: EditorState, target: TableTarget): TablePlace | null {
	const table = state.doc.nodeAt(target.pos);
	if (table?.type.spec.tableRole !== 'table') return null;
	return { table, ...target };
}

function caretInCell(
	tr: Transaction,
	pos: number,
	row: number,
	column: number,
): Transaction {
	const table = tr.doc.nodeAt(pos);
	if (table?.type.spec.tableRole !== 'table') return tr;
	const at = cellPos(table, pos, row, column);
	return tr.setSelection(
		TextSelection.create(tr.doc, at + 1 + tr.doc.nodeAt(at)!.content.size),
	);
}

const blank = (types: TableTypes, count: number) =>
	Array.from({ length: count }, () => types.cell.create());

export function addTableRow(side: -1 | 1, target?: TableTarget): Command {
	return editGrid((grid, { row, column }, types) => {
		const at = side === 1 ? row + 1 : row;
		return {
			grid: grid.toSpliced(at, 0, blank(types, grid[0].length)),
			row: at,
			column,
		};
	}, target);
}

export function addTableColumn(side: -1 | 1, target?: TableTarget): Command {
	return editGrid((grid, { row, column }, types) => {
		const at = side === 1 ? column + 1 : column;
		return {
			grid: grid.map((cells) => cells.toSpliced(at, 0, types.cell.create())),
			row,
			column: at,
		};
	}, target);
}

/** Deletes a row. The last one takes the table with it. */
export function deleteTableRow(target?: TableTarget): Command {
	return (state, dispatch) => {
		const place = target ? placeOf(state, target) : tableAt(state.selection.$from);
		if (place?.table.childCount === 1) return deleteTable(target)(state, dispatch);
		return editGrid(
			(grid, { row, column }) => ({
				grid: grid.toSpliced(row, 1),
				row: Math.min(row, grid.length - 2),
				column,
			}),
			target,
		)(state, dispatch);
	};
}

/** Deletes a column. The last one takes the table with it. */
export function deleteTableColumn(target?: TableTarget): Command {
	return (state, dispatch) => {
		const place = target ? placeOf(state, target) : tableAt(state.selection.$from);
		if (place && columnsOf(place.table) === 1)
			return deleteTable(target)(state, dispatch);
		return editGrid(
			(grid, { row, column }) => ({
				grid: grid.map((cells) => cells.toSpliced(column, 1)),
				row,
				column: Math.min(column, grid[0].length - 2),
			}),
			target,
		)(state, dispatch);
	};
}

/** Moves a row to index `to`. */
export function moveTableRow(to: number, target?: TableTarget): Command {
	return editGrid((grid, { row, column }) => {
		if (to < 0 || to >= grid.length || to === row) return null;
		return { grid: grid.toSpliced(row, 1).toSpliced(to, 0, grid[row]), row: to, column };
	}, target);
}

/** Moves a column to index `to`. */
export function moveTableColumn(to: number, target?: TableTarget): Command {
	return editGrid((grid, { row, column }) => {
		if (to < 0 || to >= grid[0].length || to === column) return null;
		return {
			grid: grid.map((cells) =>
				cells.toSpliced(column, 1).toSpliced(to, 0, cells[column]),
			),
			row,
			column: to,
		};
	}, target);
}

export function duplicateTableRow(target?: TableTarget): Command {
	return editGrid(
		(grid, { row, column }) => ({
			grid: grid.toSpliced(row + 1, 0, grid[row]),
			row: row + 1,
			column,
		}),
		target,
	);
}

export function duplicateTableColumn(target?: TableTarget): Command {
	return editGrid(
		(grid, { row, column }) => ({
			grid: grid.map((cells) => cells.toSpliced(column + 1, 0, cells[column])),
			row,
			column: column + 1,
		}),
		target,
	);
}

/** Aligns a whole column, header included. */
export function alignTableColumn(align: ColumnAlign, target?: TableTarget): Command {
	return editGrid((grid, { row, column }, types) => {
		if (!('align' in (types.cell.spec.attrs ?? {}))) return null;
		return {
			grid: grid.map((cells) =>
				cells.with(
					column,
					cells[column].type.create(
						{ ...cells[column].attrs, align },
						cells[column].content,
					),
				),
			),
			row,
			column,
		};
	}, target);
}

/** Removes the table and leaves the caret on the line below it. */
export function deleteTable(target?: TableTarget): Command {
	return (state, dispatch) => {
		const place = target ? placeOf(state, target) : tableAt(state.selection.$from);
		if (!place) return false;
		if (!dispatch) return true;
		const tr = state.tr;
		const below = tr.doc.nodeAt(place.pos + place.table.nodeSize);
		tr.delete(place.pos, place.pos + place.table.nodeSize);
		if (below?.isTextblock) {
			tr.setSelection(TextSelection.create(tr.doc, place.pos + 1));
			dispatch(tr.scrollIntoView());
		} else
			dispatch(caretBelow(tr, Math.min(place.pos, tr.doc.content.size)).scrollIntoView());
		return true;
	};
}

/* -------------------------------------------------------------------------- */
/* Keys                                                                       */
/* -------------------------------------------------------------------------- */

function isEmptyRow(row: PMNode): boolean {
	let empty = true;
	row.forEach((cell) => {
		if (cell.content.size) empty = false;
	});
	return empty;
}

function isEmptyTable(table: PMNode): boolean {
	let empty = true;
	table.forEach((row) => {
		if (!isEmptyRow(row)) empty = false;
	});
	return empty;
}

/** Tab and Shift-Tab. Tab in the last cell starts a new row. */
export function nextTableCell(direction: -1 | 1): Command {
	return (state, dispatch, view) => {
		const place = tableAt(state.selection.$head);
		if (!place) return false;
		const columns = columnsOf(place.table);
		const index = place.row * columns + place.column + direction;
		if (index < 0) return true;
		if (index >= columns * place.table.childCount) {
			return addTableRow(1, { ...place, column: 0 })(state, dispatch, view);
		}
		dispatch?.(
			caretInCell(
				state.tr,
				place.pos,
				Math.floor(index / columns),
				index % columns,
			).scrollIntoView(),
		);
		return true;
	};
}

/**
 * Enter: the cell below. On the last row it starts a new one, and on an empty
 * last row it takes that row away and leaves the table, the way an empty bullet
 * leaves its list.
 */
export function enterInTable(): Command {
	return (state, dispatch, view) => {
		const place = tableAt(state.selection.$head);
		if (!place) return false;
		const { table, pos, row, column } = place;
		if (row < table.childCount - 1) {
			dispatch?.(caretInCell(state.tr, pos, row + 1, column).scrollIntoView());
			return true;
		}
		if (row === 0 || !isEmptyRow(table.child(row))) {
			return addTableRow(1, place)(state, dispatch, view);
		}
		if (!dispatch) return true;
		const tr = state.tr;
		// A header with nothing under it is not a table anybody wants
		if (table.childCount > 2) {
			const end = pos + table.nodeSize - 1;
			tr.delete(end - table.child(row).nodeSize, end);
		}
		const size = tr.doc.nodeAt(pos)!.nodeSize;
		dispatch(caretBelow(tr, pos + size).scrollIntoView());
		return true;
	};
}

/** The up and down arrows: the same column of the next row, or out of the table. */
function verticalArrow(direction: -1 | 1): Command {
	return (state, dispatch, view) => {
		const { $head, empty } = state.selection;
		const place = tableAt($head);
		if (!place || !empty || !view?.endOfTextblock(direction === 1 ? 'down' : 'up')) {
			return false;
		}
		const { table, pos, column } = place;
		const row = place.row + direction;
		if (row >= 0 && row < table.childCount) {
			const at = cellPos(table, pos, row, column);
			const caret = view.coordsAtPos($head.pos);
			const dom = view.nodeDOM(at);
			let target =
				at + 1 + (direction === 1 ? 0 : view.state.doc.nodeAt(at)!.content.size);
			if (dom instanceof HTMLElement) {
				const box = dom.getBoundingClientRect();
				const line = (caret.bottom - caret.top) / 2;
				const style = getComputedStyle(dom);
				const found = view.posAtCoords({
					left: caret.left,
					top:
						direction === 1
							? box.top + parseFloat(style.paddingTop) + line
							: box.bottom - parseFloat(style.paddingBottom) - line,
				});
				const $found = found && state.doc.resolve(found.pos);
				if ($found && $found.depth > 0 && $found.start() === at + 1) target = found.pos;
			}
			dispatch?.(
				state.tr.setSelection(TextSelection.create(state.doc, target)).scrollIntoView(),
			);
			return true;
		}
		if (direction === 1) {
			dispatch?.(caretBelow(state.tr, pos + table.nodeSize).scrollIntoView());
			return true;
		}
		const before = state.doc.resolve(pos).nodeBefore;
		// Something above to go to, and the browser knows the way
		if (before) return false;
		const { paragraph } = state.schema.nodes;
		if (!paragraph) return false;
		const tr = state.tr.insert(pos, paragraph.create());
		dispatch?.(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView());
		return true;
	};
}

/** Backspace and Delete at the edge of a cell stay in it. */
function deleteInCell(direction: -1 | 1): Command {
	return (state, dispatch, view) => {
		const { $head, empty } = state.selection;
		const place = tableAt($head);
		if (!place || !empty) return false;
		const at_edge =
			direction === -1
				? $head.parentOffset === 0
				: $head.parentOffset === $head.parent.content.size;
		if (!at_edge) return false;
		if (direction === -1 && isEmptyTable(place.table)) {
			return deleteTable(place)(state, dispatch, view);
		}
		return true;
	};
}

/** Select-all takes the cell first, then everything. */
function selectCell(): Command {
	return (state, dispatch) => {
		const { $from, $to } = state.selection;
		if (!tableAt($from) || !$from.sameParent($to) || !$from.parent.content.size)
			return false;
		if ($from.parentOffset === 0 && $to.pos === $from.end()) return false;
		dispatch?.(
			state.tr.setSelection(TextSelection.create(state.doc, $from.start(), $from.end())),
		);
		return true;
	};
}

function moveRowBy(direction: -1 | 1): Command {
	return (state, dispatch, view) => {
		const place = tableAt(state.selection.$from);
		if (!place) return false;
		moveTableRow(place.row + direction)(state, dispatch, view);
		return true;
	};
}

/** Keys that mean something else inside a table, by `prosemirror-keymap` name. */
export function tableKeymap(): Record<string, Command> {
	return {
		Tab: nextTableCell(1),
		'Shift-Tab': nextTableCell(-1),
		Enter: enterInTable(),
		ArrowUp: verticalArrow(-1),
		ArrowDown: verticalArrow(1),
		Backspace: deleteInCell(-1),
		Delete: deleteInCell(1),
		'Mod-a': selectCell(),
		// A row is a table's line, so the keys for a line work on it
		'Alt-ArrowUp': moveRowBy(-1),
		'Alt-ArrowDown': moveRowBy(1),
		'Shift-Alt-ArrowDown': duplicateTableRow(),
		'Shift-Alt-ArrowUp': duplicateTableRow(),
		'Mod-Enter': addTableRow(1),
		'Mod-Shift-Enter': addTableRow(-1),
		'Shift-Delete': deleteTableRow(),
	};
}

/* -------------------------------------------------------------------------- */
/* Selections across cells, and pasting                                       */
/* -------------------------------------------------------------------------- */

/**
 * Deletes a selection that crosses a cell's border: the text goes and the cells
 * stay. `null` when the selection crosses none, which any other delete handles.
 */
export function clearAcrossCells(state: EditorState): Transaction | null {
	const { $from, $to, empty } = state.selection;
	if (empty || !(state.selection instanceof TextSelection)) return null;
	const first = tableAt($from);
	const last = tableAt($to);
	if ((!first && !last) || $from.sameParent($to)) return null;
	const { tr } = state;
	const clear = ({ table, pos }: TablePlace) => {
		const spans: [number, number][] = [];
		table.descendants((node, offset) => {
			if (!node.inlineContent) return true;
			const start = pos + 1 + offset + 1;
			const from = Math.max($from.pos, start);
			const to = Math.min($to.pos, start + node.content.size);
			if (from < to) spans.push([from, to]);
			return false;
		});
		for (const [from, to] of spans.reverse()) tr.delete(from, to);
	};
	// Back to front, so every position still to be used is one that has not moved
	const same = first && last && first.pos === last.pos;
	if (last) clear(last);
	if (!same) {
		const from = first ? first.pos + first.table.nodeSize : $from.pos;
		const to = last ? last.pos : $to.pos;
		if (from < to) tr.delete(from, to);
		if (first) clear(first);
	}
	return tr.setSelection(TextSelection.near(tr.doc.resolve($from.pos)));
}

/** Inline content out of any blocks, one line each. */
function inlineOf(content: Fragment, schema: Schema): Fragment {
	const lines: Fragment[] = [];
	content.forEach((node) => {
		if (node.isInline) {
			const last = lines.pop() ?? Fragment.empty;
			lines.push(last.addToEnd(node));
		} else if (node.isTextblock) lines.push(node.content);
		else lines.push(inlineOf(node.content, schema));
	});
	const { hard_break } = schema.nodes;
	return lines
		.filter((line) => line.size)
		.reduce(
			(all, line) =>
				all.size
					? all.addToEnd(hard_break?.create() ?? schema.text(' ')).append(line)
					: line,
			Fragment.empty,
		);
}

/** A pasted table, or tab-separated text, as rows of cell contents. */
function pastedGrid(slice: Slice, text: string, schema: Schema): Fragment[][] | null {
	const rows: Fragment[][] = [];
	slice.content.descendants((node) => {
		if (node.type.spec.tableRole !== 'row') return true;
		const cells: Fragment[] = [];
		node.forEach((cell) => cells.push(inlineOf(cell.content, schema)));
		rows.push(cells);
		return false;
	});
	if (rows.length) return rows;
	if (!text.includes('\t')) return null;
	return text
		.replace(/\r\n?/g, '\n')
		.replace(/\n$/, '')
		.split('\n')
		.map((line) =>
			line
				.split('\t')
				.map((cell) => (cell ? Fragment.from(schema.text(cell)) : Fragment.empty)),
		);
}

function pasteInCell(view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
	const { state } = view;
	const types = tableTypes(state.schema);
	const place = tableAt(state.selection.$from);
	if (!types || !place) return false;
	const text = event.clipboardData?.getData('text/plain') ?? '';
	const tr = clearAcrossCells(state) ?? state.tr;
	const pasted = pastedGrid(slice, text, state.schema);

	if (pasted && (pasted.length > 1 || pasted[0].length > 1)) {
		const grid = gridOf(tr.doc.nodeAt(place.pos)!, types);
		const width = Math.max(...pasted.map((row) => row.length));
		const columns = Math.max(grid[0].length, place.column + width);
		while (grid.length < place.row + pasted.length) grid.push([]);
		for (const cells of grid) cells.push(...blank(types, columns - cells.length));
		pasted.forEach((cells, row) => {
			cells.forEach((content, column) => {
				const target = grid[place.row + row];
				const old = target[place.column + column];
				target[place.column + column] = old.type.create(old.attrs, content);
			});
		});
		replaceTable(tr, place.pos, buildTable(place.table, grid, types));
		caretInCell(
			tr,
			place.pos,
			place.row + pasted.length - 1,
			place.column + pasted[pasted.length - 1].length - 1,
		);
		view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
		return true;
	}

	// One line of text goes in the way it does anywhere else; blocks cannot
	const only = slice.content.childCount === 1 ? slice.content.firstChild : null;
	const has_html = event.clipboardData?.types.includes('text/html');
	const is_url = /^\s*https?:\/\/\S+\s*$/i.test(text);
	if (
		!pasted &&
		!tr.docChanged &&
		(is_url || (has_html && (only?.isInline || only?.isTextblock)))
	) {
		return false;
	}
	const content = pasted?.[0][0] ?? inlineOf(slice.content, state.schema);
	tr.replaceSelection(new Slice(content, 0, 0));
	view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
	return true;
}

/** Tables the edit from `before` to `after` may have changed. */
function touchedTables(before: PMNode, after: PMNode): number[] {
	const start = after.content.findDiffStart(before.content);
	const end = after.content.findDiffEnd(before.content);
	if (start === null || !end) return [];
	const found: number[] = [];
	const from = Math.min(start, end.a);
	after.nodesBetween(from, Math.max(start, end.a, from + 1), (node, pos) => {
		if (node.type.spec.tableRole === 'table') found.push(pos);
		return !node.isTextblock;
	});
	return found;
}

/**
 * Keeps tables whole: every row as long as the longest, the first one a header,
 * and text deleted across cells leaving the cells. Only this editor's own edits
 * are corrected, so two people in one table do not both correct it.
 */
export function tableEditing(): Plugin {
	const clear = (view: EditorView, text = ''): boolean => {
		const tr = clearAcrossCells(view.state);
		if (!tr) return false;
		if (text) tr.insertText(text);
		view.dispatch(tr.scrollIntoView());
		return true;
	};
	return new Plugin({
		key: tablesKey,
		appendTransaction(transactions, before, state) {
			const local = transactions.some(
				(tr) => tr.docChanged && tr.getMeta('addToHistory') !== false,
			);
			const types = tableTypes(state.schema);
			if (!local || !types) return null;
			const { tr } = state;
			for (const pos of touchedTables(before.doc, state.doc).reverse()) {
				const table = tr.doc.nodeAt(pos)!;
				replaceTable(tr, pos, buildTable(table, gridOf(table, types), types));
			}
			if (!tr.docChanged) return null;
			// Rows were rewritten around the caret, which maps to one of their edges
			const { $head } = state.selection;
			const place = state.selection.empty ? tableAt($head) : null;
			if (place) {
				const at = cellPos(tr.doc.nodeAt(place.pos)!, place.pos, place.row, place.column);
				tr.setSelection(TextSelection.create(tr.doc, at + 1 + $head.parentOffset));
			}
			return tr;
		},
		props: {
			handleKeyDown(view, event) {
				if (
					event.key !== 'Backspace' &&
					event.key !== 'Delete' &&
					event.key !== 'Enter'
				) {
					return false;
				}
				return clear(view);
			},
			handleTextInput: (view, _from, _to, text) => clear(view, text),
			handlePaste: pasteInCell,
			handleDOMEvents: {
				cut(view, event) {
					const tr = clearAcrossCells(view.state);
					if (!tr || !event.clipboardData) return false;
					event.preventDefault();
					const { dom, text } = view.serializeForClipboard(
						view.state.selection.content(),
					);
					event.clipboardData.clearData();
					event.clipboardData.setData('text/html', dom.innerHTML);
					event.clipboardData.setData('text/plain', text);
					view.dispatch(tr.scrollIntoView().setMeta('uiEvent', 'cut'));
					return true;
				},
				compositionstart(view) {
					clear(view);
					return false;
				},
			},
		},
	});
}

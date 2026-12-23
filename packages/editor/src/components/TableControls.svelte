<script lang="ts">
	import { ripple } from '@delightstack/utilities';
	import { MediaQuery } from 'svelte/reactivity';
	import type { Command } from 'prosemirror-state';
	import type { Editor } from '../core/editor.svelte.js';
	import type { EditorCommand } from '../types/index.js';
	import {
		addTableColumn,
		addTableRow,
		alignTableColumn,
		deleteTable,
		deleteTableColumn,
		deleteTableRow,
		duplicateTableColumn,
		duplicateTableRow,
		moveTableColumn,
		moveTableRow,
		tableAt,
		type TableTarget,
	} from '../core/tables.js';
	import { icons } from '../core/icons.js';
	import { portal } from './portal.js';
	import { surfaceIn, surfaceOut } from './motion.js';
	import CommandMenu from './CommandMenu.svelte';

	interface Props {
		editor: Editor;
		/** The editor wrapper element the controls position against */
		container: HTMLElement;
	}

	let { editor, container }: Props = $props();

	type Axis = 'row' | 'column';

	/** Everything drawn, measured together against the container. */
	interface Layout {
		target: TableTarget;
		rows: number;
		columns: number;
		table: Box;
		/** The pointed-at row and column, each across the whole table */
		row: Box;
		column: Box;
		/** Where *Add column* starts */
		add_column: number;
		near_end: { row: boolean; column: boolean };
	}
	interface Box {
		left: number;
		top: number;
		width: number;
		height: number;
	}

	/** How far outside a table its controls reach, in pixels */
	const REACH = 28;
	/** How much room *Add column* takes past the table. */
	const ADD_WIDTH = 24;
	const DRAG_THRESHOLD = 5;

	// A finger has no hover, so the controls follow the caret instead
	const touch = new MediaQuery('(hover: none)');

	let layout = $state<Layout | null>(null);
	let menu = $state<{ axis: Axis; left: number; top: number } | null>(null);
	let selected = $state(-1);
	let menu_el = $state<HTMLElement | null>(null);
	let controls_el = $state<HTMLElement | null>(null);
	let drag = $state<{
		axis: Axis;
		start: number;
		moved: boolean;
		/** The index the row or column would land at, `null` where it is */
		to: number | null;
		line: Box | null;
	} | null>(null);
	let suppress_click = false;
	let point: { x: number; y: number } | null = null;

	function tableElement(pos: number): HTMLTableElement | null {
		const dom = editor.view?.nodeDOM(pos);
		if (dom instanceof HTMLTableElement) return dom;
		return dom instanceof HTMLElement ? dom.querySelector('table') : null;
	}

	/** The table under the pointer, its margin of controls included. */
	function targetAt(x: number, y: number): TableTarget | null {
		const view = editor.view;
		if (!view) return null;
		for (const element of Array.from(view.dom.querySelectorAll('table'))) {
			const box = element.getBoundingClientRect();
			if (
				x < box.left - REACH ||
				x > box.right + REACH ||
				y < box.top - REACH ||
				y > box.bottom + REACH
			) {
				continue;
			}
			const rows = Array.from<HTMLTableRowElement>(element.rows);
			const row = indexAt(rows, y, 'row');
			const cells = Array.from<HTMLTableCellElement>(rows[row]?.cells ?? []);
			if (!cells.length) return null;
			const place = tableAt(view.state.doc.resolve(view.posAtDOM(cells[0], 0)));
			return place && { pos: place.pos, row, column: indexAt(cells, x, 'column') };
		}
		return null;
	}

	/** The row or column at a viewport coordinate, the nearest one when outside. */
	function indexAt(elements: Element[], at: number, axis: Axis): number {
		const found = elements.findIndex((element) => {
			const box = element.getBoundingClientRect();
			return at < (axis === 'row' ? box.bottom : box.right);
		});
		return found < 0 ? elements.length - 1 : found;
	}

	function caretTarget(): TableTarget | null {
		if (!editor.focused) return null;
		const place = tableAt(editor.state.selection.$head);
		return place && { pos: place.pos, row: place.row, column: place.column };
	}

	function measure(target: TableTarget | null) {
		const element = target && tableElement(target.pos);
		const row_el = element?.rows[target!.row];
		const cell_el = row_el?.cells[target!.column];
		if (!target || !element || !row_el || !cell_el) {
			layout = null;
			return;
		}
		const origin = container.getBoundingClientRect();
		const table = element.getBoundingClientRect();
		const row = row_el.getBoundingClientRect();
		const cell = cell_el.getBoundingClientRect();
		const box = (left: number, top: number, width: number, height: number): Box => ({
			left: left - origin.left,
			top: top - origin.top,
			width,
			height,
		});
		const rows = element.rows.length;
		const columns = row_el.cells.length;
		layout = {
			target,
			rows,
			columns,
			table: box(table.left, table.top, table.width, table.height),
			// Over the table's edge when it runs to the window's
			add_column: Math.min(table.right, window.innerWidth - ADD_WIDTH) - origin.left,
			row: box(table.left, row.top, table.width, row.height),
			column: box(cell.left, table.top, cell.width, table.height),
			near_end: {
				row: touch.current || target.row === rows - 1,
				column: touch.current || target.column === columns - 1,
			},
		};
	}

	function refresh() {
		if (!editor.editable || editor.view?.isDestroyed) {
			layout = null;
			return;
		}
		if (menu || drag) return;
		if (touch.current) measure(caretTarget());
		else measure(point && targetAt(point.x, point.y));
	}

	let frame = 0;
	function schedule() {
		if (!frame) {
			frame = requestAnimationFrame(() => {
				frame = 0;
				refresh();
			});
		}
	}
	$effect(() => {
		schedule();
		const off = editor.on('transaction', schedule);
		return () => {
			off();
			cancelAnimationFrame(frame);
			frame = 0;
		};
	});
	$effect(() => {
		void editor.focused;
		schedule();
	});

	const actions = $derived.by((): (EditorCommand & { command: Command })[] => {
		if (!menu || !layout) return [];
		const { target, rows, columns } = layout;
		const { row, column } = target;
		const item = (
			label: string,
			icon: string,
			command: Command,
			group = '',
		): EditorCommand & { command: Command } => ({
			name: label,
			label,
			icon,
			group,
			command,
			run: () => false,
		});
		if (menu.axis === 'row') {
			return [
				item('Insert above', icons.row_above, addTableRow(-1, target)),
				item('Insert below', icons.row_below, addTableRow(1, target)),
				...(row > 0
					? [item('Move up', icons.arrow_up, moveTableRow(row - 1, target))]
					: []),
				...(row < rows - 1
					? [item('Move down', icons.arrow_down, moveTableRow(row + 1, target))]
					: []),
				item('Duplicate', icons.duplicate, duplicateTableRow(target)),
				item('Delete row', icons.trash, deleteTableRow(target)),
				item('Delete table', icons.trash, deleteTable(target)),
			];
		}
		return [
			item('Align left', icons.align_left, alignTableColumn('left', target)),
			item('Align center', icons.align_center, alignTableColumn('center', target)),
			item('Align right', icons.align_right, alignTableColumn('right', target)),
			item('Insert left', icons.column_before, addTableColumn(-1, target)),
			item('Insert right', icons.column_after, addTableColumn(1, target)),
			...(column > 0
				? [item('Move left', icons.arrow_left, moveTableColumn(column - 1, target))]
				: []),
			...(column < columns - 1
				? [item('Move right', icons.arrow_right, moveTableColumn(column + 1, target))]
				: []),
			item('Duplicate', icons.duplicate, duplicateTableColumn(target)),
			item('Delete column', icons.trash, deleteTableColumn(target)),
		];
	});

	function run(command: Command) {
		const view = editor.view;
		if (!view) return;
		command(view.state, view.dispatch, view);
		view.focus();
	}

	function pick(item: EditorCommand) {
		const { command } = item as EditorCommand & { command: Command };
		closeMenu();
		run(command);
		schedule();
	}

	function openMenu(axis: Axis, handle: HTMLElement) {
		const box = handle.getBoundingClientRect();
		selected = -1;
		menu = { axis, left: box.left, top: box.bottom + 4 };
	}

	function closeMenu() {
		menu = null;
		schedule();
	}

	const menu_position = $derived.by(() => {
		if (!menu) return null;
		const width = menu_el?.offsetWidth ?? 256;
		const height = menu_el?.offsetHeight ?? 304;
		const left = Math.max(8, Math.min(menu.left, window.innerWidth - width - 8));
		const top = Math.max(8, Math.min(menu.top, window.innerHeight - height - 8));
		return { left, top };
	});

	/* ---- dragging a handle moves its row or column ---- */

	function startDrag(event: PointerEvent, axis: Axis) {
		if (event.button !== 0) return;
		// The caret, and the keyboard on a phone, stay where they are
		event.preventDefault();
		suppress_click = false;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		drag = {
			axis,
			start: axis === 'row' ? event.clientY : event.clientX,
			moved: false,
			to: null,
			line: null,
		};
	}

	function moveDrag(event: PointerEvent) {
		if (!drag || !layout) return;
		const { axis } = drag;
		const at = axis === 'row' ? event.clientY : event.clientX;
		if (!drag.moved && Math.abs(at - drag.start) < DRAG_THRESHOLD) return;
		drag.moved = true;
		menu = null;
		const element = tableElement(layout.target.pos);
		if (!element) return;
		const elements = Array.from<HTMLElement>(
			(axis === 'row'
				? element.rows
				: element.rows[0].cells) as HTMLCollectionOf<HTMLElement>,
		);
		const boxes = elements.map((one) => one.getBoundingClientRect());
		const from = axis === 'row' ? layout.target.row : layout.target.column;
		// The gap nearest the pointer, counted before the row is taken out
		let gap = boxes.findIndex((box) =>
			axis === 'row' ? at < box.top + box.height / 2 : at < box.left + box.width / 2,
		);
		if (gap < 0) gap = boxes.length;
		const to = gap > from ? gap - 1 : gap;
		drag.to = to === from ? null : to;
		const origin = container.getBoundingClientRect();
		const edge = boxes[Math.min(gap, boxes.length - 1)];
		const after = gap === boxes.length;
		const { table } = layout;
		drag.line =
			drag.to === null
				? null
				: axis === 'row'
					? {
							left: table.left,
							top: (after ? edge.bottom : edge.top) - origin.top - 1,
							width: table.width,
							height: 2,
						}
					: {
							left: (after ? edge.right : edge.left) - origin.left - 1,
							top: table.top,
							width: 2,
							height: table.height,
						};
	}

	function endDrag(cancelled = false) {
		const ended = drag;
		drag = null;
		if (!ended || !layout) return;
		suppress_click = ended.moved;
		if (cancelled || ended.to === null) return;
		const move = ended.axis === 'row' ? moveTableRow : moveTableColumn;
		run(move(ended.to, layout.target));
		schedule();
	}

	function clickHandle(event: MouseEvent, axis: Axis) {
		if (suppress_click) {
			suppress_click = false;
			return;
		}
		if (menu?.axis === axis) closeMenu();
		else openMenu(axis, event.currentTarget as HTMLElement);
	}

	const style = (box: Box) =>
		`left: ${box.left}px; top: ${box.top}px; inline-size: ${box.width}px; block-size: ${box.height}px;`;
</script>

<svelte:window
	onpointermove={(event) => {
		if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
		point = { x: event.clientX, y: event.clientY };
		schedule();
	}}
	onscrollcapture={(event) => {
		if (event.target instanceof Node && menu_el?.contains(event.target)) return;
		if (menu) closeMenu();
		else schedule();
	}}
	onresize={() => {
		if (menu) closeMenu();
		else schedule();
	}}
	onpointerdown={(event) => {
		if (!menu || !(event.target instanceof Node)) return;
		if (menu_el?.contains(event.target) || controls_el?.contains(event.target)) return;
		closeMenu();
	}}
	onkeydowncapture={(event) => {
		if (!menu) return;
		const count = actions.length;
		if (event.key === 'Escape') {
			closeMenu();
			editor.focus();
		} else if (event.key === 'ArrowDown') selected = (selected + 1) % count;
		else if (event.key === 'ArrowUp') selected = (selected <= 0 ? count : selected) - 1;
		else if (event.key === 'Enter' && actions[selected]) pick(actions[selected]);
		else return;
		event.preventDefault();
		event.stopPropagation();
	}} />

{#snippet handle(axis: Axis, box: Box)}
	<button
		type="button"
		class="handle {axis}"
		class:active={menu?.axis === axis || (drag?.moved && drag.axis === axis)}
		class:dragging={drag?.moved}
		style:left="{axis === 'row' ? box.left : box.left + box.width / 2}px"
		style:top="{axis === 'row' ? box.top + box.height / 2 : box.top}px"
		aria-label={axis === 'row'
			? 'Row actions (drag to move)'
			: 'Column actions (drag to move)'}
		aria-haspopup="listbox"
		aria-expanded={menu?.axis === axis}
		onpointerdown={(event) => startDrag(event, axis)}
		onpointermove={moveDrag}
		onpointerup={() => endDrag()}
		onpointercancel={() => endDrag(true)}
		onmousedown={(event) => event.preventDefault()}
		onclick={(event) => clickHandle(event, axis)}>
		<span class="pill" {@attach ripple()}>{@html icons.drag}</span>
	</button>
{/snippet}

{#if layout}
	{@const { table, row, column, add_column, near_end, target, rows, columns } = layout}
	<div class="controls" contenteditable="false" bind:this={controls_el}>
		{#if menu || drag?.moved}
			<div
				class="picked"
				style={style((menu?.axis ?? drag?.axis) === 'row' ? row : column)}>
			</div>
		{/if}
		{#if drag?.line}
			<div class="line" style={style(drag.line)}></div>
		{/if}
		{@render handle('column', column)}
		{@render handle('row', row)}
		{#if near_end.column && !drag}
			<button
				type="button"
				class="add column"
				aria-label="Add column"
				style:left="{add_column}px"
				style:top="{table.top}px"
				style:block-size="{table.height}px"
				onmousedown={(event) => event.preventDefault()}
				onclick={() => run(addTableColumn(1, { ...target, column: columns - 1 }))}>
				<span class="bar" {@attach ripple()}>{@html icons.plus}</span>
			</button>
		{/if}
		{#if near_end.row && !drag}
			<button
				type="button"
				class="add row"
				aria-label="Add row"
				style:left="{table.left}px"
				style:top="{table.top + table.height}px"
				style:inline-size="{table.width}px"
				onmousedown={(event) => event.preventDefault()}
				onclick={() => run(addTableRow(1, { ...target, row: rows - 1 }))}>
				<span class="bar" {@attach ripple()}>{@html icons.plus}</span>
			</button>
		{/if}
	</div>
{/if}

{#if menu && menu_position}
	<div
		class="menu-wrap"
		in:surfaceIn={{ origin: 'top left' }}
		out:surfaceOut
		style:left="{menu_position.left}px"
		style:top="{menu_position.top}px"
		bind:this={menu_el}
		use:portal>
		<CommandMenu
			items={actions}
			{selected}
			onhover={(index) => (selected = index)}
			onpick={pick} />
	</div>
{/if}

<style>
	.controls {
		--accent: var(--action, var(--color-primary));
		position: absolute;
		inset: 0;
		z-index: 6;
		pointer-events: none;
	}

	button {
		position: absolute;
		display: grid;
		padding: 0;
		border: 0;
		background: none;
		color: var(--color-text-muted, color-mix(in oklab, currentColor 60%, transparent));
		cursor: pointer;
		pointer-events: auto;

		&:focus-visible {
			outline: none;

			.pill,
			.bar {
				outline: 2px solid var(--accent);
				outline-offset: 1px;
			}
		}
	}

	.pill,
	.bar {
		--radius-own: 5px;
		position: relative;
		display: grid;
		place-items: center;
		overflow: hidden;
		border: 1px solid
			var(--color-border, color-mix(in oklab, currentColor 20%, transparent));
		border-radius: var(--radius-own);
		background: var(--color-surface, Canvas);
		/* Colors fade out and snap in (the hover rule leaves them off) */
		transition:
			background-color 300ms,
			color 300ms,
			border-color 300ms,
			scale 200ms var(--ease-out, ease);

		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-own) * 2);
		}

		:global(svg) {
			inline-size: 12px;
			block-size: 12px;
		}
	}

	/* A small mark on the table's edge with a full-size target around it */
	.handle {
		place-items: center;
		translate: -50% -50%;
		cursor: grab;
		touch-action: none;

		&.row {
			inline-size: 24px;
			block-size: 28px;

			.pill {
				inline-size: 14px;
				block-size: 22px;
			}
		}

		&.column {
			inline-size: 28px;
			block-size: 24px;

			.pill {
				inline-size: 22px;
				block-size: 14px;

				:global(svg) {
					rotate: 90deg;
				}
			}
		}

		&:active,
		&.dragging {
			cursor: grabbing;
		}

		@media (pointer: coarse) {
			&.row {
				inline-size: 32px;
				block-size: 40px;
			}

			&.column {
				inline-size: 40px;
				block-size: 32px;
			}
		}
	}

	.add {
		&.column {
			inline-size: 24px;
			padding-inline: 4px;
		}

		&.row {
			block-size: 24px;
			padding-block: 4px;
		}

		.bar {
			opacity: 0.75;
		}
	}

	button:hover,
	button.active {
		color: var(--color-text, currentColor);

		.pill,
		.bar {
			opacity: 1;
			border-color: var(--accent);
			background: color-mix(in oklab, var(--accent) 16%, var(--color-surface, Canvas));
			transition: scale 200ms var(--ease-out, ease);
		}
	}

	button:active .pill {
		scale: 0.88;
	}

	button:active .bar {
		scale: 0.97 0.94;
	}

	.picked {
		position: absolute;
		border-radius: 3px;
		outline: 2px solid var(--accent);
		outline-offset: -1px;
		background: oklch(from var(--accent) l c h / 0.08);
	}

	.line {
		position: absolute;
		border-radius: 1px;
		background: var(--accent);
	}

	.menu-wrap {
		position: fixed;
		z-index: 50;
	}

	@media (prefers-reduced-motion: reduce) {
		button:active .pill,
		button:active .bar {
			scale: none;
		}
	}
</style>

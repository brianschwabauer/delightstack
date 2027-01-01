// @vitest-environment happy-dom

/**
 * Dragging a Tree's rows: where a drop says it lands, which nodes it says move, and what never
 * starts or finishes one. happy-dom has no layout, so the rows here are a column of 30px ones.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Tree from './Tree.svelte';

const ROW = 30;

beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations = () => [];
	proto.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve() });
	proto.showPopover = () => {};
	proto.getBoundingClientRect = function (this: HTMLElement) {
		const items = Array.from(document.querySelectorAll('li[data-node-id]'));
		const item = this.closest('li[data-node-id]');
		const top = item ? items.indexOf(item) * ROW : 0;
		const rows = this.matches('.row')
			? 1
			: this.querySelectorAll('li[data-node-id]').length + (item ? 1 : 0);
		return new DOMRect(0, top, 200, rows * ROW);
	};
	Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
		get(this: HTMLElement) {
			return this.getBoundingClientRect().height;
		},
	});
	Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { get: () => 200 });
});

let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted) unmount(component);
	mounted = [];
	document.body.innerHTML = '';
});

const DATA = [
	{
		id: 'trip',
		label: 'Trip',
		children: [
			{ id: 'plan', label: 'Plan' },
			{ id: 'photos', label: 'Photos' },
		],
	},
	{ id: 'recipes', label: 'Recipes', children: [{ id: 'soup', label: 'Soup' }] },
	{ id: 'todo', label: 'To do' },
	{ id: 'locked', label: 'Locked', disabled: true },
];

/** A tree with Trip open, and every drop it reports, as "grabbed [moved] position target" */
function mountTree(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	const drops: string[] = [];
	const ids = (nodes: { id: string }[]) => nodes.map((node) => node.id).join(',');
	mounted.push(
		mount(Tree, {
			target,
			props: {
				id: 't',
				data: DATA,
				expanded: ['trip'],
				draggable: true,
				ondrop: ({ node, nodes, target, position }) =>
					drops.push(`${node.id} [${ids(nodes)}] ${position} ${target.id}`),
				...props,
			},
		}),
	);
	flushSync();
	return drops;
}

const row = (id: string) =>
	document.querySelector<HTMLElement>(`[data-node-id="${id}"] > .row`)!;

function fire(type: string, target: EventTarget, x: number, y: number) {
	target.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			clientX: x,
			clientY: y,
			button: 0,
			isPrimary: true,
			pointerId: 1,
			pointerType: 'mouse',
		}),
	);
	flushSync();
}

/** Press a row and take it `dy` down and `dx` across; returns letting go */
function drag(id: string, dy: number, dx = 0, from: Element = row(id)) {
	const y = row(id).getBoundingClientRect().top + ROW / 2;
	fire('pointerdown', from, 100, y);
	// (the first move picks it up, the rest move it)
	for (const part of [0.5, 1])
		fire('pointermove', window, 100 + dx * part, y + dy * part);
	return () => fire('pointerup', window, 100 + dx, y + dy);
}

describe('Tree drag and drop', () => {
	it('reports the row above the gap', () => {
		const drops = mountTree();
		drag('todo', -2 * ROW)();
		expect(drops).toEqual(['todo [todo] after plan']);
	});

	it('goes into a node that takes children, resting on its middle', () => {
		const drops = mountTree();
		const let_go = drag('todo', -0.5 * ROW);
		expect(row('recipes').parentElement!.classList.contains('drop-inside')).toBe(true);
		let_go();
		expect(drops).toEqual(['todo [todo] inside recipes']);
	});

	it('pulled sideways, goes a level out', () => {
		const drops = mountTree();
		drag('photos', 2, -50)();
		expect(drops).toEqual(['photos [photos] after trip']);
	});

	it('reports nothing where the node already is', () => {
		const drops = mountTree();
		drag('plan', 0.2 * ROW)();
		expect(drops).toEqual([]);
	});

	it('moves the selected nodes together, each section with what is in it', () => {
		const drops = mountTree({
			selectable: true,
			multi_select: true,
			selected: ['trip', 'plan', 'recipes'],
		});
		drag('recipes', ROW)();
		expect(drops).toEqual(['recipes [trip,recipes] after todo']);
	});

	it('moves only the grabbed node when it is not selected', () => {
		const drops = mountTree({
			selectable: true,
			multi_select: true,
			selected: ['plan', 'photos'],
		});
		drag('todo', -2 * ROW)();
		expect(drops).toEqual(['todo [todo] after plan']);
	});

	it("'siblings' keeps a node in its own list", () => {
		const drops = mountTree({ draggable: 'siblings' });
		drag('plan', 5 * ROW)();
		expect(drops).toEqual(['plan [plan] after photos']);
	});

	it('puts the row back on Escape', () => {
		const drops = mountTree();
		const let_go = drag('todo', -3 * ROW);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		let_go();
		expect(drops).toEqual([]);
	});

	it("doesn't drag a disabled node, or from a control in a row", () => {
		const drops = mountTree();
		drag('locked', -3 * ROW)();
		drag('trip', 4 * ROW, 0, row('trip').querySelector('.chevron')!)();
		expect(drops).toEqual([]);
	});
});

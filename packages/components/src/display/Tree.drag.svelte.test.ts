// @vitest-environment happy-dom

/**
 * Dragging a Tree's rows: where a drop says it lands, which nodes it says move, and what never
 * starts or finishes one. happy-dom has no layout, so the rows here are a column of 30px ones.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Tree, { type TreeDrop } from './Tree.svelte';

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
afterEach(async () => {
	// (a drag swallows the click it ends with, until the next task)
	await new Promise((resolve) => setTimeout(resolve));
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
let tree: { moveNode: (id: string, direction: 'up' | 'down' | 'in' | 'out') => boolean };
function mountTree(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	const drops: string[] = [];
	const ids = (nodes: { id: string }[]) => nodes.map((node) => node.id).join(',');
	tree = mount(Tree, {
		target,
		props: {
			id: 't',
			data: DATA,
			expanded: ['trip'],
			draggable: true,
			ondrop: ({ node, nodes, target, position, copy }) =>
				drops.push(
					`${copy ? 'copy of ' : ''}${node.id} [${ids(nodes)}] ${position} ${target.id}`,
				),
			...props,
		},
	});
	mounted.push(tree);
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

	it('puts a refused place to no use', () => {
		const drops = mountTree({ can_drop: ({ target }: TreeDrop) => target.id !== 'plan' });
		drag('todo', -2 * ROW)();
		expect(drops).toEqual([]);
		drag('todo', -ROW)();
		expect(drops).toEqual(['todo [todo] after trip']);
	});

	it('marks a node that refuses what is over it', () => {
		mountTree({ can_drop: ({ position }: TreeDrop) => position !== 'inside' });
		const let_go = drag('todo', -ROW / 2);
		const over = document.querySelector('.drop-inside');
		expect(over?.classList.contains('drop-refused')).toBe(true);
		let_go();
	});
});

describe('Tree: Alt drops a copy', () => {
	const alt = (type: string) => {
		window.dispatchEvent(new KeyboardEvent(type, { key: 'Alt', cancelable: true }));
		flushSync();
	};

	it('of the row, which stays where it is', () => {
		const drops = mountTree({ drag_copies: true });
		const let_go = drag('todo', -2 * ROW);
		expect(row('todo').style.opacity).toBe('0');
		alt('keydown');
		expect(row('todo').style.opacity).toBe('');
		let_go();
		expect(drops).toEqual(['copy of todo [todo] after plan']);
	});

	it('and lands on the copy that ondrop names', async () => {
		const extra = { id: 'new', label: 'New' };
		const data = $state([...DATA]);
		mountTree({
			drag_copies: true,
			get data() {
				return data;
			},
			ondrop: () => {
				data.unshift({ id: 'other', label: 'Other' }, extra);
				return 'new';
			},
		});
		const let_go = drag('todo', -2 * ROW);
		alt('keydown');
		let_go();
		await tick();
		await tick();
		expect(row('new').style.opacity).toBe('0');
		expect(row('other').style.opacity).toBe('');
	});

	it('only while it is held', () => {
		const drops = mountTree({ drag_copies: true });
		const let_go = drag('todo', -2 * ROW);
		alt('keydown');
		alt('keyup');
		let_go();
		expect(drops).toEqual(['todo [todo] after plan']);
	});

	it('right beside the row too, but not in itself', () => {
		const drops = mountTree({ drag_copies: true, expanded: ['trip', 'recipes'] });
		let let_go = drag('todo', 6);
		alt('keydown');
		let_go();
		expect(drops).toEqual(['copy of todo [todo] after recipes']);
		let_go = drag('trip', 1.5 * ROW);
		alt('keydown');
		let_go();
		expect(drops).toHaveLength(1);
	});

	it('only in a tree that takes copies', () => {
		const drops = mountTree();
		const let_go = drag('todo', -2 * ROW);
		alt('keydown');
		let_go();
		expect(drops).toEqual(['todo [todo] after plan']);
	});
});

describe('Tree: Alt and the arrows', () => {
	/** Puts the cursor on a row, presses Alt with an arrow, and says whether the key was taken */
	function press(id: string, key: string) {
		row(id).click();
		const e = new KeyboardEvent('keydown', {
			key,
			altKey: true,
			bubbles: true,
			cancelable: true,
		});
		document.querySelector('[role="tree"]')!.dispatchEvent(e);
		flushSync();
		return e.defaultPrevented;
	}
	const STAYS = { selectable: true, expanded: ['trip', 'recipes'] };

	it('moves a node among the ones around it', () => {
		const drops = mountTree(STAYS);
		press('photos', 'ArrowUp');
		press('plan', 'ArrowDown');
		press('recipes', 'ArrowDown');
		expect(drops).toEqual([
			'photos [photos] before plan',
			'plan [plan] after photos',
			'recipes [recipes] after todo',
		]);
	});

	it('moves it into the node above, and out of the one it is in', () => {
		const drops = mountTree(STAYS);
		press('todo', 'ArrowRight');
		press('soup', 'ArrowLeft');
		expect(drops).toEqual(['todo [todo] inside recipes', 'soup [soup] after recipes']);
	});

	it('moves the selected nodes of its list together', () => {
		const drops = mountTree({ ...STAYS, multi_select: true });
		row('plan').click();
		row('photos').dispatchEvent(
			new MouseEvent('click', { bubbles: true, ctrlKey: true }),
		);
		flushSync();
		tree.moveNode('photos', 'out');
		expect(drops).toEqual(['photos [plan,photos] after trip']);
	});

	it('stops at the ends, and where it is refused, and still takes the key', () => {
		const drops = mountTree({ ...STAYS, can_drop: () => false });
		expect(press('trip', 'ArrowUp')).toBe(true);
		expect(press('trip', 'ArrowLeft')).toBe(true);
		expect(press('todo', 'ArrowUp')).toBe(true);
		expect(drops).toEqual([]);
	});

	it("keeps to its own list with 'siblings'", () => {
		const drops = mountTree({ ...STAYS, draggable: 'siblings' });
		press('todo', 'ArrowRight');
		press('soup', 'ArrowLeft');
		press('todo', 'ArrowUp');
		expect(drops).toEqual(['todo [todo] before recipes']);
	});
});

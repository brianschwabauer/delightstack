// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import Tree from './Tree.svelte';

// happy-dom has no Web Animations API; the rows' ripple uses it. The stubs only
// keep it runnable.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve() });
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const DATA = [
	{
		id: 'fruits',
		label: 'Fruits',
		children: [
			{ id: 'apple', label: 'Apple' },
			{ id: 'pear', label: 'Pear' },
		],
	},
	{ id: 'bread', label: 'Bread' },
];

function render(props: ComponentProps<typeof Tree>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Tree, { target, props });
	flushSync();
	return target.querySelector<HTMLElement>('[role="tree"]')!;
}
const row = (tree: HTMLElement, id: string) =>
	tree.querySelector<HTMLElement>(`[data-node-id="${id}"] > .row`)!;
const key = (tree: HTMLElement, k: string) => {
	tree.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
	flushSync();
};
const settle = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

describe('Tree cursor', () => {
	// Focus stayed on the aria-hidden chevron or checkbox, and the keys went on
	// from the row the cursor was on before.
	it('hands focus to the tree when a chevron or checkbox takes it, with the cursor on that row', () => {
		const tree = render({
			id: 't',
			data: DATA,
			selectable: true,
			checkboxes: true,
			expanded: ['fruits'],
		});
		row(tree, 'pear').click();
		flushSync();
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-pear');

		row(tree, 'fruits').querySelector<HTMLButtonElement>('.chevron')!.focus();
		flushSync();
		expect(document.activeElement).toBe(tree);
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-fruits');

		row(tree, 'bread').querySelector<HTMLButtonElement>('.checkbox')!.focus();
		flushSync();
		expect(document.activeElement).toBe(tree);
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-bread');
	});

	// The cursor stayed on a row the app had hidden, and the next arrow started
	// over from the first row.
	it('moves on from the nearest open row when the app closes the branch holding the cursor', () => {
		const props = $state({ id: 't', data: DATA, expanded: ['fruits'] });
		const tree = render(props);
		tree.focus();
		row(tree, 'pear').click();
		flushSync();
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-pear');
		props.expanded = [];
		flushSync();
		key(tree, 'ArrowDown');
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-bread');
	});
});

describe('Tree lazy children', () => {
	// Any finished load counted as children, so a node whose load found nothing
	// kept its chevron and sat "expanded" over nothing.
	it('makes a node whose children load empty a leaf, not an open branch', async () => {
		const expands: boolean[] = [];
		const tree = render({
			data: [
				{ id: 'box', label: 'Box' },
				{ id: 'shelf', label: 'Shelf' },
			],
			load_children: async () => [],
			onexpand: (d: { expanded: boolean }) => expands.push(d.expanded),
		});
		const item = tree.querySelector<HTMLElement>('[data-node-id="box"]')!;
		expect(item.getAttribute('aria-expanded')).toBe('false');
		row(tree, 'box').querySelector<HTMLButtonElement>('.chevron')!.click();
		await settle();
		expect(item.hasAttribute('aria-expanded')).toBe(false);
		expect(item.classList.contains('expanded')).toBe(false);
		expect(expands).toEqual([]);
		expect(row(tree, 'box').querySelector('.chevron svg')).toBeNull();
	});
});

describe('Tree lazy children, collapsed while loading', () => {
	// The node opened when its children arrived, though the user had closed it
	// again while they loaded.
	it('keeps a node closed that was collapsed while its children loaded', async () => {
		const loads: ((children: { id: string; label: string }[]) => void)[] = [];
		const props = $state({
			id: 't',
			data: [
				{ id: 'box', label: 'Box' },
				{ id: 'shelf', label: 'Shelf' },
				{ id: 'crate', label: 'Crate' },
			],
			expanded: [] as string[],
			load_children: () =>
				new Promise<{ id: string; label: string }[]>((done) => loads.push(done)),
		});
		const tree = render(props);
		const chevron = (id: string) =>
			row(tree, id).querySelector<HTMLButtonElement>('.chevron')!;
		const spinning = (id: string) => !!row(tree, id).querySelector('.chevron .spinner');
		const item = tree.querySelector<HTMLElement>('[data-node-id="box"]')!;

		// Open, then close again before the children arrive
		chevron('box').click();
		flushSync();
		expect(loads).toHaveLength(1);
		expect(spinning('box')).toBe(true);
		chevron('box').click();
		flushSync();
		expect(spinning('box')).toBe(false);
		loads[0]([{ id: 'thing', label: 'Thing' }]);
		await settle();
		expect(props.expanded).toEqual([]);
		expect(item.getAttribute('aria-expanded')).toBe('false');
		expect(tree.querySelector('[data-node-id="thing"]')).toBeNull();

		// The next open uses the loaded children, without loading again
		chevron('box').click();
		await settle();
		expect(loads).toHaveLength(1);
		expect(props.expanded).toEqual(['box']);

		// ← withdraws a pending open too, and a second → doesn't
		tree.focus();
		row(tree, 'shelf').click();
		flushSync();
		key(tree, 'ArrowRight');
		key(tree, 'ArrowRight');
		expect(loads).toHaveLength(2);
		expect(spinning('shelf')).toBe(true);
		key(tree, 'ArrowLeft');
		expect(spinning('shelf')).toBe(false);
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-shelf');
		loads[1]([{ id: 'book', label: 'Book' }]);
		await settle();
		expect(props.expanded).toEqual(['box']);

		// A third click while it still loads asks for the open again
		chevron('crate').click();
		chevron('crate').click();
		chevron('crate').click();
		flushSync();
		expect(loads).toHaveLength(3);
		loads[2]([{ id: 'lid', label: 'Lid' }]);
		await settle();
		expect(props.expanded).toEqual(['box', 'crate']);
	});
});

describe('Tree hover', () => {
	// The hover look came from mouseenter, which a tap fires too, so the row
	// stayed "hovered" until something else was touched.
	it('takes no hover look from a touch', () => {
		const tree = render({
			data: [
				{ id: 'a', label: 'A' },
				{ id: 'b', label: 'B' },
			],
			selectable: true,
			selected: ['a'],
		});
		const enter = (pointerType: string) =>
			row(tree, 'b').dispatchEvent(new PointerEvent('pointerenter', { pointerType }));
		enter('touch');
		flushSync();
		expect(row(tree, 'b').classList.contains('adj-top')).toBe(false);
		enter('mouse');
		flushSync();
		expect(row(tree, 'b').classList.contains('adj-top')).toBe(true);
	});
});

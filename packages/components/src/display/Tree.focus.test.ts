// @vitest-environment happy-dom

/**
 * A click makes its row the tree's active one. Focusing the tree by pointer makes the first row
 * active, and a click used to select a row without moving it there, so keys that act on the
 * active row (an app's Delete, the arrows) started from the first row instead of the clicked one.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Tree from './Tree.svelte';

// happy-dom has no Web Animations API; the rows' ripple uses it on Enter. The
// stubs only keep it runnable.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve() });
	}
});

let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted) unmount(component);
	mounted = [];
	document.body.innerHTML = '';
});

const DATA = [
	{ id: 'a', label: 'One' },
	{ id: 'b', label: 'Two' },
	{ id: 'c', label: 'Three' },
];

function mountTree(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(Tree, { target, props: { id: 't', data: DATA, selectable: true, ...props } }),
	);
	flushSync();
	return target.querySelector<HTMLElement>('[role="tree"]')!;
}

const row = (tree: HTMLElement, id: string) =>
	tree.querySelector<HTMLElement>(`[data-node-id="${id}"] .row`)!;

describe('Tree active row', () => {
	it('follows a click, after a pointer focus made the first row active', () => {
		const tree = mountTree();
		tree.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		tree.focus();
		flushSync();
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-a');
		row(tree, 'c').click();
		flushSync();
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-c');
		expect(tree.querySelector('[data-node-id="c"]')!.getAttribute('aria-selected')).toBe(
			'true',
		);
	});

	it('moves on from the clicked row with the arrow keys', () => {
		const tree = mountTree();
		tree.focus();
		row(tree, 'b').click();
		flushSync();
		tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		flushSync();
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-c');
	});
});

describe('Tree keys from a focused chevron', () => {
	it('Enter acts on the cursor row after the arrows moved it', () => {
		const tree = mountTree();
		// A clicked chevron keeps DOM focus inside row "a"
		const chevron = row(tree, 'a').querySelector<HTMLButtonElement>('.chevron')!;
		chevron.focus();
		flushSync();
		chevron.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		flushSync();
		expect(tree.getAttribute('aria-activedescendant')).toBe('t-node-b');
		chevron.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		flushSync();
		const selected = (id: string) =>
			tree.querySelector(`[data-node-id="${id}"]`)!.getAttribute('aria-selected');
		expect(selected('b')).toBe('true');
		expect(selected('a')).toBe('false');
	});
});

describe('Tree drag and drop', () => {
	it('clears the drop marker when the drag leaves the row', () => {
		const tree = mountTree({ draggable: true });
		const item = (id: string) =>
			tree.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
		row(tree, 'a').dispatchEvent(new Event('dragstart', { bubbles: true }));
		row(tree, 'b').dispatchEvent(
			new Event('dragover', { bubbles: true, cancelable: true }),
		);
		flushSync();
		const marked = () =>
			['drop-before', 'drop-after', 'drop-inside'].some((c) =>
				item('b').classList.contains(c),
			);
		expect(marked()).toBe(true);
		row(tree, 'b').dispatchEvent(new Event('dragleave', { bubbles: true }));
		flushSync();
		expect(marked()).toBe(false);
	});
});

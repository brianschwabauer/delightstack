// @vitest-environment happy-dom

/**
 * A click makes its row the tree's active one. Focusing the tree by pointer makes the first row
 * active, and a click used to select a row without moving it there, so keys that act on the
 * active row (an app's Delete, the arrows) started from the first row instead of the clicked one.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Tree from './Tree.svelte';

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

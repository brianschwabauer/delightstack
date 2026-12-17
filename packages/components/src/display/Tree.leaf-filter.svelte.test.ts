// @vitest-environment happy-dom

/**
 * A node marked `leaf` isn't offered as one to load, a filter that matches
 * nothing says so, and a cut-off label shows whole in a tooltip on hover.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Tree, { type TreeNode } from './Tree.svelte';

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

function mountTree(props: { data: TreeNode[] } & Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Tree, { target, props }));
	flushSync();
	return target;
}

const item = (target: HTMLElement, id: string) =>
	target.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;

describe('Tree', () => {
	it('offers no load for a node marked leaf', () => {
		const data: TreeNode[] = [
			{ id: 'team', label: 'Team' },
			{ id: 'readme', label: 'README', leaf: true },
		];
		const target = mountTree({ data, load_children: () => Promise.resolve([]) });
		expect(item(target, 'team').getAttribute('aria-expanded')).toBe('false');
		expect(item(target, 'readme').hasAttribute('aria-expanded')).toBe(false);
	});

	it('says so when a filter matches nothing', () => {
		const props = $state({
			data: [
				{ id: 'a', label: 'Apps' },
				{ id: 'b', label: 'Books' },
			] as TreeNode[],
			filter: 'app',
		});
		const target = mountTree(props);
		expect(target.querySelector('.no-matches')).toBeNull();
		props.filter = 'zzz';
		flushSync();
		expect(target.querySelector('.no-matches')!.textContent).toBe('No matches');
	});

	it('describes a cut-off label with a tooltip once hovered', () => {
		const target = mountTree({ data: [{ id: 'a', label: 'A very long file name.pdf' }] });
		const label = item(target, 'a').querySelector<HTMLElement>('.label')!;
		Object.defineProperty(label, 'scrollWidth', { value: 300 });
		Object.defineProperty(label, 'clientWidth', { value: 120 });
		const row = item(target, 'a').querySelector<HTMLElement>('.row')!;
		row.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		label.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
			'A very long file name.pdf',
		);
	});
});

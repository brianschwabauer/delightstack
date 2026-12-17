// @vitest-environment happy-dom

/** A snap point beside min or max doesn't keep a drag from reaching them. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import SplitPane from './SplitPane.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.restoreAllMocks();
});

const pane = createRawSnippet(() => ({ render: () => '<div></div>' }));

describe('SplitPane snap points', () => {
	it('let a drag reach min and max past snap points beside them', () => {
		// happy-dom has no layout: a 600px-wide split pane
		vi.spyOn(window.Element.prototype, 'getBoundingClientRect').mockReturnValue(
			DOMRect.fromRect({ x: 0, y: 0, width: 600, height: 300 }),
		);
		const target = document.createElement('div');
		document.body.append(target);
		const sizes: number[] = [];
		component = mount(SplitPane, {
			target,
			props: {
				first: pane,
				second: pane,
				size: 30,
				min_size: 15,
				max_size: 60,
				snap: [20, 55],
				onresize: ({ size }: { size: number }) => sizes.push(size),
			},
		});
		flushSync();
		const divider = target.querySelector<HTMLElement>('[role="separator"]')!;
		const at = (pct: number) => (600 * pct) / 100;
		divider.dispatchEvent(
			new MouseEvent('mousedown', { bubbles: true, clientX: at(30) }),
		);
		const drag = (pcts: number[]) => {
			for (const pct of pcts) {
				document.dispatchEvent(new MouseEvent('mousemove', { clientX: at(pct) }));
				flushSync();
			}
		};
		drag([25, 20, 17, 10, 2]);
		expect(sizes.at(-1)).toBe(15);
		drag([40, 55, 58, 70, 95]);
		expect(sizes.at(-1)).toBe(60);
		document.dispatchEvent(new MouseEvent('mouseup', { clientX: at(95) }));
	});
});

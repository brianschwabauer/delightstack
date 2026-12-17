// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import SplitPane from './SplitPane.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const pane = createRawSnippet(() => ({ render: () => '<div></div>' }));

function mountPane(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	const sizes: number[] = [];
	component = mount(SplitPane, {
		target,
		props: {
			first: pane,
			second: pane,
			onresize: ({ size }: { size: number }) => sizes.push(size),
			...props,
		},
	});
	flushSync();
	const divider = target.querySelector<HTMLElement>('[role="separator"]')!;
	const press = (key: string) => {
		divider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
		flushSync();
	};
	return { divider, sizes, press };
}

describe('SplitPane keyboard', () => {
	it('steps off a snap point with the arrow keys', () => {
		const { divider, sizes, press } = mountPane({ size: 50, snap: [50] });
		press('ArrowRight');
		press('ArrowRight');
		expect(sizes).toEqual([51, 52]);
		expect(divider.getAttribute('aria-valuenow')).toBe('52');
	});

	it('goes all the way to the ends with Home and End', () => {
		const { sizes, press } = mountPane({
			size: 25,
			min_size: 15,
			max_size: 40,
			snap: [33],
		});
		press('End');
		press('Home');
		expect(sizes).toEqual([40, 15]);
	});
});

describe('SplitPane collapsed pane', () => {
	const link = createRawSnippet(() => ({
		render: () => '<div><a href="#x">Link</a></div>',
	}));

	it('takes a collapsed pane out of the tab order', () => {
		mountPane({ first: link, collapsible: true, collapsed: 'first' });
		const first = document.querySelector<HTMLElement>('.pane.first')!;
		const second = document.querySelector<HTMLElement>('.pane.second')!;
		expect(first.inert).toBe(true);
		expect(first.getAttribute('aria-hidden')).toBe('true');
		expect(second.inert).toBe(false);
	});
});

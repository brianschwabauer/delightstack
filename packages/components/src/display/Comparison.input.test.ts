// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Comparison from './Comparison.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.restoreAllMocks();
});

function render(props: Record<string, unknown> = {}) {
	const changes: number[] = [];
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Comparison, {
		target,
		props: {
			before: 'a.jpg',
			after: 'b.jpg',
			onchange: (d: { position: number }) => changes.push(d.position),
			...props,
		},
	});
	flushSync();
	const root = target.querySelector<HTMLElement>('.comparison')!;
	// happy-dom has no layout: a 400 by 300 box at the origin
	vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
		DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 300 }),
	);
	root.setPointerCapture = () => {};
	root.releasePointerCapture = () => {};
	const handle = target.querySelector<HTMLElement>('[role="slider"]')!;
	return { root, handle, changes };
}

const pointer = (el: Element, type: string, x: number, y: number) =>
	el.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			pointerId: 1,
			pointerType: 'touch',
			clientX: x,
			clientY: y,
		}),
	);

describe('Comparison keys', () => {
	// ArrowUp lowered a horizontal comparison, against every other slider.
	it('raises a horizontal comparison on ArrowUp', () => {
		const { handle, changes } = render();
		handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		flushSync();
		expect(changes).toEqual([51]);
		handle.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		flushSync();
		expect(changes).toEqual([51, 50]);
	});

	it('follows the arrow on a vertical comparison, and says it is vertical', () => {
		const { handle, changes } = render({ vertical: true });
		expect(handle.getAttribute('aria-orientation')).toBe('vertical');
		handle.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		flushSync();
		expect(changes).toEqual([51]);
	});

	it('leaves aria-orientation off a horizontal comparison', () => {
		const { handle } = render();
		expect(handle.hasAttribute('aria-orientation')).toBe(false);
	});
});

describe('Comparison touch', () => {
	// Every press positioned the divider under touch-action: none, so a page
	// could not be scrolled past the image.
	it('leaves a vertical swipe over the image to the page', () => {
		const { root, changes } = render();
		pointer(root, 'pointerdown', 300, 100);
		pointer(root, 'pointermove', 302, 160);
		pointer(root, 'pointercancel', 302, 160);
		flushSync();
		expect(changes).toEqual([]);
	});

	it('drags the divider with a sideways swipe', () => {
		const { root, changes } = render();
		pointer(root, 'pointerdown', 300, 100);
		pointer(root, 'pointermove', 340, 104);
		flushSync();
		expect(changes.at(-1)).toBe(85);
		pointer(root, 'pointerup', 340, 104);
	});

	it('places the divider on a tap', () => {
		const { root, changes } = render();
		pointer(root, 'pointerdown', 100, 100);
		pointer(root, 'pointerup', 100, 100);
		root.dispatchEvent(
			new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }),
		);
		flushSync();
		expect(changes).toEqual([25]);
	});
});

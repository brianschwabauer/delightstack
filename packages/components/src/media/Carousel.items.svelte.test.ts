// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Carousel from './Carousel.svelte';

// happy-dom has neither DOMMatrix nor the Web Animations API; the stubs only keep
// the carousel runnable.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve() });
	}
	const g = globalThis as unknown as Record<string, unknown>;
	if (typeof g.DOMMatrix !== 'function') {
		g.DOMMatrix = class {
			a = 1;
			b = 0;
			c = 0;
			d = 1;
			e = 0;
			f = 0;
			m41 = 0;
			m42 = 0;
			m43 = 0;
			isIdentity = true;
			toString() {
				return 'matrix(1, 0, 0, 1, 0, 0)';
			}
		};
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const settle = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

describe('Carousel items', () => {
	// The old index outlived the items: no slide was active, the carousel went
	// blank and announced "Media Item 5 of 3".
	it('shows the last slide when the items shrink past the shown one', async () => {
		const props = $state({
			inline: true,
			slide: 4,
			items: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'],
		});
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Carousel, { target, props });
		await settle();
		const live = () => target.querySelector('[aria-live]')!.textContent?.trim();
		expect(live()).toBe('Media Item 5 of 5');

		props.items = ['a.jpg', 'b.jpg', 'c.jpg'];
		await settle();
		expect(live()).toBe('Media Item 3 of 3');
		expect(target.querySelector('li.item.active')?.getAttribute('data-index')).toBe('2');
		expect(props.slide).toBe(2);
	});

	// The items were checked against the slide being left, so a jump from the end
	// of a long list to the start of a shorter one landed on its last slide.
	it('goes to the slide handed over together with new items', async () => {
		const props = $state({
			inline: true,
			slide: 4,
			items: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'],
		});
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Carousel, { target, props });
		await settle();
		const live = () => target.querySelector('[aria-live]')!.textContent?.trim();

		props.items = ['x.jpg', 'y.jpg', 'z.jpg'];
		props.slide = 0;
		await settle();
		expect(live()).toBe('Media Item 1 of 3');
		expect(target.querySelector('li.item.active')?.getAttribute('data-index')).toBe('0');
		expect(props.slide).toBe(0);
	});

	it('shows the last slide when the slide handed over is past the new items', async () => {
		const props = $state({
			inline: true,
			slide: 0,
			items: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'],
		});
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Carousel, { target, props });
		await settle();
		const live = () => target.querySelector('[aria-live]')!.textContent?.trim();

		props.items = ['x.jpg', 'y.jpg', 'z.jpg'];
		props.slide = 4;
		await settle();
		expect(live()).toBe('Media Item 3 of 3');
		expect(target.querySelector('li.item.active')?.getAttribute('data-index')).toBe('2');
		expect(props.slide).toBe(2);
	});
});

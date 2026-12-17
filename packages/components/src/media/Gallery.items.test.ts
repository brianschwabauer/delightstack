// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Gallery from './Gallery.svelte';

// happy-dom has no Web Animations API; the slider's Carousel drives its
// transitions through it. The stubs only keep the component mountable.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({
			cancel() {},
			commitStyles() {},
			finish() {},
			pause() {},
			play() {},
			currentTime: 0,
			playState: 'finished',
			finished: Promise.resolve(),
			onfinish: null,
		});
	}
});

const ITEMS = [
	{ src: 'https://example.com/a.jpg', alt: 'A' },
	{ src: 'https://example.com/b.jpg', alt: 'B' },
	{ src: 'https://example.com/c.jpg', alt: 'C' },
];

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

function setup(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const gallery = mount(Gallery, { target, props: { items: ITEMS, ...props } });
	teardown = () => unmount(gallery);
	flushSync();
	return target;
}

describe('Gallery items', () => {
	it('keeps a click on an action button away from onclick', () => {
		const onclick = vi.fn(() => false);
		const target = setup({
			display: 'grid',
			action_display: 'always',
			actions: ITEMS.map(() => [{ name: 'Download', click: () => {} }]),
			onclick,
		});
		const tile = target.querySelector<HTMLElement>('.gallery-item')!;
		tile.querySelector<HTMLElement>('.actions button')!.click();
		expect(onclick).not.toHaveBeenCalled();

		tile.click();
		expect(onclick).toHaveBeenCalledTimes(1);
		expect(onclick.mock.calls[0]).toEqual([expect.anything(), 0]);
	});

	it('marks the favorite item when an earlier item was dropped', () => {
		const target = setup({
			display: 'grid',
			// The first has no src, so it's dropped and the rest shift down
			items: [
				{ src: '' },
				{ src: 'https://example.com/b.jpg' },
				{ src: 'https://example.com/c.jpg', favorite: true },
			],
		});
		const tiles = Array.from(target.querySelectorAll('.gallery-item'));
		expect(tiles.map((tile) => tile.classList.contains('favorite'))).toEqual([
			false,
			true,
		]);
	});
});

describe('Gallery slider', () => {
	it('starts on the slide it was given', () => {
		const target = setup({ display: 'slider', slide: 2 });
		expect(target.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBe(
			'Media Item 3 of 3',
		);
	});

	it('names the play button after what it does', () => {
		const target = setup({ display: 'slider' });
		const play = target.querySelector<HTMLElement>('.play button')!;
		expect(play.textContent?.trim()).toBe('Start Slideshow');
		play.click();
		flushSync();
		expect(play.textContent?.trim()).toBe('Pause Slideshow');
		play.click();
		flushSync();
		expect(play.textContent?.trim()).toBe('Start Slideshow');
	});
});

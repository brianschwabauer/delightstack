// @vitest-environment happy-dom

/**
 * Body scroll lock is shared with other overlays (a Modal under the page, a
 * second Gallery). A Gallery used to write `overflow: ''` on mount whether or
 * not it held the lock, unlocking a Modal, and left the page locked when it
 * unmounted with its lightbox open.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Gallery from './Gallery.svelte';

// happy-dom has no Web Animations API; the lightbox's Carousel drives its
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
];

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

function setup() {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const gallery = mount(Gallery, { target, props: { items: ITEMS, display: 'grid' } });
	let mounted = true;
	teardown = () => {
		if (mounted) unmount(gallery, { outro: false });
		mounted = false;
	};
	flushSync();
	return { target, teardown };
}

describe('Gallery body scroll lock', () => {
	it('leaves a lock it does not own alone when it mounts', () => {
		document.body.style.overflow = 'hidden';
		setup();
		expect(document.body.style.overflow).toBe('hidden');
	});

	it('opens from a tile on Space, locks, and restores the old value on unmount', () => {
		document.body.style.overflow = 'clip';
		const { target, teardown } = setup();
		const tile = target.querySelector<HTMLElement>('.gallery-item')!;
		const event = new KeyboardEvent('keydown', {
			key: ' ',
			bubbles: true,
			cancelable: true,
		});
		tile.dispatchEvent(event);
		flushSync();
		expect(event.defaultPrevented).toBe(true);
		expect(document.body.style.overflow).toBe('hidden');

		teardown();
		expect(document.body.style.overflow).toBe('clip');
	});
});

// @vitest-environment happy-dom

/**
 * A failed load unmounts the `<img>`, and nothing put it back: a new `src`
 * after an error never rendered. The load state now resets with the source.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Image from './Image.svelte';

// happy-dom never loads images, and reports each one as `complete` with no
// pixels, which reads as an instant failure. Leave them pending instead, so
// the test decides when a load fails.
const complete = Object.getOwnPropertyDescriptor(
	window.HTMLImageElement.prototype,
	'complete',
);
beforeAll(() => {
	Object.defineProperty(window.HTMLImageElement.prototype, 'complete', {
		configurable: true,
		get: () => false,
	});
});
afterAll(() => {
	if (complete)
		Object.defineProperty(window.HTMLImageElement.prototype, 'complete', complete);
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

describe('Image after a failed load', () => {
	it('renders the next src', () => {
		const props = $state({ src: 'https://example.com/broken.jpg', alt: 'Photo' });
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Image, { target, props });
		flushSync();

		const broken = target.querySelector('img.main')!;
		broken.dispatchEvent(new Event('error'));
		flushSync();
		expect(target.querySelector('img.main')).toBeNull();

		props.src = 'https://example.com/fixed.jpg';
		flushSync();
		expect(target.querySelector('img.main')?.getAttribute('src')).toBe(
			'https://example.com/fixed.jpg',
		);
	});
});

// The built-in fallback was a bare div, so the alt text went with the failed
// <img> and a screen reader heard nothing there.
describe('Image fallback', () => {
	it('keeps the alt text as the fallback icon’s label', () => {
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Image, {
			target,
			props: {
				src: 'https://example.com/broken.jpg',
				alt: 'Harbor at dusk',
				fallback: true,
			},
		});
		flushSync();
		target.querySelector('img.main')!.dispatchEvent(new Event('error'));
		flushSync();
		const fallback = target.querySelector('.fallback')!;
		expect(fallback.getAttribute('role')).toBe('img');
		expect(fallback.getAttribute('aria-label')).toBe('Harbor at dusk');
	});

	it('keeps its alt text for a screen reader with no fallback', () => {
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Image, {
			target,
			props: { src: 'https://example.com/broken.jpg', alt: 'Photo' },
		});
		flushSync();
		target.querySelector('img.main')!.dispatchEvent(new Event('error'));
		flushSync();
		const left = target.querySelector('[role="img"]');
		expect(left?.getAttribute('aria-label')).toBe('Photo');
		expect(left?.textContent).toBe('');
	});
});

// @vitest-environment happy-dom

/**
 * The size props shape only the desktop panel: they reach the body as custom properties,
 * never as inline `width`/`max-height`, so a phone's full-screen layout can't be overridden
 * by them. `backdrop_color` reaches the veil the same way.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Modal from './Modal.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive.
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

let instance: Record<string, unknown> | undefined;
afterEach(() => {
	if (instance) unmount(instance);
	instance = undefined;
	document.body.innerHTML = '';
});

describe('Modal sizing', () => {
	it('passes the size props as custom properties, not inline sizes', () => {
		instance = mount(Modal, {
			target: document.body,
			props: { open: true, title: 'Sized', width: '800px', height: '500px' },
		});
		flushSync();
		const body = document.querySelector<HTMLElement>('.modal .body')!;
		expect(body.style.getPropertyValue('--_width')).toBe('800px');
		expect(body.style.getPropertyValue('--_height')).toBe('500px');
		expect(body.style.getPropertyValue('--_max-width')).toBe('calc(100vw - 2rem)');
		expect(body.style.getPropertyValue('--_max-height')).toBe('calc(100svh - 2rem)');
		expect(body.style.width).toBe('');
		expect(body.style.height).toBe('');
		expect(body.style.maxWidth).toBe('');
		expect(body.style.maxHeight).toBe('');
	});

	it('sets the backdrop color only when given', () => {
		instance = mount(Modal, {
			target: document.body,
			props: { open: true, title: 'Plain' },
		});
		flushSync();
		expect(
			document
				.querySelector<HTMLElement>('.modal-bg')!
				.style.getPropertyValue('--modal-backdrop'),
		).toBe('');
		unmount(instance);
		document.body.innerHTML = '';

		instance = mount(Modal, {
			target: document.body,
			props: { open: true, title: 'Dark', backdrop_color: 'rgb(0 0 0 / 0.55)' },
		});
		flushSync();
		expect(
			document
				.querySelector<HTMLElement>('.modal-bg')!
				.style.getPropertyValue('--modal-backdrop'),
		).toBe('rgb(0 0 0 / 0.55)');
	});
});

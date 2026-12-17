// @vitest-environment happy-dom

/**
 * Swapping one open sheet for another left the page scrollable under the new
 * sheet, then locked once both had closed: each sheet saved and restored
 * `body.style.overflow` on its own, and the swap runs those out of order.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { preloadFocusTrap } from '@delightstack/utilities';
import Swap from './BottomSheetSwap.test.svelte';

beforeAll(() => preloadFocusTrap());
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

let component: { set: (a: boolean, b: boolean) => void } | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

describe('BottomSheet scroll lock', () => {
	it('keeps the page locked across a swap and unlocks it once both close', async () => {
		const target = document.createElement('div');
		document.body.append(target);
		const sheets = mount(Swap, { target });
		component = sheets;
		flushSync();

		sheets.set(true, false);
		flushSync();
		await tick();
		expect(document.body.style.overflow).toBe('hidden');

		sheets.set(false, true);
		flushSync();
		await tick();
		expect(document.body.style.overflow).toBe('hidden');

		sheets.set(false, false);
		flushSync();
		await tick();
		expect(document.body.style.overflow).toBe('');
	});
});

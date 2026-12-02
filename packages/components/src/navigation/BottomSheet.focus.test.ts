// @vitest-environment happy-dom

/**
 * A blocking sheet moves focus into itself as it opens, but content that asked for focus
 * keeps it: an element that already took focus, or one marked `autofocus`. Otherwise the
 * panel takes it. `initial_focus` overrides the choice, as on Modal.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { preloadFocusTrap } from '@delightstack/utilities';
import Harness from './BottomSheetHarness.test.svelte';

// focus-trap loads on first use. The sheet warms it on mount while the page is idle, which
// a test that opens straight away never waits for, so load it up front.
beforeAll(() => preloadFocusTrap());

// happy-dom has no Web Animations API; the stubs only keep transitions mountable.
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

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

/** Opens the sheet from its opener button, then lets focus-trap's deferred initial focus run */
async function openSheet(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Harness, { target, props });
	flushSync();
	const opener = target.querySelector<HTMLButtonElement>('.opener')!;
	opener.focus();
	opener.click();
	flushSync();
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
	await new Promise((resolve) => setTimeout(resolve, 0));
	return document.activeElement as HTMLElement | null;
}

describe('BottomSheet initial focus', () => {
	it('focuses the panel when nothing inside asked for focus', async () => {
		const active = await openSheet();
		expect(active?.getAttribute('role')).toBe('dialog');
	});

	it('focuses an autofocus element inside the sheet', async () => {
		const active = await openSheet({ autofocus: true });
		expect(active?.classList.contains('field')).toBe(true);
	});

	it('keeps focus on an element inside the sheet that already took it', async () => {
		const active = await openSheet({ focus_inside: true });
		expect(active?.classList.contains('action')).toBe(true);
	});

	it('follows initial_focus when given', async () => {
		const active = await openSheet({ initial_focus: '.action' });
		expect(active?.classList.contains('action')).toBe(true);
	});
});

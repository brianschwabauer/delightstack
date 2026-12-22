// @vitest-environment happy-dom

/** The page behind a Drawer stays in use, so focus and Escape have to know whose they are. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './DrawerHarness.test.svelte';

window.Element.prototype.getAnimations ??= () => [];
window.Element.prototype.animate = () =>
	({
		cancel() {},
		finished: Promise.resolve(),
		set onfinish(done: () => void) {
			queueMicrotask(done);
		},
	}) as unknown as Animation;

let component: ReturnType<typeof mount>;
const onclose = vi.fn();
const drawer = () => document.querySelector<HTMLElement>('[role="dialog"]');
const escape = (from: Element) => {
	from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	flushSync();
};

beforeEach(() => {
	onclose.mockClear();
	component = mount(Harness, { target: document.body, props: { onclose } });
	const opener = document.getElementById('opener')!;
	opener.focus();
	opener.click();
	flushSync();
});
afterEach(() => {
	unmount(component);
	document.body.innerHTML = '';
});

describe('Drawer', () => {
	it('is named by its title, takes focus, and does not claim to block the page', () => {
		const panel = drawer()!;
		const heading = document.getElementById(panel.getAttribute('aria-labelledby')!);
		expect(heading?.textContent).toBe('Order 1042');
		expect(panel.getAttribute('aria-modal')).toBe('false');
		expect(document.activeElement).toBe(panel);
	});

	it('closes on Escape and gives focus back', () => {
		escape(drawer()!);
		expect(onclose).toHaveBeenCalledTimes(1);
		expect(document.activeElement?.id).toBe('opener');
	});

	it('leaves the Escape of a field on the page behind alone', () => {
		escape(document.getElementById('search')!);
		expect(onclose).not.toHaveBeenCalled();
		expect(drawer()).not.toBeNull();
	});

	it('closes on its close button', () => {
		drawer()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
		flushSync();
		expect(onclose).toHaveBeenCalledTimes(1);
	});
});

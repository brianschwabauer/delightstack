// @vitest-environment happy-dom

/**
 * Keyboard focus on a toast's control holds its countdown, so a keyboard user can reach
 * the action before the toast goes. Focus left behind by a mouse click doesn't: it isn't
 * `:focus-visible`, and the toast must still time out once the pointer has left.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Toaster, { toast } from './Toast.svelte';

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
	toast.dismiss();
	flushSync();
	if (component) unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

/** Shows one short toast and puts focus on its dismiss button */
function showAndFocus(id: string, focus_visible: boolean) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Toaster, { target, props: {} });
	flushSync();
	toast('Saved', { id, duration: 120 });
	flushSync();
	const matches = Element.prototype.matches;
	vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
		this: Element,
		selector: string,
	) {
		if (selector === ':focus-visible') return focus_visible;
		return matches.call(this, selector);
	});
	const close = document.querySelector<HTMLButtonElement>(
		'.toaster .toast:not(.dismissed) .close',
	)!;
	close.focus();
	expect(document.activeElement).toBe(close);
	return close.closest<HTMLElement>('.toast')!;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Toast countdown', () => {
	it('keeps counting down while a mouse click left focus in the toast', async () => {
		const toast_el = showAndFocus('mouse', false);
		await wait(400);
		flushSync();
		expect(toast_el.classList.contains('dismissed')).toBe(true);
	});

	it('pauses while a toast control has keyboard focus', async () => {
		const toast_el = showAndFocus('keyboard', true);
		await wait(400);
		flushSync();
		expect(toast_el.classList.contains('dismissed')).toBe(false);
	});
});

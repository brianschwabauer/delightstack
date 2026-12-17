// @vitest-environment happy-dom

/**
 * A touch has no hover: a tap on the stack (on a toast's close button, say)
 * leaves it collapsed and its countdowns running, where a mouse over it fans
 * it out. A loading toast stays clear of the global `.loading` utility.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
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
	document.body.innerHTML = '';
});

function show() {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Toaster, { target, props: {} });
	flushSync();
	toast('Saved');
	toast('Sent');
	flushSync();
	return document.querySelector<HTMLElement>('.toaster')!;
}

function pointer(element: Element, type: string, pointerType: string) {
	element.dispatchEvent(new PointerEvent(type, { pointerType }));
	// A tap sends the compatibility mouse events too
	if (pointerType === 'touch') {
		element.dispatchEvent(
			new MouseEvent(type === 'pointerenter' ? 'mouseenter' : 'mouseleave'),
		);
	}
	flushSync();
}

describe('Toast stack', () => {
	it('fans out under a mouse', () => {
		const toaster = show();
		pointer(toaster, 'pointerenter', 'mouse');
		expect(toaster.classList.contains('expanded')).toBe(true);
	});

	it('stays collapsed when tapped', () => {
		const toaster = show();
		pointer(toaster, 'pointerenter', 'touch');
		expect(toaster.classList.contains('expanded')).toBe(false);
	});

	it('marks a loading toast without the global loading class', () => {
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Toaster, { target, props: {} });
		flushSync();
		toast.loading('Uploading');
		flushSync();
		const card = Array.from(document.querySelectorAll('.toaster .toast')).find((el) =>
			el.textContent?.includes('Uploading'),
		)!;
		expect(card.classList.contains('loading')).toBe(false);
		expect(card.classList.contains('pending')).toBe(true);
	});
});

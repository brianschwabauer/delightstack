// @vitest-environment happy-dom

/**
 * A toast that closes while focus is in it sends focus back where it came from, near
 * that place when the element is gone, or to the next toast, instead of to <body>.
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
	vi.restoreAllMocks();
	toast.dismiss();
	flushSync();
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const settle = async () => {
	flushSync();
	await Promise.resolve();
	await Promise.resolve();
	flushSync();
};

function showToaster(page: string) {
	document.body.innerHTML = page;
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Toaster, { target, props: { duration: 60_000 } });
	flushSync();
}

const closeButton = () =>
	document.querySelector<HTMLButtonElement>(
		'.toaster .toast.front:not(.dismissed) .close',
	)!;

describe('Toast focus on close', () => {
	it('goes back to where focus came from, after the close button and after Escape', async () => {
		showToaster('<button id="save">Save</button>');
		toast('Saved');
		flushSync();
		document.getElementById('save')!.focus();
		closeButton().focus();
		closeButton().click();
		await settle();
		expect(document.activeElement?.id).toBe('save');

		toast('Saved again');
		flushSync();
		closeButton().focus();
		document.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
		);
		await settle();
		expect(document.activeElement?.id).toBe('save');
	});

	it('returns focus without a ring after a click, with one after a key', async () => {
		showToaster('<button id="save">Save</button>');
		const focus = vi.spyOn(HTMLElement.prototype, 'focus');
		toast('Saved');
		flushSync();
		document.getElementById('save')!.focus();
		closeButton().focus();
		closeButton().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		focus.mockClear();
		closeButton().click();
		await settle();
		expect(focus).toHaveBeenLastCalledWith({ focusVisible: false });

		toast('Saved again');
		flushSync();
		closeButton().focus();
		focus.mockClear();
		closeButton().dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
		);
		await settle();
		expect(focus).toHaveBeenLastCalledWith({});
		expect(document.activeElement?.id).toBe('save');
	});

	it('goes after the place focus came from when that element is gone', async () => {
		showToaster(
			'<div id="row"><button id="save">Save</button></div><button id="next">Next</button>',
		);
		toast('Saved');
		flushSync();
		document.getElementById('save')!.focus();
		closeButton().focus();
		document.getElementById('row')!.remove();
		closeButton().click();
		await settle();
		expect(document.activeElement?.id).toBe('next');
	});

	it('goes to the next toast when focus came from nowhere', async () => {
		showToaster('');
		toast('First');
		toast('Second');
		flushSync();
		(document.activeElement as HTMLElement | null)?.blur();
		closeButton().focus();
		const first = Array.from(document.querySelectorAll('.toaster .toast')).find((el) =>
			el.textContent?.includes('First'),
		)!;
		closeButton().click();
		await settle();
		expect(first.contains(document.activeElement)).toBe(true);
	});
});

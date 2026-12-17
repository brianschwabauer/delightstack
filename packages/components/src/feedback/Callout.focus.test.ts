// @vitest-environment happy-dom

/**
 * A dismissed callout takes its focused dismiss button with it. Focus moves on to the
 * nearest control after its place, then before it, instead of falling to <body>.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Callout from './Callout.svelte';

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	vi.restoreAllMocks();
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

function mountBetween(
	before: string,
	after: string,
	props: Record<string, unknown> = {},
) {
	document.body.innerHTML = `${before}<div id="slot"></div>${after}`;
	const target = document.getElementById('slot')!;
	mounted.push(
		mount(Callout, { target, props: { title: 'Saved', dismissible: true, ...props } }),
	);
	flushSync();
	const dismiss = target.querySelector<HTMLButtonElement>('.dismiss button')!;
	dismiss.focus();
	return dismiss;
}

describe('Callout focus on dismiss', () => {
	it('moves focus to the next control after it', () => {
		const dismiss = mountBetween(
			'<button id="before">Before</button>',
			'<button id="after">After</button>',
		);
		dismiss.click();
		flushSync();
		expect(document.querySelector('.callout')).toBeNull();
		expect(document.activeElement?.id).toBe('after');
	});

	it('moves focus to the control before it when nothing comes after', () => {
		const dismiss = mountBetween('<button id="before">Before</button>', '');
		dismiss.click();
		flushSync();
		expect(document.activeElement?.id).toBe('before');
	});

	// A script focus shows a ring in Chrome whenever a key was pressed earlier
	it('moves focus on without a ring after a click, with one after Enter', () => {
		const focus = vi.spyOn(HTMLElement.prototype, 'focus');
		let dismiss = mountBetween('', '<button id="after">After</button>');
		focus.mockClear();
		dismiss.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
		flushSync();
		expect(focus).toHaveBeenLastCalledWith({ focusVisible: false });
		for (const instance of mounted.splice(0)) unmount(instance);
		dismiss = mountBetween('', '<button id="after">After</button>');
		focus.mockClear();
		// Enter or Space on a button sends a click with no detail
		dismiss.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
		flushSync();
		expect(focus).toHaveBeenLastCalledWith({});
		expect(document.activeElement?.id).toBe('after');
	});

	it('moves focus to a control the app put in its place', () => {
		const dismiss = mountBetween(
			'<button id="before">Before</button>',
			'<button id="after">After</button>',
			{
				ondismiss: () => {
					const again = document.createElement('button');
					again.id = 'again';
					document.getElementById('slot')!.after(again);
				},
			},
		);
		dismiss.click();
		flushSync();
		expect(document.activeElement?.id).toBe('again');
	});
});

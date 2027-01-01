// @vitest-environment happy-dom

/** A click that returns a promise ends in a checkmark, unless it resolved to `false` */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Button from './Button.svelte';

let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	vi.useFakeTimers();
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations ??= () => [];
	proto.animate ??= () => ({ cancel() {}, finished: Promise.resolve() });
});
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.useRealTimers();
	document.body.innerHTML = '';
});

/** Whether a checkmark showed after a click that took a second */
async function checksAfter(result: unknown) {
	const onclick = () =>
		new Promise<unknown>((resolve) => setTimeout(() => resolve(result), 1000));
	component = mount(Button, { target: document.body, props: { onclick } });
	flushSync();
	document.querySelector('button')!.click();
	let seen = false;
	for (let ms = 0; ms < 2000; ms += 50) {
		await vi.advanceTimersByTimeAsync(50);
		flushSync();
		seen ||= !!document.querySelector('.check-layer');
	}
	return seen;
}

it('confirms a click that worked', async () => {
	expect(await checksAfter(undefined)).toBe(true);
});

it('confirms nothing when the click resolved to false', async () => {
	expect(await checksAfter(false)).toBe(false);
});

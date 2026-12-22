// @vitest-environment happy-dom

/** A toast raised from an effect doesn't make that effect depend on the toast list. */
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './ToastEffectHarness.test.svelte';
import { toast } from './Toast.svelte';

window.Element.prototype.getAnimations ??= () => [];
window.Element.prototype.animate ??= () =>
	({ cancel() {}, finished: Promise.resolve(), onfinish: null }) as unknown as Animation;

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	toast.dismiss();
	flushSync();
	if (component) unmount(component);
	document.body.innerHTML = '';
});

it('runs the effect once, and shows one toast', () => {
	const onrun = vi.fn();
	component = mount(Harness, { target: document.body, props: { onrun } });
	flushSync();
	toast('Another');
	flushSync();
	expect(onrun).toHaveBeenCalledTimes(1);
	expect(document.body.textContent?.match(/Saved/g)).toHaveLength(1);
});

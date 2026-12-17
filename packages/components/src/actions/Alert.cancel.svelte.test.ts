// @vitest-environment happy-dom

/**
 * An alert answers once: Cancel, Escape or the backdrop call `oncancel` exactly
 * once, and an app closing the alert itself is no cancel at all.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Alert from './Alert.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive. These
// animations finish on the next task, so a closed dialog really unmounts.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => {
			const animation = {
				cancel() {},
				commitStyles() {},
				finish() {},
				pause() {},
				play() {},
				currentTime: 0,
				playState: 'finished',
				finished: Promise.resolve(),
				onfinish: null as null | (() => void),
			};
			setTimeout(() => animation.onfinish?.());
			return animation;
		};
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

function render() {
	const oncancel = vi.fn();
	const props = $state({ open: false, message: 'Delete this list?', oncancel });
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Alert, { target, props });
	flushSync();
	props.open = true;
	flushSync();
	return { props, oncancel };
}

/** Lets the closing transitions finish and the dialog unmount */
async function settle() {
	for (let i = 0; i < 3; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
}

describe('Alert oncancel', () => {
	it('fires once for Cancel', async () => {
		const { oncancel } = render();
		const cancel = Array.from(
			document.querySelectorAll<HTMLButtonElement>('.alert button'),
		).find((button) => button.textContent?.trim() === 'Cancel')!;
		cancel.click();
		await settle();
		expect(document.querySelector('.alert')).toBeNull();
		expect(oncancel).toHaveBeenCalledTimes(1);
	});

	it('fires once for the backdrop', async () => {
		const { oncancel } = render();
		document.querySelector<HTMLElement>('.modal-bg')!.click();
		await settle();
		expect(oncancel).toHaveBeenCalledTimes(1);
	});

	it('fires once for Escape', async () => {
		const { oncancel } = render();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		await settle();
		expect(oncancel).toHaveBeenCalledTimes(1);
	});

	it('does not fire when the app closes it', async () => {
		const { props, oncancel } = render();
		props.open = false;
		await settle();
		expect(oncancel).not.toHaveBeenCalled();
	});
});

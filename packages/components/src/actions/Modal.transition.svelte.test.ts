// @vitest-environment happy-dom

/**
 * A Modal given a `transition_target` grows out of it every time it opens, not
 * only the first time.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Modal from './Modal.svelte';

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

async function settle() {
	for (let i = 0; i < 3; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
}

describe('Modal transition_target', () => {
	it('morphs out of the target on every open', async () => {
		const trigger = document.createElement('button');
		document.body.append(trigger);
		// The crossfade measures the element it grows out of
		const measure = vi.spyOn(trigger, 'getBoundingClientRect');
		const props = $state({ open: false, title: 'Details', transition_target: trigger });
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Modal, { target, props });
		flushSync();

		props.open = true;
		await settle();
		expect(measure).toHaveBeenCalled();
		props.open = false;
		await settle();
		measure.mockClear();

		props.open = true;
		await settle();
		expect(measure).toHaveBeenCalled();
	});
});

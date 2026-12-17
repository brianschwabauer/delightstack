// @vitest-environment happy-dom

/**
 * On the first open of the page focus-trap is still loading, so the input takes
 * focus before the trap notes where focus was: closing still gives focus back to
 * the opener, not to the input that is gone.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { preloadFocusTrap } from '@delightstack/utilities';
import CommandPalette from './CommandPalette.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive. These
// animations finish on the next task, so a closed palette really unmounts.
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
});

async function settle() {
	for (let i = 0; i < 4; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
}

function render() {
	const opener = document.createElement('button');
	opener.textContent = 'Open';
	document.body.append(opener);
	opener.focus();
	const props = $state({ open: false, commands: [] });
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(CommandPalette, { target, props });
	flushSync();
	return { opener, props };
}

const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]');

// Each file's one test is its first open, before focus-trap has ever loaded
describe('CommandPalette focus', () => {
	it('returns focus to the opener, not the input, when the trap came after it', async () => {
		const { opener, props } = render();
		props.open = true;
		flushSync();
		await tick();
		expect(document.activeElement).toBe(input());
		// focus-trap lands now, with the input already focused
		await preloadFocusTrap();
		await settle();
		props.open = false;
		await settle();
		expect(input()).toBeNull();
		expect(document.activeElement).toBe(opener);
	});
});

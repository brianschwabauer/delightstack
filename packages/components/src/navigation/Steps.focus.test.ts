// @vitest-environment happy-dom

/**
 * A clicked step becomes the current one, and its button gives way to the plain
 * circle: focus stays on that step instead of falling to the page.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import StepsHarness from './StepsHarness.test.svelte';

// The ripple a key press draws asks for running animations; happy-dom has none
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
});

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

function render() {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(StepsHarness, { target, props: { current: 2 } }));
	flushSync();
	return { target };
}

describe('Steps focus', () => {
	for (const how of ['click', 'Enter', 'Space'] as const) {
		it(`stays on a step picked by ${how}`, async () => {
			const { target } = render();
			const button = target.querySelector<HTMLButtonElement>(
				'button[aria-label^="Step 1"]',
			)!;
			button.focus();
			if (how === 'click') button.click();
			else {
				button.dispatchEvent(
					new KeyboardEvent('keydown', {
						key: how === 'Enter' ? 'Enter' : ' ',
						bubbles: true,
						cancelable: true,
					}),
				);
			}
			flushSync();
			await tick();
			await tick();
			expect(button.isConnected).toBe(false);
			const circle = document.activeElement as HTMLElement;
			expect(circle.getAttribute('aria-label')).toBe('Step 1: One, current');
			expect(circle.closest('[aria-current="step"]')).not.toBeNull();
		});
	}
});

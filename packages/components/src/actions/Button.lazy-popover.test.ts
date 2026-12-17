// @vitest-environment happy-dom

/**
 * Button loads Popover only when it has a menu or dropdown. A click made while
 * Popover is still loading opens the menu once it arrives.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Button from './Button.svelte';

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

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Button, { target, props }));
	flushSync();
	return target;
}

/** Waits for the Popover chunk, which the first import compiles in tests */
const waitForText = (value: string) =>
	vi.waitFor(
		() => {
			flushSync();
			expect(document.body.textContent).toContain(value);
		},
		{ timeout: 5000 },
	);

describe('Button popover loading', () => {
	it('opens a menu clicked before Popover loaded', async () => {
		const target = render({ menu: text('Menu body'), children: text('Open') });
		target.querySelector('button')!.click();
		flushSync();
		expect(target.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
		await waitForText('Menu body');
	});

	it('opens a split dropdown clicked before Popover loaded', async () => {
		const target = render({ dropdown: text('More actions'), children: text('Save') });
		target.querySelector<HTMLButtonElement>('.dropdown-trigger')!.click();
		flushSync();
		await waitForText('More actions');
	});
});

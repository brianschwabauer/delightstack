// @vitest-environment happy-dom

/**
 * The page-size menu opens on the current size, as a native select does, so the arrow
 * keys go on from there. It opened on the first size: the current one carried no state,
 * and the menu's focus trap took its first control.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { preloadFocusTrap } from '@delightstack/utilities';
import Pagination from './Pagination.svelte';

beforeAll(() => preloadFocusTrap());
// Button loads Popover on demand: have it ready, as an app has it by the time a user clicks
beforeAll(() => import('../actions/Popover.svelte'));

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

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const settle = async () => {
	for (let i = 0; i < 3; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
};

describe('Pagination page size menu', () => {
	it('opens with focus on the current size, marked current', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(Pagination, {
			target,
			props: { page: 1, total_pages: 5, show_page_size: true, page_size: 50 },
		});
		teardown = () => unmount(instance);
		flushSync();
		const trigger = target.querySelector<HTMLButtonElement>(
			'[aria-label="Rows per page: 50"]',
		)!;
		trigger.focus();
		trigger.click();
		await settle();
		const current = document.querySelectorAll('[aria-current="true"]');
		expect(Array.from(current, (el) => el.textContent?.trim())).toEqual(['50']);
		expect(document.activeElement?.textContent?.trim()).toBe('50');
	});
});

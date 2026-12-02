// @vitest-environment happy-dom

/**
 * A callout mounted on the client grows into place; one hydrating over its own server
 * HTML is already on screen and doesn't (the server-rendered side is in
 * Callout.ssr.test.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Callout from './Callout.svelte';

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

function mountCallout(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Callout, { target, props }));
	flushSync();
	return target.querySelector<HTMLElement>('.callout')!;
}

describe('Callout first render', () => {
	it('plays the enter animation for a lone callout mounted on the client', () => {
		const callout = mountCallout({ title: 'Saved' });
		expect(callout.classList.contains('enter')).toBe(true);
		expect(callout.getAttribute('role')).toBe('status');
	});

	it('does not animate when its server-rendered element is already in the document', () => {
		// Hydration: the element carrying this instance's id is already on the page
		const querySelector = document.querySelector.bind(document);
		vi.spyOn(document, 'querySelector').mockImplementation((selector: string) =>
			selector.startsWith('[data-ssr-id=') ? document.body : querySelector(selector),
		);
		const callout = mountCallout({ title: 'Saved' });
		expect(callout.classList.contains('enter')).toBe(false);
	});
});

// @vitest-environment happy-dom

/**
 * A collapsible fieldset's legend is its toggle and answers a press with a
 * ripple, and opening it from "Show more" keeps keyboard focus in the
 * fieldset rather than dropping it on the page.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Fieldset from './Fieldset.svelte';

// happy-dom has no Web Animations API, which the expand transition drives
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

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const children = createRawSnippet(() => ({ render: () => '<input name="street" />' }));
	const instance = mount(Fieldset, { target, props: { ...props, children } });
	teardown = () => unmount(instance);
	flushSync();
	return target;
}

describe('collapsible Fieldset', () => {
	it('ripples from the legend', () => {
		const target = render({ label: 'Advanced', collapsible: true, collapsed: true });
		const legend = target.querySelector('legend')!;
		legend.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		expect(legend.querySelector('.ripple')).not.toBeNull();
	});

	it('gives a plain legend no ripple', () => {
		const target = render({ label: 'Address' });
		const legend = target.querySelector('legend')!;
		legend.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		expect(legend.querySelector('.ripple')).toBeNull();
	});

	it('moves focus from "Show more" to the legend as it opens', () => {
		const target = render({ label: 'Advanced', collapsible: true, collapsed: true });
		const more = target.querySelector<HTMLButtonElement>('.expand-button button')!;
		more.focus();
		more.click();
		flushSync();
		expect(document.activeElement).toBe(target.querySelector('legend'));
		expect(target.querySelector('legend')!.getAttribute('aria-expanded')).toBe('true');
	});
});

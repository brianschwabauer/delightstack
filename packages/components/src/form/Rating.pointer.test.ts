// @vitest-environment happy-dom

/**
 * Rating under a pointer and in a native form: a touch shows no hover preview
 * (it stayed on after a tap), a click leaves focus on the slider rather than
 * on a hidden star button, and a native reset puts the rating back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Rating from './Rating.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>, in_form = false) {
	const target = document.createElement(in_form ? 'form' : 'div');
	document.body.appendChild(target);
	// Mounted inside the form, as in an app (a form as the mount target ran delegated handlers twice)
	const root = target.appendChild(document.createElement('div'));
	const instance = mount(Rating, { target: root, props });
	teardown = () => unmount(instance);
	flushSync();
	const slider = target.querySelector<HTMLElement>('[role="slider"]')!;
	const stars = target.querySelectorAll<HTMLButtonElement>('button.star-full');
	return { target, slider, stars };
}

const filled = (target: Element) => target.querySelectorAll('.star-path.filled').length;

/** A pointer arriving over `element`. A tap also sends the compatibility mouse events. */
function enter(element: Element, pointerType: string) {
	element.dispatchEvent(new PointerEvent('pointerenter', { pointerType }));
	if (pointerType === 'touch') element.dispatchEvent(new MouseEvent('mouseenter'));
	flushSync();
}

describe('Rating hover preview', () => {
	it('previews the star under a mouse and clears when it leaves', () => {
		const onhover = vi.fn();
		const { target, slider, stars } = render({ value: 1, onhover });
		enter(stars[3], 'mouse');
		expect(filled(target)).toBe(4);
		expect(onhover).toHaveBeenCalledWith({ value: 4 });
		slider.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
		flushSync();
		expect(filled(target)).toBe(1);
	});

	it('shows a key change at once while the mouse rests on a star', () => {
		const { target, slider, stars } = render({ value: 2 });
		enter(stars[4], 'mouse');
		expect(filled(target)).toBe(5);
		slider.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
		);
		flushSync();
		expect(filled(target)).toBe(3);
		expect(slider.getAttribute('aria-valuenow')).toBe('3');
	});

	it('shows no preview for a touch', () => {
		const onhover = vi.fn();
		const { target, stars } = render({ value: 1, onhover });
		enter(stars[3], 'touch');
		stars[3].click();
		flushSync();
		expect(onhover).not.toHaveBeenCalled();
		expect(filled(target)).toBe(4);
		enter(stars[2], 'touch');
		expect(filled(target)).toBe(4);
	});
});

describe('Rating focus', () => {
	it('focuses the slider when a star is clicked', () => {
		const { slider, stars } = render({ value: 1 });
		stars[2].focus();
		stars[2].click();
		flushSync();
		expect(document.activeElement).toBe(slider);
	});
});

describe('Rating in a native form', () => {
	it('goes back to its starting rating on reset', async () => {
		const { target, stars } = render({ name: 'stars', value: 2 }, true);
		const form = target as HTMLFormElement;
		stars[4].click();
		flushSync();
		expect(new FormData(form).get('stars')).toBe('5');
		form.reset();
		await new Promise((resolve) => setTimeout(resolve, 5));
		flushSync();
		expect(new FormData(form).get('stars')).toBe('2');
		expect(filled(target)).toBe(2);
	});
});

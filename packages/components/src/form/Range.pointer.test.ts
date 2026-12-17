// @vitest-environment happy-dom

/**
 * Range under a pointer and in a native form: a touch on the track waits to
 * see whether it is a drag, a tap or a page scroll; a drag commits once; a
 * press on two thumbs sitting on one value moves the one that can go there
 * alone; a track press focuses the thumb it moved; a native reset puts the
 * value back.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Range from './Range.svelte';

let teardown: (() => void) | undefined;

beforeAll(() => {
	// A 100px track from x=0 and y=0, so clientX (or 100 - clientY when vertical) is the percentage
	const rect = window.HTMLElement.prototype.getBoundingClientRect;
	window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
		if (!this.classList.contains('range-wrapper')) return rect.call(this);
		return {
			left: 0,
			top: 0,
			right: 100,
			bottom: 100,
			width: 100,
			height: 100,
			x: 0,
			y: 0,
		} as DOMRect;
	};
	const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
	proto.setPointerCapture = () => {};
	proto.releasePointerCapture = () => {};
});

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
	const instance = mount(Range, { target: root, props });
	teardown = () => unmount(instance);
	flushSync();
	const wrapper = target.querySelector<HTMLElement>('.range-wrapper')!;
	const inputs = target.querySelectorAll<HTMLInputElement>('input[type="range"]');
	return { target, wrapper, lower: inputs[0], upper: inputs[1] };
}

function pointer(
	element: Element,
	type: string,
	{ x = 0, y = 50, touch = false }: { x?: number; y?: number; touch?: boolean } = {},
) {
	element.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			pointerId: 1,
			pointerType: touch ? 'touch' : 'mouse',
			clientX: x,
			clientY: y,
		}),
	);
	flushSync();
}

describe('Range touch on the track', () => {
	it('changes nothing when the touch turns into a page scroll', () => {
		const onchange = vi.fn();
		const oninput = vi.fn();
		const { wrapper } = render({ value: 20, onchange, oninput });
		pointer(wrapper, 'pointerdown', { x: 70, touch: true });
		pointer(wrapper, 'pointermove', { x: 71, y: 30, touch: true });
		pointer(wrapper, 'pointercancel', { x: 71, y: 30, touch: true });
		expect(oninput).not.toHaveBeenCalled();
		expect(onchange).not.toHaveBeenCalled();
		expect(wrapper.closest('.range-container')!.classList.contains('dragging')).toBe(
			false,
		);
	});

	it('follows a drag along the slider and ends it on pointercancel', () => {
		const onchange = vi.fn();
		const { wrapper, lower } = render({ value: 20, onchange });
		pointer(wrapper, 'pointerdown', { x: 30, touch: true });
		pointer(wrapper, 'pointermove', { x: 50, touch: true });
		pointer(wrapper, 'pointermove', { x: 60, touch: true });
		expect(lower.value).toBe('60');
		pointer(wrapper, 'pointercancel', { x: 60, touch: true });
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(onchange).toHaveBeenCalledWith({ value: 60 });
		expect(wrapper.closest('.range-container')!.classList.contains('dragging')).toBe(
			false,
		);
	});

	it('moves the thumb to a tapped point', () => {
		const onchange = vi.fn();
		const { wrapper } = render({ value: 20, onchange });
		pointer(wrapper, 'pointerdown', { x: 80, touch: true });
		pointer(wrapper, 'pointerup', { x: 80, touch: true });
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(onchange).toHaveBeenCalledWith({ value: 80 });
	});

	// The touch began on the native input, which runs its own press: Chrome
	// ends it with a change event, and the drag commits on that alone
	it('drags a vertical slider by touch from its thumb, committing once', async () => {
		const onchange = vi.fn();
		const { wrapper, lower } = render({ value: 20, vertical: true, onchange });
		pointer(lower, 'pointerdown', { x: 50, y: 80, touch: true });
		pointer(wrapper, 'pointermove', { x: 50, y: 60, touch: true });
		pointer(wrapper, 'pointermove', { x: 50, y: 40, touch: true });
		pointer(wrapper, 'pointerup', { x: 50, y: 40, touch: true });
		lower.dispatchEvent(new Event('change', { bubbles: true }));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(onchange).toHaveBeenCalledWith({ value: 60 });
	});

	it('still commits that drag where the input sends no change', async () => {
		const onchange = vi.fn();
		const { wrapper, lower } = render({ value: 20, vertical: true, onchange });
		pointer(lower, 'pointerdown', { x: 50, y: 80, touch: true });
		pointer(wrapper, 'pointermove', { x: 50, y: 40, touch: true });
		pointer(wrapper, 'pointerup', { x: 50, y: 40, touch: true });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(onchange).toHaveBeenCalledWith({ value: 60 });
	});
});

describe('Range commits', () => {
	it('commits a native thumb drag once', () => {
		const onchange = vi.fn();
		const { wrapper, lower } = render({ value: 20, onchange });
		lower.dispatchEvent(new Event('gotpointercapture'));
		lower.value = '40';
		lower.dispatchEvent(new Event('input', { bubbles: true }));
		pointer(lower, 'pointerup', { x: 40 });
		lower.dispatchEvent(new Event('change', { bubbles: true }));
		lower.dispatchEvent(new Event('lostpointercapture'));
		flushSync();
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(onchange).toHaveBeenCalledWith({ value: 40 });
		expect(wrapper.closest('.range-container')!.classList.contains('dragging')).toBe(
			false,
		);
	});

	it('commits a mouse drag on the track once', () => {
		const onchange = vi.fn();
		const { wrapper } = render({ value: 20, onchange });
		pointer(wrapper, 'pointerdown', { x: 30 });
		pointer(wrapper, 'pointermove', { x: 45 });
		pointer(wrapper, 'pointerup', { x: 45 });
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(onchange).toHaveBeenCalledWith({ value: 45 });
	});
});

describe('Range thumbs on one value', () => {
	it('moves the upper thumb to a press above both', () => {
		const onchange = vi.fn();
		const { wrapper } = render({ range: true, value: [50, 50], onchange });
		pointer(wrapper, 'pointerdown', { x: 80 });
		pointer(wrapper, 'pointerup', { x: 80 });
		expect(onchange).toHaveBeenCalledWith({ value: [50, 80] });
	});

	it('moves the lower thumb to a press below both', () => {
		const onchange = vi.fn();
		const { wrapper } = render({ range: true, value: [50, 50], onchange });
		pointer(wrapper, 'pointerdown', { x: 20 });
		pointer(wrapper, 'pointerup', { x: 20 });
		expect(onchange).toHaveBeenCalledWith({ value: [20, 50] });
	});

	it('puts the lower thumb on top where both sit at the maximum', () => {
		const { lower } = render({ range: true, value: [100, 100] });
		expect(lower.classList.contains('raised')).toBe(true);
		teardown?.();
		const low = render({ range: true, value: [0, 0] });
		expect(low.lower.classList.contains('raised')).toBe(false);
	});
});

describe('Range focus', () => {
	it('focuses the thumb a track press moved', () => {
		const { wrapper, upper } = render({ range: true, value: [20, 60] });
		const focus = vi.spyOn(upper, 'focus');
		pointer(wrapper, 'pointerdown', { x: 70 });
		pointer(wrapper, 'pointerup', { x: 70 });
		expect(document.activeElement).toBe(upper);
		expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false });
	});
});

describe('Range in a native form', () => {
	it('goes back to its starting value on reset', async () => {
		const { target, wrapper, lower } = render({ name: 'volume', value: 20 }, true);
		const form = target as HTMLFormElement;
		pointer(wrapper, 'pointerdown', { x: 70 });
		pointer(wrapper, 'pointerup', { x: 70 });
		expect(new FormData(form).get('volume')).toBe('70');
		form.reset();
		await new Promise((resolve) => setTimeout(resolve, 5));
		flushSync();
		expect(lower.value).toBe('20');
		expect(new FormData(form).get('volume')).toBe('20');
	});
});

describe('a two-thumb Range in a native form', () => {
	it('submits both values under its name', () => {
		const { target } = render({ name: 'price', range: true, value: [10, 90] }, true);
		const data = new FormData(target as HTMLFormElement);
		expect(data.getAll('price')).toEqual(['10', '90']);
	});
});

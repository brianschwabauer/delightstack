// @vitest-environment happy-dom

/**
 * A finger or a pen outside an open popover only closes it: nothing under it is pressed.
 * A mouse press closes it and still does what it landed on, and the trigger and the
 * popover's own content take a finger as usual.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Harness from './PopoverHarness.test.svelte';

let component: ReturnType<typeof mount> | undefined;
let canvas: HTMLButtonElement;
const heard = vi.fn();
beforeEach(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations ??= () => [];
	proto.animate ??= () => ({ cancel() {}, finished: Promise.resolve() });
	heard.mockClear();
	canvas = document.createElement('button');
	for (const type of ['pointerdown', 'pointerup', 'mousedown', 'click'])
		canvas.addEventListener(type, () => heard(type));
	document.body.append(canvas);
});
afterEach(() => {
	vi.useRealTimers();
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

async function render() {
	const props = $state({ opened: false });
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Harness, { target, props });
	flushSync();
	props.opened = true;
	flushSync();
	// The outside listeners wait for the press that opened it to be over
	await tick();
	await new Promise((resolve) => setTimeout(resolve, 20));
	flushSync();
	return props;
}

/** The events of one tap, in the browser's order */
function tap(element: Element, pointerType: 'touch' | 'pen' | 'mouse') {
	const pointer = {
		bubbles: true,
		cancelable: true,
		isPrimary: true,
		pointerType,
	};
	element.dispatchEvent(new PointerEvent('pointerdown', pointer));
	element.dispatchEvent(new PointerEvent('pointerup', pointer));
	element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
	element.dispatchEvent(new PointerEvent('click', pointer));
	flushSync();
}

describe('a press outside an open popover', () => {
	it.each(['touch', 'pen'] as const)('by %s only closes it', async (pointer) => {
		const props = await render();
		tap(canvas, pointer);
		expect(props.opened).toBe(false);
		expect(heard).not.toHaveBeenCalled();
	});

	it('by mouse closes it and presses what it landed on', async () => {
		const props = await render();
		tap(canvas, 'mouse');
		expect(props.opened).toBe(false);
		expect(heard.mock.calls.flat()).toEqual([
			'pointerdown',
			'pointerup',
			'mousedown',
			'click',
		]);
	});

	it('leaves the next tap alone', async () => {
		await render();
		tap(canvas, 'touch');
		tap(canvas, 'touch');
		expect(heard).toHaveBeenCalledTimes(4);
	});
});

it('a finger on its own content is a normal press', async () => {
	const props = await render();
	const inside = document.querySelector('.inside')!;
	inside.addEventListener('click', () => heard('inside'));
	tap(inside, 'touch');
	expect(heard).toHaveBeenCalledWith('inside');
	expect(props.opened).toBe(true);
});

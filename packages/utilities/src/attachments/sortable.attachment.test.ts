// @vitest-environment happy-dom

/**
 * A finger drags an item by its handle at once, as a mouse does. Without a
 * handle it has to rest on the item first, so a swipe over the list scrolls.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sortable, type SortableOptions } from './sortable.attachment.svelte.js';

// happy-dom lays nothing out and has no Web Animations API
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
		configurable: true,
		get: () => document.body,
	});
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations = () => [];
	proto.animate = () => ({ finished: Promise.resolve() });
});

let cleanup: (() => void) | void;
afterEach(() => {
	cleanup?.();
	document.body.innerHTML = '';
});

function render(options: Partial<SortableOptions> = {}) {
	document.body.innerHTML =
		'<ul><li><i class="grip"></i>a</li><li><i class="grip"></i>b</li></ul>';
	cleanup = sortable({ onsort: vi.fn(), ...options })(document.querySelector('ul')!);
	return document.querySelector<HTMLElement>('li')!;
}

function touch(target: EventTarget, type: string, clientY: number) {
	target.dispatchEvent(
		new PointerEvent(type, {
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			bubbles: true,
			clientX: 5,
			clientY,
		}),
	);
}

describe('sortable under a finger', () => {
	it('drags by the handle as soon as it moves', () => {
		const item = render({ handle: '.grip' });
		touch(item.querySelector('.grip')!, 'pointerdown', 10);
		touch(window, 'pointermove', 20);
		expect(item.hasAttribute('data-dragging')).toBe(true);
	});

	it('leaves a tap on the handle a tap', () => {
		const onsort = vi.fn();
		const item = render({ handle: '.grip', onsort });
		const grip = item.querySelector<HTMLElement>('.grip')!;
		const onclick = vi.fn();
		grip.addEventListener('click', onclick);
		touch(grip, 'pointerdown', 10);
		touch(window, 'pointerup', 10);
		grip.click();
		expect(onclick).toHaveBeenCalledOnce();
		expect(onsort).not.toHaveBeenCalled();
	});

	it('scrolls when it moves on an item without a handle', () => {
		const item = render();
		touch(item, 'pointerdown', 10);
		touch(window, 'pointermove', 20);
		touch(window, 'pointermove', 40);
		expect(item.hasAttribute('data-dragging')).toBe(false);
	});
});

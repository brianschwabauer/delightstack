// @vitest-environment happy-dom

/**
 * Counter shows its real number until its count starts, so a page printed or read
 * before it scrolls into view has no 0 in it. One on screen as it mounts starts at 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Counter from './Counter.svelte';

let intersect: () => void = () => {};
let reduced_motion = false;
let top = 2000;
let frames: FrameRequestCallback[] = [];
let now = 0;
let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	reduced_motion = false;
	top = 2000;
	frames = [];
	now = 0;
	vi.stubGlobal(
		'IntersectionObserver',
		class {
			constructor(callback: (entries: unknown[]) => void) {
				intersect = () => {
					callback([
						{ isIntersecting: true, intersectionRatio: 1, boundingClientRect: { y: 0 } },
					]);
					flushSync();
				};
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	vi.spyOn(window, 'matchMedia').mockImplementation(
		() =>
			({
				matches: reduced_motion,
				addEventListener() {},
				removeEventListener() {},
			}) as unknown as MediaQueryList,
	);
	vi.spyOn(performance, 'now').mockImplementation(() => now);
	vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
		frames.push(callback);
		return frames.length;
	});
	vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
		frames[id - 1] = () => {};
	});
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
		() => new DOMRect(0, top, 50, 20),
	);
});
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown> = {}) {
	component = mount(Counter, { target: document.body, props: { value: 1284, ...props } });
	flushSync();
}
function frame(at: number) {
	now = at;
	const due = frames;
	frames = [];
	for (const callback of due) callback(now);
	flushSync();
}
const shown = () => document.querySelector('.counter .value')?.textContent;

describe('Counter before its count', () => {
	it('shows its number until it scrolls into view, then counts up to it', () => {
		render();
		expect(shown()).toBe('1,284');
		intersect();
		expect(shown()).toBe('0');
		frame(50);
		expect(shown()).not.toBe('1,284');
		frame(2000);
		expect(shown()).toBe('1,284');
	});

	it('starts at 0 when it is on screen as it mounts', () => {
		top = 100;
		render();
		expect(shown()).toBe('0');
	});

	it('prints its number, also mid-count', () => {
		top = 100;
		render();
		window.dispatchEvent(new Event('beforeprint'));
		flushSync();
		expect(shown()).toBe('1,284');
		intersect();
		frame(50);
		expect(shown()).not.toBe('1,284');
		window.dispatchEvent(new Event('beforeprint'));
		flushSync();
		expect(shown()).toBe('1,284');
	});

	it('shows its number at once with reduced motion', () => {
		reduced_motion = true;
		top = 100;
		render();
		expect(shown()).toBe('1,284');
		intersect();
		expect(shown()).toBe('1,284');
	});
});

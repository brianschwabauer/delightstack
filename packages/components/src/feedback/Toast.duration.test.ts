// @vitest-environment happy-dom

/**
 * How long a toast stays: an error 10 seconds, and one that offers an action until it
 * is answered, unless it is given a duration.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Toaster, { toast } from './Toast.svelte';

// The countdown runs on animation frames: run them by hand, on a clock the test sets
let frames: FrameRequestCallback[] = [];
let now = 0;
let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations ??= () => [];
	proto.animate ??= () => ({ cancel() {}, finished: Promise.resolve() });
	frames = [];
	now = 0;
	vi.spyOn(performance, 'now').mockImplementation(() => now);
	vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
		frames.push(callback);
		return frames.length;
	});
	vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
		frames[id - 1] = () => {};
	});
	component = mount(Toaster, { target: document.body, props: {} });
	flushSync();
});
afterEach(() => {
	toast.dismiss();
	flushSync();
	if (component) unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

function advance(ms: number) {
	for (const end = now + ms; now < end; ) {
		now = Math.min(end, now + 100);
		const due = frames;
		frames = [];
		for (const frame of due) frame(now);
		flushSync();
	}
}
const showing = (message: string) =>
	Array.from(document.querySelectorAll('.toast:not(.dismissed) .title')).some(
		(title) => title.textContent === message,
	);
const action = { label: 'Retry', onclick: () => {} };

describe('Toast duration', () => {
	it('keeps an error for 10 seconds', () => {
		toast('Saved');
		toast.error('Failed');
		flushSync();
		advance(5000);
		expect(showing('Saved')).toBe(false);
		advance(4500);
		expect(showing('Failed')).toBe(true);
		advance(1000);
		expect(showing('Failed')).toBe(false);
	});

	it('keeps an error with an action until it is answered', () => {
		toast.error('Upload failed', { action });
		flushSync();
		advance(60_000);
		expect(showing('Upload failed')).toBe(true);
	});

	it('takes the duration it is given', () => {
		toast.error('Brief', { duration: 1000 });
		toast.error('Brief with an action', { duration: 1000, action });
		flushSync();
		advance(4000);
		expect(showing('Brief')).toBe(false);
		expect(showing('Brief with an action')).toBe(false);
	});
});

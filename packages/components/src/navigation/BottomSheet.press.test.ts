// @vitest-environment happy-dom

/**
 * A press holds the sheet where it is, even mid-move: the opening move stops
 * under the finger instead of starting again at once and fighting the drag,
 * and finishes once a press that never became a drag lets go. A closing sheet
 * finishes closing: a press used to stop it part-way down for good. A press on
 * something with its own drag leaves the sheet alone, and a snap set mid-move
 * is where the sheet ends up.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { preloadFocusTrap } from '@delightstack/utilities';
import Harness from './BottomSheetHarness.test.svelte';

const PANEL_HEIGHT = 400;

beforeAll(() => preloadFocusTrap());

// happy-dom has no Web Animations API and lays nothing out: give the panel a height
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
	Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', {
		configurable: true,
		get(this: HTMLElement) {
			return this.classList.contains('panel') ? PANEL_HEIGHT : 0;
		},
	});
});

// The sheet moves on animation frames: run them by hand, on a clock the test sets
let frames: FrameRequestCallback[] = [];
let now = 0;
beforeEach(() => {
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
});

function advance(ms: number) {
	const end = now + ms;
	while (now < end) {
		now = Math.min(end, now + 16);
		const due = frames;
		frames = [];
		for (const frame of due) frame(now);
		flushSync();
	}
}

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
	vi.restoreAllMocks();
});

const panel = () => document.querySelector<HTMLElement>('.panel');
const offset = () =>
	parseFloat(
		document
			.querySelector<HTMLElement>('.bottom-sheet')!
			.style.getPropertyValue('--offset'),
	);

async function openSheet(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Harness, { target, props });
	flushSync();
	target.querySelector<HTMLButtonElement>('.opener')!.click();
	flushSync();
	// openSheet waits a tick before it starts the move
	await Promise.resolve();
	await Promise.resolve();
	flushSync();
}

function press(
	el: Element,
	type: 'pointerdown' | 'pointermove' | 'pointerup',
	clientY = 500,
) {
	const init = { pointerId: 1, bubbles: true, clientX: 10, clientY, button: 0 };
	(type === 'pointerdown' ? el : window).dispatchEvent(new PointerEvent(type, init));
	flushSync();
}

describe('BottomSheet under a press', () => {
	it('holds still mid-open, then finishes the move once let go', async () => {
		await openSheet();
		advance(100);
		const held = offset();
		expect(held).toBeGreaterThan(0);
		expect(held).toBeLessThan(PANEL_HEIGHT);

		press(panel()!, 'pointerdown');
		advance(300);
		expect(offset()).toBe(held);

		press(panel()!, 'pointerup');
		advance(600);
		expect(offset()).toBe(PANEL_HEIGHT);
	});

	it('finishes closing when pressed on the way down', async () => {
		await openSheet();
		advance(600);
		expect(offset()).toBe(PANEL_HEIGHT);

		press(document.querySelector('.backdrop')!, 'pointerdown');
		advance(100);
		expect(offset()).toBeLessThan(PANEL_HEIGHT);

		press(panel()!, 'pointerdown');
		press(panel()!, 'pointerup');
		advance(400);
		expect(panel()).toBeNull();
	});

	it('stays put when the press starts on something with its own drag', async () => {
		await openSheet();
		advance(600);

		const dragTo = (selector: string) => {
			press(document.querySelector(selector)!, 'pointerdown');
			press(panel()!, 'pointermove', 560);
			const dragged = offset();
			// Back up, or letting go would flick the sheet away
			press(panel()!, 'pointermove', 500);
			press(panel()!, 'pointerup', 500);
			advance(600);
			return dragged;
		};
		expect(dragTo('.grip')).toBe(PANEL_HEIGHT);
		expect(dragTo('.dots')).toBe(PANEL_HEIGHT);
		expect(dragTo('.scrubber')).toBe(PANEL_HEIGHT);
		expect(dragTo('.text')).toBe(PANEL_HEIGHT - 60);
		expect(dragTo('.handle')).toBeLessThan(PANEL_HEIGHT);
	});

	it('goes to a snap that was set while it was moving', async () => {
		await openSheet({ snap_points: [100, 300] });
		advance(100);
		document.querySelector<HTMLButtonElement>('.small')!.click();
		flushSync();
		advance(1200);
		expect(offset()).toBe(100);
	});
});

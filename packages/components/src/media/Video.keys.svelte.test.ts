// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import Video from './Video.svelte';

// happy-dom has no Web Animations API; the menus' transitions use it. It also
// can't play media: play() and load() are stubbed, and `paused` follows them.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({
			cancel() {},
			finish() {},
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
	vi.restoreAllMocks();
});

function setup(props: ComponentProps<typeof Video>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Video, { target, props: { lazy: false, ...props } });
	teardown = () => unmount(component);
	flushSync();
	return target;
}

const key = (el: Element, k: string) => {
	el.dispatchEvent(
		new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
	);
	flushSync();
};
const openSpeed = (target: HTMLElement) => {
	const button = target.querySelector<HTMLButtonElement>(
		'[aria-label="Playback speed"]',
	)!;
	button.focus();
	button.click();
	flushSync();
	return button;
};
const items = (target: HTMLElement) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));

describe('Video menus', () => {
	// The menus ignored Escape: the player's own keys skip a focused button.
	it('closes the speed menu on Escape, back onto its button', () => {
		const target = setup({ src: '/a.mp4' });
		const button = openSpeed(target);
		key(button, 'ArrowDown');
		expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
		key(document.activeElement!, 'Escape');
		expect(button.getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(button);
	});

	it('moves through the menu with the arrows, Home and End', () => {
		const target = setup({ src: '/a.mp4' });
		const button = openSpeed(target);
		key(button, 'ArrowDown'); // onto the current speed, 1x
		expect(document.activeElement?.textContent?.trim()).toBe('1x');
		key(document.activeElement!, 'ArrowDown');
		expect(document.activeElement?.textContent?.trim()).toBe('1.25x');
		key(document.activeElement!, 'End');
		expect(document.activeElement?.textContent?.trim()).toBe('2x');
		key(document.activeElement!, 'ArrowDown');
		expect(document.activeElement?.textContent?.trim()).toBe('0.5x');
		key(document.activeElement!, 'Home');
		expect(document.activeElement?.textContent?.trim()).toBe('0.5x');
		key(document.activeElement!, 'ArrowUp');
		expect(document.activeElement?.textContent?.trim()).toBe('2x');
	});

	// The picked item left with the menu and focus dropped on the page.
	it('hands focus back to the button after a pick', () => {
		const target = setup({ src: '/a.mp4' });
		const button = openSpeed(target);
		const option = items(target).find((item) => item.textContent?.trim() === '1.5x')!;
		option.focus();
		option.click();
		flushSync();
		expect(button.getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(button);
	});

	it('closes when focus leaves it', () => {
		const target = setup({ src: '/a.mp4' });
		const button = openSpeed(target);
		const last = items(target).at(-1)!;
		last.focus();
		const outside = document.createElement('button');
		document.body.append(outside);
		outside.focus();
		flushSync();
		expect(button.getAttribute('aria-expanded')).toBe('false');
	});
});

describe('Video play button', () => {
	// It was drawn across the error, whose icon it covered.
	it('is not drawn over the error', () => {
		const target = setup({ src: '/a.mp4' });
		expect(target.querySelector('.big-play')).not.toBeNull();
		target.querySelector('video')!.dispatchEvent(new Event('error'));
		flushSync();
		expect(target.querySelector('.error')).not.toBeNull();
		expect(target.querySelector('.big-play')).toBeNull();
	});

	// It goes away once playing, and focus went with it to the page body, so
	// Space and the arrows stopped working.
	it('leaves focus on the player once it is pressed', () => {
		vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(
			function (this: HTMLMediaElement) {
				this.dispatchEvent(new Event('play'));
				return Promise.resolve();
			},
		);
		const target = setup({ src: '/a.mp4' });
		const play = target.querySelector<HTMLButtonElement>('.big-play')!;
		play.focus();
		play.click();
		flushSync();
		expect(target.querySelector('.big-play')).toBeNull();
		expect(document.activeElement).toBe(target.querySelector('.video'));
	});
});

describe('Video source', () => {
	// A <source> child's new src never reloads the element: the player went on
	// showing the first video, and its error stayed up.
	it('loads a new src and clears the old error', () => {
		const load = vi
			.spyOn(HTMLMediaElement.prototype, 'load')
			.mockImplementation(() => {});
		const props = $state({ src: '/a.mp4', lazy: false });
		const target = document.createElement('div');
		document.body.appendChild(target);
		const component = mount(Video, { target, props });
		teardown = () => unmount(component);
		flushSync();
		target.querySelector('video')!.dispatchEvent(new Event('error'));
		flushSync();
		expect(target.querySelector('.error')).not.toBeNull();
		load.mockClear();

		props.src = '/b.mp4';
		flushSync();
		expect(target.querySelector('source')?.getAttribute('src')).toBe('/b.mp4');
		expect(load).toHaveBeenCalledTimes(1);
		expect(target.querySelector('.error')).toBeNull();
		expect(target.querySelector('.big-play')).not.toBeNull();
	});
});

describe('Video touch', () => {
	// A tap on a playing video with its controls hidden paused it; the tap was
	// meant to bring the controls back.
	it('shows the hidden controls on a tap instead of pausing', () => {
		vi.useFakeTimers();
		try {
			let paused = true;
			vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(
				() => paused,
			);
			vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(
				function (this: HTMLMediaElement) {
					paused = false;
					this.dispatchEvent(new Event('play'));
					return Promise.resolve();
				},
			);
			const pause = vi
				.spyOn(HTMLMediaElement.prototype, 'pause')
				.mockImplementation(function (this: HTMLMediaElement) {
					paused = true;
					this.dispatchEvent(new Event('pause'));
				});
			const target = setup({ src: '/a.mp4' });
			const video = target.querySelector('video')!;
			const controls = target.querySelector('.controls')!;
			video.click(); // a mouse click plays
			flushSync();
			vi.advanceTimersByTime(3000);
			flushSync();
			expect(controls.classList.contains('hidden')).toBe(true);

			const tap = () => {
				video.dispatchEvent(
					new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }),
				);
				video.click();
				flushSync();
			};
			tap();
			expect(pause).not.toHaveBeenCalled();
			expect(controls.classList.contains('hidden')).toBe(false);
			// With the controls up, a tap pauses
			tap();
			expect(pause).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

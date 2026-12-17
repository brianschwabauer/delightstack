// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import Video from './Video.svelte';

// happy-dom has no Web Animations API; the menus' transitions use it. The stub
// only keeps them mountable.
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
});

function setup(props: ComponentProps<typeof Video>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Video, { target, props: { lazy: false, ...props } });
	teardown = () => unmount(component);
	flushSync();
	return target;
}

describe('Video errors', () => {
	// A <source> that fails fires a non-bubbling error at the <source>, never at
	// the video, so a 404 used to leave a black box with no message.
	it('shows the error overlay when the last source fails', async () => {
		const target = setup({
			src: [
				{ src: '/a.webm', type: 'video/webm' },
				{ src: '/a.mp4', type: 'video/mp4' },
			],
		});
		await Promise.resolve();
		const sources = target.querySelectorAll('source');
		expect(sources).toHaveLength(2);

		sources[0].dispatchEvent(new Event('error'));
		flushSync();
		expect(target.querySelector('.error')).toBeNull();

		sources[1].dispatchEvent(new Event('error'));
		flushSync();
		expect(target.querySelector('.error')?.textContent).toContain(
			'Video could not be loaded',
		);
	});
});

describe('Video speed', () => {
	// load() (a quality switch) resets playbackRate to defaultPlaybackRate, so
	// the chosen speed must be the default too.
	it('makes the chosen speed the default rate', () => {
		const target = setup({ src: '/a.mp4' });
		const speed = target.querySelector<HTMLButtonElement>(
			'[aria-label="Playback speed"]',
		)!;
		speed.click();
		flushSync();
		const option = Array.from(
			target.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
		).find((item) => item.textContent?.trim() === '1.5x')!;
		option.click();
		flushSync();
		const video = target.querySelector('video')!;
		expect(video.playbackRate).toBe(1.5);
		expect(video.defaultPlaybackRate).toBe(1.5);
	});
});

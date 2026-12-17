// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import Typewriter from './Typewriter.svelte';

let component: ReturnType<typeof mount> | undefined;
const original_match_media = window.matchMedia;
beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.useRealTimers();
	window.matchMedia = original_match_media;
	document.body.innerHTML = '';
});

function mountTypewriter(props: ComponentProps<typeof Typewriter>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Typewriter, { target, props });
	flushSync();
	return target;
}

const typed = (root: HTMLElement) => root.querySelector('.text')?.textContent ?? '';

/** Each text the typewriter shows over `ms` of the virtual clock, in order. */
function watch(root: HTMLElement, ms: number) {
	const seen: string[] = [];
	for (let t = 0; t < ms; t += 2) {
		vi.advanceTimersByTime(2);
		flushSync();
		const now = typed(root);
		if (seen.at(-1) !== now) seen.push(now);
	}
	return seen.filter(Boolean);
}

/** Every prefix of `text` a reader would call whole: one more character each. */
function wholePrefixes(text: string) {
	const characters = Array.from(
		new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
		(part) => part.segment,
	);
	return characters.map((_, i) => characters.slice(0, i + 1).join(''));
}

describe('Typewriter characters', () => {
	it('types an emoji, a flag or a skin tone whole, never half of one', () => {
		const text = 'Go 🚀👍🏽🇺🇸👨‍👩‍👧';
		const root = mountTypewriter({ text, speed: 10, delay: 0 });
		expect(watch(root, 1000)).toEqual(wholePrefixes(text));
	});

	it('backspaces an emoji whole on the way to the next text', () => {
		const root = mountTypewriter({
			text: ['Go 🚀', 'Go 🚁'],
			speed: 10,
			delete_speed: 10,
			delay: 0,
			pause_between: 20,
			loop: false,
		});
		// The two rockets share their first UTF-16 unit, which is no character of its own
		expect(watch(root, 1000)).toEqual(['G', 'Go', 'Go ', 'Go 🚀', 'Go ', 'Go 🚁']);
	});
});

describe('Typewriter reduced motion events', () => {
	it('starts before it completes', () => {
		window.matchMedia = ((query: string) => ({
			matches: query.includes('reduce'),
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		const events: string[] = [];
		const root = mountTypewriter({
			text: 'Welcome.',
			onstart: () => events.push('start'),
			oncomplete: () => events.push('complete'),
		});
		expect(typed(root)).toBe('Welcome.');
		expect(events).toEqual(['start', 'complete']);
	});
});

// @vitest-environment happy-dom

/**
 * A new text backspaces to what it shares with the old one, a punctuation pause
 * comes once the mark is on screen, and reduced motion swaps whole texts
 * instead of showing only the first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Typewriter from './Typewriter.svelte';

let component: ReturnType<typeof mount> | undefined;
const original_match_media = window.matchMedia;
beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.useRealTimers();
	vi.restoreAllMocks();
	window.matchMedia = original_match_media;
	document.body.innerHTML = '';
});

function mountTypewriter(props: Record<string, unknown> & { text: string | string[] }) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Typewriter, { target, props });
	flushSync();
	return target;
}

const typed = (root: HTMLElement) => root.querySelector('.text')?.textContent ?? '';

function advance(ms: number) {
	vi.advanceTimersByTime(ms);
	flushSync();
}

/** Each text the typewriter shows over `ms` of the virtual clock, in order. */
function watch(root: HTMLElement, ms: number) {
	const seen: string[] = [];
	for (let t = 0; t < ms; t += 2) {
		advance(2);
		const now = typed(root);
		if (seen.at(-1) !== now) seen.push(now);
	}
	return seen;
}

describe('Typewriter', () => {
	it('backspaces to what a new text shares with the old one, then types the rest', () => {
		const props = $state({ text: 'Hello world', speed: 10, delay: 0 });
		const root = mountTypewriter(props);
		advance(45);
		expect(typed(root)).toBe('Hell');
		props.text = 'Help me';
		flushSync();
		expect(watch(root, 1000)).toEqual([
			'Hell',
			'Hel',
			'Help',
			'Help ',
			'Help m',
			'Help me',
		]);
	});

	it('pauses after a punctuation mark is typed, not before', () => {
		const root = mountTypewriter({ text: 'Hi. Yo', speed: 10, delay: 0 });
		advance(35);
		expect(typed(root)).toBe('Hi.');
		advance(20);
		expect(typed(root)).toBe('Hi.');
		advance(10);
		expect(typed(root)).toBe('Hi. ');
	});

	it('swaps whole texts under reduced motion', () => {
		window.matchMedia = ((query: string) => ({
			matches: query.includes('reduce'),
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		const oncomplete = vi.fn();
		const onloop = vi.fn();
		const root = mountTypewriter({
			text: ['One', 'Two'],
			pause_between: 100,
			oncomplete,
		});
		expect(typed(root)).toBe('One');
		advance(100);
		expect(typed(root)).toBe('Two');
		advance(100);
		expect(typed(root)).toBe('Two');
		expect(oncomplete).toHaveBeenCalledOnce();

		unmount(component!);
		document.body.innerHTML = '';
		const looping = mountTypewriter({
			text: ['One', 'Two'],
			pause_between: 100,
			loop: true,
			onloop,
		});
		advance(200);
		expect(typed(looping)).toBe('One');
		expect(onloop).toHaveBeenCalledWith({ index: 0 });
	});
});

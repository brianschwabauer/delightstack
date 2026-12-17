// @vitest-environment happy-dom

/**
 * A ThemeToggle with `disable_auto` only ever shows light or dark: it never
 * starts on auto, even when nothing is stored and `theme` is left at its default.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ThemeToggle from './ThemeToggle.svelte';

beforeAll(() => {
	window.matchMedia ??= ((query: string) => ({
		matches: false,
		media: query,
		addEventListener() {},
		removeEventListener() {},
	})) as unknown as typeof window.matchMedia;
});

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
	// A click stores the chosen theme, which the next toggle would start on
	globalThis.localStorage?.clear();
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(ThemeToggle, { target, props }));
	flushSync();
	return target.querySelector('button')!;
}

describe('ThemeToggle with disable_auto', () => {
	it('starts on light rather than auto', () => {
		const button = render({ disable_auto: true, apply_theme: false });
		expect(button.classList.contains('is-auto')).toBe(false);
		expect(button.getAttribute('aria-label')).toBe('Theme: light');
		button.click();
		flushSync();
		expect(button.getAttribute('aria-label')).toBe('Theme: dark');
		button.click();
		flushSync();
		expect(button.getAttribute('aria-label')).toBe('Theme: light');
	});

	it('still starts on auto without it', () => {
		const button = render({ apply_theme: false });
		expect(button.classList.contains('is-auto')).toBe(true);
	});
});

// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import TypewriterHarness from './TypewriterHarness.test.svelte';

const original_match_media = window.matchMedia;
afterEach(() => {
	window.matchMedia = original_match_media;
	document.body.innerHTML = '';
});

function reduceMotion() {
	window.matchMedia = ((query: string) => ({
		matches: query.includes('reduce'),
		media: query,
		addEventListener() {},
		removeEventListener() {},
	})) as unknown as typeof window.matchMedia;
}

describe('Typewriter reduced motion', () => {
	// The text shows at once and oncomplete runs from the start effect. A
	// handler that read state used to become that effect's dependency, so
	// each call reran the effect until Svelte gave up.
	it('shows the text and completes once', () => {
		reduceMotion();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const harness = mount(TypewriterHarness, { target });
		flushSync();
		expect(target.querySelector('.text')?.textContent).toBe('Welcome.');
		expect(target.querySelector('.completed')?.textContent).toBe('1');
		unmount(harness);
	});
});

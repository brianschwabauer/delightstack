/**
 * A callout in server HTML is on screen from the first paint: no reveal waiting for
 * hydration, so nothing shifts and it shows without JavaScript. `live={false}` takes a
 * permanent callout out of the live regions.
 */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Callout from './Callout.svelte';

/** The callout's opening tag, as the server writes it */
const openingTag = (props: Record<string, unknown>) =>
	render(Callout, { props }).body.match(
		/<(?:div|aside)[^>]*class="[^"]*callout[^>]*>/,
	)?.[0] ?? '';

describe('Callout server render', () => {
	it('renders without the enter animation, as a live region', () => {
		const tag = openingTag({ title: 'Saved', error: true });
		expect(tag).not.toBe('');
		expect(tag).not.toMatch(/\benter\b/);
		expect(tag).toContain('role="alert"');
		expect(openingTag({ title: 'Saved' })).toContain('role="status"');
	});

	it('is no live region when `live` is false', () => {
		expect(openingTag({ title: 'Note', live: false })).not.toContain('role=');
	});
});

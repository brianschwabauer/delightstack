/**
 * The visually hidden "Media Item n of m" status stays in the server-rendered
 * HTML, but says nothing until there are items to count.
 */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Carousel from './Carousel.svelte';
import Gallery from './Gallery.svelte';

/** The text of every status element, in document order. */
const statuses = (html: string) =>
	[
		...html.matchAll(
			/<div class="visuallyhidden[^"]*" aria-live="polite"[^>]*>([\s\S]*?)<\/div>/g,
		),
	].map((m) => m[1].replace(/<!--.*?-->/g, '').trim());

describe('Carousel on the server', () => {
	// Items register after mount, so the server always renders an empty list.
	it('keeps the status element but leaves it empty', () => {
		const { body } = render(Carousel, {
			props: { inline: true, items: ['https://example.com/a.jpg'] },
		});
		expect(statuses(body)).toEqual(['']);
	});
});

describe('Gallery on the server', () => {
	// The slider holds a Carousel, with its own status, ahead of the Gallery's.
	it('keeps the slider status element empty with no items', () => {
		const { body } = render(Gallery, { props: { display: 'slider', items: [] } });
		expect(statuses(body)).toEqual(['', '']);
	});

	it('counts the items it has', () => {
		const { body } = render(Gallery, {
			props: {
				display: 'slider',
				items: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
			},
		});
		expect(statuses(body)).toEqual(['', 'Media Item 1 of 2']);
	});
});

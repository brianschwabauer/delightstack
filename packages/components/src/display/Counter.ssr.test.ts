/** The server renders the number itself, so the page is right before scripts run. */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Counter from './Counter.svelte';
import Stat from './Stat.svelte';

const text = (html: string) => html.replace(/<!--.*?-->|<[^>]+>/g, '');

describe('Counter on the server', () => {
	it('shows the value, with the decimals it has', () => {
		expect(text(render(Counter, { props: { value: 1284 } }).body)).toContain('1,284');
		expect(text(render(Counter, { props: { value: 4.8 } }).body)).toContain('4.8');
	});

	it('takes a fixed number of decimals', () => {
		const { body } = render(Counter, { props: { value: 4, decimals: 2 } });
		expect(text(body)).toContain('4.00');
	});
});

describe('Stat on the server', () => {
	it('shows the value, animated or not', () => {
		for (const animated of [true, false]) {
			const { body } = render(Stat, { props: { label: 'Rating', value: 4.8, animated } });
			expect(text(body)).toContain('4.8');
		}
	});
});

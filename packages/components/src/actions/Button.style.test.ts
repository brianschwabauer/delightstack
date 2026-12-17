/**
 * An app's own `style` reaches the button whole. Button set its `size` font
 * with a `style:font-size` directive, which stripped `font-size` from `style`
 * even with no `size`, so an unsized button ignored an app's font-size.
 */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Button from './Button.svelte';

const wrapperStyle = (props: Record<string, unknown>) =>
	render(Button, { props }).body.match(
		/<div[^>]*class="button[^"]*"[^>]*style="([^"]*)"/,
	)?.[1];

describe('Button style', () => {
	it("keeps an app's font-size when the button has no size", () => {
		expect(wrapperStyle({ style: 'font-size: inherit; color: red' })).toMatch(
			/font-size: inherit/,
		);
	});

	it("sets a size's font after the app's style", () => {
		const style = wrapperStyle({ style: 'color: red', size: '000' });
		expect(style).toMatch(/color: red/);
		expect(style).toMatch(/font-size: 0\.6875rem/);
	});
});

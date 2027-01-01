/**
 * Server HTML renders a Button disabled until it hydrates, so nobody clicks a
 * button that can't respond yet. Submit buttons wait too: before hydration the
 * browser would submit the form itself, skipping `onsubmit` and validation. A
 * Button with `href` is a link, which works without scripts.
 */
import { describe, expect, it } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import Button from './Button.svelte';

const tagOf = (html: string) => html.match(/<(?:button|a)[^>]*>/)![0];

describe('Button on the server', () => {
	it('disables every button until it hydrates', () => {
		for (const type of ['button', 'submit', 'reset'] as const) {
			const tag = tagOf(render(Button, { props: { type } }).body);
			expect(tag).toMatch(/\sdisabled/);
			expect(tag).toContain('tabindex="-1"');
		}
	});

	it('disables the dropdown arrow too, beside a button or a link', () => {
		for (const href of [undefined, '/pricing']) {
			const { body } = render(Button, {
				props: {
					href,
					dropdown: createRawSnippet(() => ({ render: () => '<p></p>' })),
				},
			});
			expect(body.match(/<button[^>]*dropdown-trigger[^>]*>/)![0]).toMatch(/\sdisabled/);
		}
	});

	it('leaves a link enabled', () => {
		const tag = tagOf(render(Button, { props: { href: '/pricing' } }).body);
		expect(tag).toMatch(/^<a/);
		expect(tag).not.toMatch(/disabled/);
		expect(tag).toContain('tabindex="0"');
	});
});

/** A label stays on one line unless the button has `wrap`, and forced colors show which button is active. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { compile } from 'svelte/compiler';
import Button from './Button.svelte';

const source = readFileSync(
	fileURLToPath(new URL('./Button.svelte', import.meta.url)),
	'utf8',
);
const css = compile(source, { css: 'external', filename: 'Button.svelte' }).css!.code;
const classes = (props: Record<string, unknown>) =>
	render(Button, { props })
		.body.match(/<div[^>]*class="(button[^"]*)"/)?.[1]
		.split(' ');

describe('Button wrap', () => {
	it('is off by default', () => {
		expect(classes({})).not.toContain('wrap');
		expect(classes({ wrap: true })).toContain('wrap');
	});

	it('lets the label break', () => {
		expect(css).toMatch(/&\.wrap > [^{]*\{\s*white-space: normal/);
	});
});

describe('Button in forced colors', () => {
	it('draws the active button in the highlight colors', () => {
		const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
		expect(forced).toMatch(/\.button\.active[^{]*\{[^}]*background: Highlight/);
	});
});

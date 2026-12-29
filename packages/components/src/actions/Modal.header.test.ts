/**
 * A button in the header's end sits as far from the panel's side as from its
 * top. The bar is pulled out over the panel's padding by negative margins, so
 * the two distances are the padding plus the margin on each side, and on the
 * side also what the bar leaves above a control.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';

const source = readFileSync(
	fileURLToPath(new URL('./Modal.svelte', import.meta.url)),
	'utf8',
);
const css = compile(source, {
	css: 'external',
	filename: 'Modal.svelte',
}).css!.code.replace(/\/\*[\s\S]*?\*\//g, '');

/** The desktop bar's rule, with the rule for a dialog without a close button in it */
const bar = css.match(/&\.bar[^{]*\{\s*padding: 0;[\s\S]*?&\.no-close[^{]*\{[^}]*\}/)![0];
const [with_close, no_close] = bar.split(/&\.no-close[^{]*\{/);

const rem = (rule: string, pattern: RegExp) => Number(rule.match(pattern)![1]);
const [, padding_top, padding_end] = css
	.match(/padding: ([\d.]+)rem ([\d.]+)rem [\d.]+rem;/)!
	.map(Number);

/** What the end margin adds to line a control up with its own gap to the bar's top */
const ABOVE_CONTROL =
	/margin-inline-end: calc\(\s*(-[\d.]+)rem \+\s*\(4rem - var\(--control-font-1, 1rem\) \* var\(--control-height-ratio, 3\)\) \/ 2\s*\)/;

describe('Modal header end', () => {
	it('is as far from the side as from the top', () => {
		const top = padding_top + rem(with_close, /margin: (-[\d.]+)rem/);
		expect(padding_end + rem(with_close, ABOVE_CONTROL)).toBe(top);
		expect(with_close).toMatch(/height: 4rem/);
	});

	it('is as far from the side as from the top without a close button', () => {
		const top = padding_top + rem(no_close, /margin-block-start: (-[\d.]+)rem/);
		expect(padding_end + rem(no_close, ABOVE_CONTROL)).toBe(top);
	});
});

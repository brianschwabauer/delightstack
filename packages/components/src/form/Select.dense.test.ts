/** The clear button's padding is hit area only: it takes no room in the field's height. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';

const source = readFileSync(
	fileURLToPath(new URL('./Select.svelte', import.meta.url)),
	'utf8',
);
const css = compile(source, { css: 'external', filename: 'Select.svelte' }).css!.code;

describe('Select clear button', () => {
	it('gives back the height its padding adds, so picking a value leaves a dense field as tall as it was', () => {
		const rule = css.match(/\.clear\.svelte-\w+ \{[^}]*margin[^}]*\}/)?.[0] ?? '';
		const padding = rule.match(/\bpadding: ([\d.]+em)/)?.[1];
		expect(padding).toBeTruthy();
		expect(rule).toContain(`margin: -${padding} 0`);
	});
});

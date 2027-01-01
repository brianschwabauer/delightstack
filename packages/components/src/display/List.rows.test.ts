/**
 * The first and last rows also hold the list's inset. They used to be no taller for it, so their
 * highlights came out a few pixels shorter than the rows between them. And a host sets the row
 * height in one place: the rows, the loading rows and a menu's corners all follow it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';

function cssOf(path: string) {
	const source = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
	const { code } = compile(source, { css: 'external', filename: path }).css!;
	return code.replace(/:where\(\.svelte-\w+\)/g, '');
}
const item = cssOf('./ListItem.svelte');
const list = cssOf('./List.svelte');
const popover = cssOf('../actions/Popover.svelte');

describe('List rows', () => {
	for (const [part, css] of [
		['a row', item],
		['a loading row', list],
	]) {
		it(`makes ${part} at an edge taller by the inset it holds`, () => {
			expect(css).toContain('--_row-edge: calc(var(--border-inset, 1px) - 1px)');
			expect(css).toMatch(
				/:is\(:first-child, :last-child\) \{\s*min-height: calc\(var\(--_row\) \+ var\(--_row-edge\)\)/,
			);
			expect(css).toMatch(
				/:only-child \{\s*min-height: calc\(var\(--_row\) \+ 2 \* var\(--_row-edge\)\)/,
			);
		});
	}

	for (const [name, height] of [
		['--list-row', '3rem'],
		['--list-row-dense', '2.5rem'],
		['--list-row-comfortable', '3.5rem'],
	]) {
		it(`takes ${name} everywhere a row's height counts`, () => {
			const value = `var(${name}, ${height})`;
			expect(item).toContain(`--_row: ${value}`);
			expect(list).toContain(`--_row: ${value}`);
			expect(popover).toContain(`--_list-row: ${value}`);
		});
	}
});

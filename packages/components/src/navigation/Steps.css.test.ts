/**
 * The chevron pagers dim when there's nothing more to scroll. Their disabled
 * <button> is Button's markup, so a selector that reaches it from Steps must
 * not be scoped to Steps: scoped, it never matched and a dead pager looked
 * live.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';

const source = readFileSync(
	fileURLToPath(new URL('./Steps.svelte', import.meta.url)),
	'utf8',
);

describe('Steps pager styles', () => {
	it("reaches Button's disabled <button> unscoped", () => {
		const { css } = compile(source, { css: 'external', filename: 'Steps.svelte' });
		expect(css?.code).toMatch(/:has\(button:disabled\)/);
	});
});

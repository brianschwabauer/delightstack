/**
 * The slides size a photo with cqw so a wide one never spills past the slide.
 * Without a container on the slide, cqw measured the window instead, and a
 * carousel narrower than the window (a viewer beside a side panel) cropped a
 * wide photo. The container is inline-size only, so a carousel that takes its
 * height from its photos keeps that height; nothing may use cqh, which would
 * still measure the window.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';

const source = readFileSync(
	fileURLToPath(new URL('./Carousel.svelte', import.meta.url)),
	'utf8',
);
const css = compile(source, {
	css: 'external',
	filename: 'Carousel.svelte',
}).css!.code.replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the `.item` rule itself, before its first nested rule */
const itemRule = () => {
	const start = css.search(/\n\t\.item\.svelte-[a-z0-9]+ \{/);
	expect(start).toBeGreaterThan(-1);
	const body = css.slice(css.indexOf('{', start) + 1);
	return body.slice(0, body.search(/[>&:.][^;{}]*\{/));
};

describe('Carousel slide sizing', () => {
	it('makes each slide the container its cqw units measure', () => {
		expect(css).toMatch(/100cqw/);
		expect(itemRule()).toMatch(/container-type:\s*inline-size/);
	});

	it('uses no cqh, which no container would answer', () => {
		expect(css).not.toMatch(/cqh/);
	});
});

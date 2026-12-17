// @vitest-environment happy-dom

/**
 * `bind:selected` to a `$state` array hands the rows back as deep proxies, so a
 * row's nested object is no longer `===` the raw one in `data`. The old shallow
 * compare then failed to find the row, and its checkbox never showed checked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import TableBoundSelect from './TableBoundSelect.test.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function clickFirstAndRead(props: { data: Record<string, unknown>[]; row_key?: string }) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(TableBoundSelect, { target, props });
	flushSync();
	const boxes = () =>
		Array.from(target.querySelectorAll<HTMLElement>('tbody [role="checkbox"]'));
	boxes()[0].click();
	flushSync();
	return boxes().map((box) => box.getAttribute('aria-checked'));
}

const NESTED = [
	{ id: 1, name: 'a', meta: { tags: ['x'] } },
	{ id: 2, name: 'b', meta: { tags: ['y'] } },
];

describe('Table selection bound to $state', () => {
	it('checks a row with nested data', () => {
		expect(clickFirstAndRead({ data: NESTED })).toEqual(['true', 'false']);
	});

	it('checks a row with nested data by row_key', () => {
		expect(clickFirstAndRead({ data: NESTED, row_key: 'id' })).toEqual(['true', 'false']);
	});
});

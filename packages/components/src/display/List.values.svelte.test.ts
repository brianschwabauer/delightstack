// @vitest-environment happy-dom

/** Rows with a `value` stay selected when the list is sorted or filtered. */
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './ListValuesHarness.test.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	document.body.innerHTML = '';
});

const checked = () =>
	Array.from(
		document.querySelectorAll<HTMLInputElement>('label > input:checked'),
		(input) => input.closest('li')?.textContent?.trim().split(/\s+/)[0],
	);

it('selects by value and reports the values', () => {
	const onchange = vi.fn();
	const props = $state({ rows: ['ada', 'grace', 'linus'], value: ['grace'], onchange });
	component = mount(Harness, { target: document.body, props });
	flushSync();
	expect(checked()).toEqual(['grace']);

	props.rows = ['linus', 'grace', 'ada'];
	flushSync();
	expect(checked()).toEqual(['grace']);

	document.querySelectorAll<HTMLInputElement>('label > input')[0].click();
	flushSync();
	expect(onchange).toHaveBeenCalledWith({ value: ['grace', 'linus'] });
	expect(checked()).toEqual(['linus', 'grace']);
});

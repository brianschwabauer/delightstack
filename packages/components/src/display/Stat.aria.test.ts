// @vitest-environment happy-dom

/** A screen reader hears the change with the digits the card shows. */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Stat from './Stat.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function spoken(change: number) {
	if (component) unmount(component);
	document.body.innerHTML = '';
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Stat, { target, props: { label: 'Revenue', value: '$10k', change } });
	flushSync();
	return target.querySelector('.visually-hidden')?.textContent;
}

describe('Stat change', () => {
	it('reads the digits the card shows', () => {
		expect(spoken(-15)).toBe('decreased by 15 percent');
		expect(spoken(12.5)).toBe('increased by 12.5 percent');
	});
});

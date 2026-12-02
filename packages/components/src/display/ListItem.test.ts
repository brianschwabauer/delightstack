// @vitest-environment happy-dom

/**
 * `onchange` used to pass the row's state from before the click, so callers
 * received the opposite of what the user had just chosen.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ListItem from './ListItem.svelte';
import type { ListContext } from './List.svelte';

let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted) unmount(component);
	mounted = [];
	document.body.innerHTML = '';
});

function mountItem(type: ListContext['type'], props: Record<string, unknown>) {
	const context: ListContext = {
		type,
		value: [],
		dense: false,
		comfortable: false,
		disabled: false,
		level: 1,
		id: 'list',
	};
	const target = document.createElement('ul');
	document.body.append(target);
	mounted.push(mount(ListItem, { target, props, context: new Map([['list', context]]) }));
	flushSync();
	return target;
}

describe('ListItem onchange', () => {
	for (const type of ['checkbox', 'toggle'] as const) {
		it(`reports the new state of a ${type} row`, () => {
			const calls: boolean[] = [];
			const target = mountItem(type, { onchange: (value: boolean) => calls.push(value) });
			const input = target.querySelector('input')!;
			input.click();
			flushSync();
			input.click();
			flushSync();
			expect(calls).toEqual([true, false]);
		});
	}

	it('reports true when a radio row is chosen', () => {
		const calls: boolean[] = [];
		const target = mountItem('radio', {
			onchange: (value: boolean) => calls.push(value),
		});
		target.querySelector('input')!.click();
		flushSync();
		expect(calls).toEqual([true]);
	});
});

describe('ListItem option semantics', () => {
	it('puts role, id and aria-selected on the row control and takes the li out', () => {
		const target = mountItem('button', {
			item_role: 'option',
			item_id: 'opt-1',
			item_selected: true,
		});
		const li = target.querySelector('li')!;
		const button = target.querySelector('button')!;
		expect(li.getAttribute('role')).toBe('none');
		expect(button.getAttribute('role')).toBe('option');
		expect(button.id).toBe('opt-1');
		expect(button.getAttribute('aria-selected')).toBe('true');
	});

	it('adds nothing when the props are not set', () => {
		const target = mountItem('button', {});
		expect(target.querySelector('li')!.hasAttribute('role')).toBe(false);
		const button = target.querySelector('button')!;
		expect(button.hasAttribute('role')).toBe(false);
		expect(button.hasAttribute('aria-selected')).toBe(false);
	});
});

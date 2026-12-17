// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Table from './Table.svelte';

type Person = { name: string };

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const PEOPLE: Person[] = [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Carol' }];

function mountTable(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Table, {
		target,
		props: {
			data: PEOPLE,
			columns: [{ key: 'name', label: 'Name', sortable: true }],
			...props,
		},
	});
	flushSync();
	return target;
}

describe('Table selection', () => {
	// The shift-click anchor was kept as a screen position, so after a sort it
	// pointed at whichever row had moved into that place.
	it('ranges a shift-click from the row clicked before a sort, wherever it moved', () => {
		let selected: Person[] = [];
		const target = mountTable({
			selectable: true,
			onselect: (d: { selected: Person[] }) => (selected = d.selected),
		});
		const box = (row: number) =>
			target.querySelectorAll<HTMLElement>('tbody [role="checkbox"]')[row];
		box(0).click(); // Alice
		flushSync();
		const sort = target.querySelector<HTMLButtonElement>('th button')!;
		sort.click();
		flushSync();
		sort.click(); // name descending: Carol, Bob, Alice
		flushSync();
		const names = Array.from(target.querySelectorAll('tbody tr.row')).map((tr) =>
			tr.textContent?.trim(),
		);
		expect(names).toEqual(['Carol', 'Bob', 'Alice']);
		// Shift-click Bob: the range runs from Alice (now last) up to Bob
		box(1).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
		flushSync();
		expect(selected.map((p) => p.name)).toEqual(['Alice', 'Bob']);
	});
});

describe('Table export menu', () => {
	const open = (target: HTMLElement) => {
		const trigger = target.querySelector<HTMLButtonElement>('.export > button')!;
		trigger.focus();
		trigger.click();
		flushSync();
		expect(target.querySelector('[role="menu"]')).not.toBeNull();
		return trigger;
	};

	it('closes on Escape and returns focus to its button', () => {
		const target = mountTable({ exportable: true });
		const trigger = open(target);
		target
			.querySelector<HTMLButtonElement>('[role="menuitem"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		flushSync();
		expect(target.querySelector('[role="menu"]')).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	// A press that moves no focus (the page background, or a button in Safari)
	// left the menu open: it closed on focus-out only.
	it('closes on a press outside it', () => {
		const target = mountTable({ exportable: true });
		open(target);
		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		flushSync();
		expect(target.querySelector('[role="menu"]')).toBeNull();
	});

	it('stays open on a press inside it', () => {
		const target = mountTable({ exportable: true });
		open(target);
		target
			.querySelector('[role="menu"]')!
			.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		flushSync();
		expect(target.querySelector('[role="menu"]')).not.toBeNull();
	});
});

// @vitest-environment happy-dom

/**
 * A table with only `onrowclick` (no checkbox, no expander) could not open a
 * row from the keyboard: the rows took no focus and no keys. And it always
 * said `role="grid"`, which promises cell navigation only editable tables have.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Table from './Table.svelte';

// happy-dom has no Web Animations API; the row ripple's key press uses it.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve() });
	}
});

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
		props: { data: PEOPLE, columns: [{ key: 'name', label: 'Name' }], ...props },
	});
	flushSync();
	return target;
}

const bodyRows = (target: HTMLElement) =>
	Array.from(target.querySelectorAll<HTMLElement>('tbody tr.row'));

const press = (el: HTMLElement, key: string) => {
	el.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
	);
	flushSync();
};

describe('Table rows with onrowclick', () => {
	it('makes the first row the one Tab stop', () => {
		const target = mountTable({ onrowclick: () => {} });
		expect(bodyRows(target).map((r) => r.getAttribute('tabindex'))).toEqual([
			'0',
			'-1',
			'-1',
		]);
	});

	it('opens the focused row with Enter or Space', () => {
		const clicked: { row: Person; index: number }[] = [];
		const target = mountTable({
			onrowclick: (d: { row: Person; index: number }) => clicked.push(d),
		});
		const [, bob] = bodyRows(target);
		bob.focus();
		press(bob, 'Enter');
		press(bob, ' ');
		expect(clicked).toEqual([
			{ row: PEOPLE[1], index: 1 },
			{ row: PEOPLE[1], index: 1 },
		]);
	});

	it('moves the roving tabindex with the arrows, Home and End', async () => {
		const target = mountTable({ onrowclick: () => {} });
		const tabbable = () => bodyRows(target).findIndex((r) => r.tabIndex === 0);
		const rows = bodyRows(target);
		const focusedOn = (i: number) =>
			vi.waitFor(() => {
				expect(document.activeElement).toBe(rows[i]);
				expect(tabbable()).toBe(i);
			});
		rows[0].focus();
		press(rows[0], 'ArrowDown');
		await focusedOn(1);
		press(rows[1], 'End');
		await focusedOn(2);
		press(rows[2], 'ArrowDown');
		await focusedOn(2);
		press(rows[2], 'Home');
		await focusedOn(0);
		press(rows[0], 'ArrowUp');
		await focusedOn(0);
	});

	it('leaves keys pressed in a control inside a cell alone', () => {
		const clicked: unknown[] = [];
		const target = mountTable({
			selectable: true,
			onrowclick: (d: unknown) => clicked.push(d),
		});
		const check = bodyRows(target)[0].querySelector<HTMLElement>('.check-wrap')!;
		check.focus();
		press(check, 'Enter');
		press(check, 'ArrowDown');
		expect(clicked).toEqual([]);
		expect(document.activeElement).toBe(check);
	});

	it('gives rows no tabindex without onrowclick, or in an editable table', () => {
		const plain = mountTable({});
		expect(bodyRows(plain).some((r) => r.hasAttribute('tabindex'))).toBe(false);
		unmount(component!);
		component = undefined;
		const editable = mountTable({ editable: true, onrowclick: () => {} });
		expect(bodyRows(editable).some((r) => r.hasAttribute('tabindex'))).toBe(false);
	});
});

describe('Table roles', () => {
	it('is a table with cells by default and a grid with gridcells when editable', () => {
		const plain = mountTable({});
		expect(plain.querySelector('table')!.getAttribute('role')).toBe('table');
		expect(plain.querySelector('tbody td')!.getAttribute('role')).toBe('cell');
		unmount(component!);
		component = undefined;
		const editable = mountTable({ editable: true });
		expect(editable.querySelector('table')!.getAttribute('role')).toBe('grid');
		expect(editable.querySelector('tbody td')!.getAttribute('role')).toBe('gridcell');
	});

	it('counts every row, the header included, when it scrolls virtually', () => {
		const data = Array.from({ length: 500 }, (_, i) => ({ name: `User ${i + 1}` }));
		const target = mountTable({ data, virtual_scroll: { max_height: 360 } });
		expect(target.querySelector('table')!.getAttribute('aria-rowcount')).toBe('501');
		expect(target.querySelector('thead tr')!.getAttribute('aria-rowindex')).toBe('1');
		const rows = bodyRows(target);
		expect(rows.length).toBeLessThan(500);
		expect(rows[0].getAttribute('aria-rowindex')).toBe('2');
		expect(rows[1].getAttribute('aria-rowindex')).toBe('3');
	});

	it('sets no row count without virtual scrolling', () => {
		const target = mountTable({});
		expect(target.querySelector('table')!.hasAttribute('aria-rowcount')).toBe(false);
	});
});

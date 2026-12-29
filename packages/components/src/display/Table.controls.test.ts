// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Table from './Table.svelte';

type Person = { name: string; age: number };

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

const PEOPLE: Person[] = [
	{ name: 'Alice', age: 30 },
	{ name: 'Bob', age: 25 },
];

function mountTable(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Table, {
		target,
		props: {
			data: PEOPLE,
			columns: [
				{ key: 'name', label: 'Name', min_width: '80px' },
				{ key: 'age', label: 'Age' },
			],
			...props,
		},
	});
	flushSync();
	return target;
}

const press = (el: HTMLElement, key: string) => {
	el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
	flushSync();
};

describe('Table resize handles', () => {
	const handleFor = (target: HTMLElement, key: string) =>
		target.querySelector<HTMLElement>(`th[data-col-key="${key}"] [role="separator"]`)!;

	// An auto-fit dropped the width without reporting it.
	it('reports an auto-fit through oncolumnresize, with the width it lands on', () => {
		const resized: { column: string; width: number }[] = [];
		const target = mountTable({
			resizable: true,
			oncolumnresize: (r: { column: string; width: number }) => resized.push(r),
		});
		const handle = handleFor(target, 'age');
		handle.focus();
		press(handle, 'ArrowRight');
		press(handle, 'Home');
		expect(resized.map((r) => r.column)).toEqual(['age', 'age']);
		const th = target.querySelector<HTMLElement>('th[data-col-key="age"]')!;
		expect(resized[1].width).toBe(Math.round(th.getBoundingClientRect().width));
		handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		flushSync();
		// Nothing left to auto-fit: no second report.
		expect(resized).toHaveLength(2);
	});

	it("gives each handle the column's width and minimum as its value", () => {
		const target = mountTable({ resizable: true });
		const name = handleFor(target, 'name');
		expect(name.getAttribute('aria-valuemin')).toBe('80');
		expect(handleFor(target, 'age').getAttribute('aria-valuemin')).toBe('60');
		name.focus();
		press(name, 'ArrowRight');
		press(name, 'ArrowRight');
		expect(Number(name.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(80);
		const before = Number(name.getAttribute('aria-valuenow'));
		press(name, 'ArrowRight');
		expect(name.getAttribute('aria-valuenow')).toBe(String(before + 12));
	});
});

describe('Table export menu', () => {
	// The menu had role="menu" and no arrow keys.
	it('moves through the menu with the arrows, Home and End, wrapping', () => {
		const target = mountTable({ exportable: true });
		const trigger = target.querySelector<HTMLButtonElement>('.export > button')!;
		trigger.click();
		flushSync();
		const [csv, json] = Array.from(
			target.querySelectorAll<HTMLElement>('[role="menuitem"]'),
		);
		trigger.focus();
		press(trigger, 'ArrowDown');
		expect(document.activeElement).toBe(csv);
		press(csv, 'ArrowDown');
		expect(document.activeElement).toBe(json);
		press(json, 'ArrowDown');
		expect(document.activeElement).toBe(csv);
		press(csv, 'ArrowUp');
		expect(document.activeElement).toBe(json);
		press(json, 'Home');
		expect(document.activeElement).toBe(csv);
		press(csv, 'End');
		expect(document.activeElement).toBe(json);
		trigger.focus();
		press(trigger, 'ArrowUp');
		expect(document.activeElement).toBe(json);
	});
});

describe('Table CSV export', () => {
	// Cell text went into the file as is, so `=HYPERLINK(...)` typed into a name
	// field ran as a formula in Excel or Sheets; a value with `\r` went unquoted.
	it('keeps formula-like text as text and quotes a carriage return', async () => {
		let blob: Blob | undefined;
		vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
			blob = b as Blob;
			return 'blob:csv';
		});
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		const target = mountTable({
			exportable: true,
			data: [
				{ name: '=HYPERLINK("http://x","y")', age: -5 },
				{ name: '+1', age: 1 },
				{ name: '-2', age: 2 },
				{ name: '@SUM(A1)', age: 3 },
				{ name: '\tTab', age: 4 },
				{ name: '\rReturn', age: 5 },
				{ name: 'line\rbreak', age: 6 },
				{ name: 'Alice', age: 30 },
			],
		});
		target.querySelector<HTMLButtonElement>('.export > button')!.click();
		flushSync();
		target.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
		const lines = (await blob!.text()).split('\n');
		expect(lines).toEqual([
			'Name,Age',
			`"'=HYPERLINK(""http://x"",""y"")",-5`,
			"'+1,1",
			"'-2,2",
			"'@SUM(A1),3",
			"'\tTab,4",
			`"'\rReturn",5`,
			'"line\rbreak",6',
			'Alice,30',
		]);
	});

	// Header labels went in raw, so a comma split one header into two columns and
	// a label starting with `=` ran as a formula.
	it('quotes and neutralizes header labels like cells', async () => {
		let blob: Blob | undefined;
		vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
			blob = b as Blob;
			return 'blob:csv';
		});
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		const target = mountTable({
			exportable: true,
			columns: [
				{ key: 'name', label: 'Name, first' },
				{ key: 'age', label: '=Total' },
				{ key: 'note', label: 'Say "hi"' },
			],
			data: [{ name: 'Alice', age: 30, note: 'ok' }],
		});
		target.querySelector<HTMLButtonElement>('.export > button')!.click();
		flushSync();
		target.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
		const lines = (await blob!.text()).split('\n');
		expect(lines).toEqual([`"Name, first",'=Total,"Say ""hi"""`, 'Alice,30,ok']);
	});
});

describe('Table skeleton', () => {
	it('marks the grid busy while it shows its skeleton', () => {
		const target = mountTable({ skeleton: true });
		expect(target.querySelector('table')!.getAttribute('aria-busy')).toBe('true');
		unmount(component!);
		component = undefined;
		const loaded = mountTable({});
		expect(loaded.querySelector('table')!.hasAttribute('aria-busy')).toBe(false);
	});
});

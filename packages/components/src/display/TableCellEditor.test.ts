// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import TableCellEditor from './TableCellEditor.svelte';
import type { CellEditorContext, CellOption, Column } from './Table.svelte';

type Row = Record<string, unknown>;

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const settle = async () => {
	flushSync();
	for (let i = 0; i < 5; i++) await tick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
};

function mountEditor(
	column: Column<Row>,
	value: unknown,
	oncommit?: (d: { value: unknown }) => void,
	extra: { autoOpenMenu?: boolean; onexit?: () => void } = {},
) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(TableCellEditor<Row>, {
		target,
		props: { column, row: { n: value }, index: 0, value, oncommit, ...extra },
	});
	flushSync();
	return target;
}

describe('TableCellEditor custom editors', () => {
	it('commits the draft with its own type and exposes it as ctx.value', async () => {
		const seen: unknown[] = [];
		const commits: unknown[] = [];
		const editor = createRawSnippet((ctx: () => CellEditorContext<Row>) => ({
			render: () => '<div class="custom"></div>',
			setup: () => {
				ctx().setValue(42);
				seen.push(ctx().value);
				ctx().commit();
			},
		}));
		mountEditor({ key: 'n', label: 'N', editor }, 1, ({ value }) => commits.push(value));
		await settle();
		expect(seen).toEqual([42]);
		expect(commits).toEqual([42]);
	});

	it('does not commit when the draft equals the original value', async () => {
		const commits: unknown[] = [];
		const editor = createRawSnippet((ctx: () => CellEditorContext<Row>) => ({
			render: () => '<div class="custom"></div>',
			setup: () => {
				ctx().setValue(7);
				ctx().commit();
			},
		}));
		mountEditor({ key: 'n', label: 'N', editor }, 7, ({ value }) => commits.push(value));
		await settle();
		expect(commits).toEqual([]);
	});

	// Nothing focused a custom editor, so the keys stayed on the table and a
	// commit that moved down left focus on the page.
	it('focuses its control when it opens', async () => {
		const editor = createRawSnippet(() => ({
			render: () => '<div class="custom"><input class="own" /></div>',
		}));
		const target = mountEditor({ key: 'n', label: 'N', editor }, 1);
		await settle();
		expect(document.activeElement).toBe(target.querySelector('input.own'));
	});
});

describe('TableCellEditor input', () => {
	// Android showed "Next" on the keyboard, which moves focus without a keydown,
	// so Enter never committed and moved down.
	it('asks the phone keyboard for a done key', async () => {
		const target = mountEditor({ key: 'n', label: 'N' }, 'a');
		await settle();
		expect(target.querySelector('input')!.getAttribute('enterkeyhint')).toBe('done');
	});

	// iOS's decimal pad (inputmode="decimal") has no minus key.
	it('gives a number editor a keyboard that can type a minus', async () => {
		const target = mountEditor({ key: 'n', label: 'N', editor: 'number' }, 3);
		await settle();
		expect(target.querySelector('input')!.getAttribute('inputmode')).toBe('text');
	});

	it('turns off browser autofill when the cell has its own suggestions', async () => {
		const plain = mountEditor({ key: 'n', label: 'N' }, 'a');
		await settle();
		expect(plain.querySelector('input')!.hasAttribute('autocomplete')).toBe(false);
		unmount(component!);
		component = undefined;
		const suggested = mountEditor({ key: 'n', label: 'N', options: ['x'] }, 'a');
		await settle();
		expect(suggested.querySelector('input')!.getAttribute('autocomplete')).toBe('off');
	});
});

describe('TableCellEditor commits', () => {
	it('commits a second edit when it stays mounted after the first', async () => {
		// Enter on the last row "moves" to the same cell, so the editor stays mounted.
		const commits: unknown[] = [];
		const target = mountEditor({ key: 'n', label: 'N' }, 'a', ({ value }) =>
			commits.push(value),
		);
		await settle();
		const input = target.querySelector('input')!;
		const typeAndEnter = async (text: string) => {
			input.value = text;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			flushSync();
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			await settle();
		};
		await typeAndEnter('b');
		await typeAndEnter('c');
		// Retyping the committed value commits nothing.
		await typeAndEnter('c');
		expect(commits).toEqual(['b', 'c']);
	});
});

describe('TableCellEditor autocomplete', () => {
	it('shows an error row when the suggestions request fails', async () => {
		const target = mountEditor(
			{
				key: 'n',
				label: 'N',
				onautocomplete: () => Promise.reject(new Error('offline')),
			},
			'a',
		);
		await settle();
		const listbox = document.querySelector('[role="listbox"]') ?? target;
		expect(listbox.textContent).toContain("Couldn't load suggestions");
	});

	it('marks options and points the input at the highlighted one', async () => {
		const options: CellOption[] = [{ value: 'alpha' }, { value: 'beta' }];
		const target = mountEditor({ key: 'n', label: 'N', options }, '');
		await settle();
		const option_buttons = Array.from(document.querySelectorAll('[role="option"]'));
		expect(option_buttons).toHaveLength(2);
		const input = target.querySelector('input')!;
		const active = input.getAttribute('aria-activedescendant');
		expect(active).toBe(option_buttons[0].id);
		expect(option_buttons[0].getAttribute('aria-selected')).toBe('true');
	});

	// A click on an option closed the edit, which unmounted the focused input and
	// dropped focus on the page.
	it('keeps focus in its input after an option is picked with the pointer', async () => {
		const commits: unknown[] = [];
		let exits = 0;
		const target = mountEditor(
			{ key: 'n', label: 'N', editor: 'select', options: ['Admin', 'Editor', 'Viewer'] },
			'Editor',
			({ value }) => commits.push(value),
			{ onexit: () => exits++ },
		);
		await settle();
		const input = target.querySelector('input')!;
		expect(document.activeElement).toBe(input);
		const viewer = Array.from(
			document.querySelectorAll<HTMLElement>('[role="option"]'),
		).find((el) => el.textContent?.trim() === 'Viewer')!;
		viewer.click();
		await settle();
		expect(commits).toEqual(['Viewer']);
		expect(exits).toBe(0);
		expect(document.activeElement).toBe(input);
		expect(input.getAttribute('aria-expanded')).toBe('false');
	});

	// Opening the menu parks the highlight on the current value, which ran after
	// the type-ahead and replaced it.
	it('highlights the typed option in a select whose menu opened by typing', async () => {
		const commits: unknown[] = [];
		const target = mountEditor(
			{ key: 'n', label: 'N', editor: 'select', options: ['Admin', 'Editor', 'Viewer'] },
			'Editor',
			({ value }) => commits.push(value),
			{ autoOpenMenu: false },
		);
		await settle();
		const input = target.querySelector('input')!;
		expect(input.getAttribute('aria-expanded')).toBe('false');
		input.value = 'v';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await settle();
		const active = input.getAttribute('aria-activedescendant');
		expect(document.getElementById(active!)?.textContent?.trim()).toBe('Viewer');
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await settle();
		expect(commits).toEqual(['Viewer']);
	});
});

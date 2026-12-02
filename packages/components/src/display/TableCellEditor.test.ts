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
) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(TableCellEditor<Row>, {
		target,
		props: { column, row: { n: value }, index: 0, value, oncommit },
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
});

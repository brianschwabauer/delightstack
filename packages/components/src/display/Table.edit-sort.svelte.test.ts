// @vitest-environment happy-dom

/**
 * Sorting a paged table starts it again from page 1, and an edit of a row the
 * app removed while it was being edited is dropped, not sent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Table from './Table.svelte';

type Person = { id: number; name: string };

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

const bodyText = (target: HTMLElement) =>
	Array.from(target.querySelectorAll('tbody tr')).map((tr) =>
		tr.querySelector('td')!.textContent!.trim(),
	);

describe('Table sorting', () => {
	it('goes back to the first page', () => {
		const many = Array.from({ length: 30 }, (_, i) => ({
			id: i + 1,
			name: `User ${i + 1}`,
		}));
		const pages: number[] = [];
		const props = $state({
			data: many,
			columns: [{ key: 'name', label: 'Name', sortable: true }],
			pagination: true,
			page: 3,
			page_size: 5,
			onpagechange: (p: { page: number }) => pages.push(p.page),
		});
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Table, { target, props });
		flushSync();
		expect(bodyText(target)[0]).toBe('User 11');
		target.querySelector<HTMLButtonElement>('th .th-button')!.click();
		flushSync();
		expect(props.page).toBe(1);
		expect(pages).toEqual([1]);
		expect(bodyText(target)[0]).toBe('User 1');
	});
});

describe('Table editing a removed row', () => {
	for (const row_key of [undefined, 'id'] as const) {
		it(`drops the draft (${row_key ? 'keyed rows' : 'rows by index'})`, async () => {
			const onedit = vi.fn();
			const props = $state({
				data: [
					{ id: 1, name: 'Alice' },
					{ id: 2, name: 'Bob' },
				] as Person[],
				columns: [{ key: 'name', label: 'Name', onedit }],
				editable: true,
				row_key,
			});
			const target = document.createElement('div');
			document.body.append(target);
			component = mount(Table, { target, props });
			flushSync();
			target.querySelector<HTMLElement>('tbody td')!.focus();
			const input = await vi.waitFor(
				() => {
					flushSync();
					const el = target.querySelector<HTMLInputElement>('tbody td input');
					expect(el).not.toBeNull();
					return el!;
				},
				{ timeout: 5000 },
			);
			input.value = 'Zed';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			props.data = props.data.slice(1);
			await settle();
			target.querySelector<HTMLInputElement>('tbody td input')?.blur();
			input.blur();
			await settle();
			expect(onedit).not.toHaveBeenCalled();
			expect(bodyText(target)[0]).toBe('Bob');
		});
	}
	it('still commits when the app replaces a keyed row with a copy', async () => {
		const onedit = vi.fn();
		const props = $state({
			data: [
				{ id: 1, name: 'Alice' },
				{ id: 2, name: 'Bob' },
			] as Person[],
			columns: [{ key: 'name', label: 'Name', onedit }],
			editable: true,
			row_key: 'id',
		});
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Table, { target, props });
		flushSync();
		target.querySelector<HTMLElement>('tbody td')!.focus();
		const input = await vi.waitFor(
			() => {
				flushSync();
				const el = target.querySelector<HTMLInputElement>('tbody td input');
				expect(el).not.toBeNull();
				return el!;
			},
			{ timeout: 5000 },
		);
		input.value = 'Zed';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		props.data = props.data.map((row) => ({ ...row }));
		await settle();
		input.blur();
		await settle();
		expect(onedit).toHaveBeenCalledTimes(1);
		expect(onedit.mock.calls[0][0].value).toBe('Zed');
	});
});

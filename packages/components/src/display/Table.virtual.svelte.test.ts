// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Table from './Table.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

const rows = (count: number) =>
	Array.from({ length: count }, (_, i) => ({ id: i + 1, name: `User ${i + 1}` }));

describe('Table virtual scroll', () => {
	// Deep in a long list, the data shrank to a few rows: the window still started at
	// the old scroll offset, past the last row, so the table rendered nothing.
	it('shows the rows that are left when the data shrinks under a deep scroll', async () => {
		// The row list sits 100,000px above the scroller's top: scrolled deep
		const rect = Element.prototype.getBoundingClientRect;
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
			function (this: Element) {
				const real = rect.call(this);
				return this.matches('table') ? { ...real.toJSON(), top: -100_000 } : real;
			},
		);
		const props = $state({
			data: rows(5000),
			columns: [
				{ key: 'id', label: '#' },
				{ key: 'name', label: 'Name' },
			],
			virtual_scroll: { max_height: 360 },
		});
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Table, { target, props });
		flushSync();
		const scroller = target.querySelector<HTMLElement>('table')!.parentElement!;
		scroller.dispatchEvent(new Event('scroll'));
		await new Promise((resolve) => setTimeout(resolve, 50));
		flushSync();
		const names = () =>
			Array.from(target.querySelectorAll('tbody tr.row'), (row) =>
				row.textContent?.trim().replace(/\s+/g, ' '),
			);
		expect(names().length).toBeGreaterThan(0);
		expect(names()[0]).not.toContain('User 1 ');

		props.data = rows(3);
		flushSync();
		expect(names()).toEqual(['1 User 1', '2 User 2', '3 User 3']);
	});
});

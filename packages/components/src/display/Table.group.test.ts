// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Table from './Table.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

describe('Table grouping', () => {
	it('puts rows with a blank group value under "Other", not an empty label', () => {
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Table, {
			target,
			props: {
				data: [
					{ name: 'Alice', team: 'Design' },
					{ name: 'Bob', team: '' },
					{ name: 'Carol', team: '  ' },
					{ name: 'Dave' },
				],
				columns: [
					{ key: 'name', label: 'Name' },
					{ key: 'team', label: 'Team' },
				],
				group_by: 'team',
			},
		});
		flushSync();
		const labels = Array.from(target.querySelectorAll('.group-label')).map(
			(el) => el.textContent,
		);
		expect(labels).toEqual(['Design', 'Other']);
	});
});

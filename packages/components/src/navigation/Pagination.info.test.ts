// @vitest-environment happy-dom

/**
 * The item range never runs past the last item: with no items it reads
 * "Showing 0–0 of 0", not "Showing 1–0 of 0".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Pagination from './Pagination.svelte';

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

function info(props: {
	total_pages: number;
	total_items: number;
	page?: number;
	page_size?: number;
}) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Pagination, { target, props: { show_info: true, ...props } }));
	flushSync();
	return target.querySelector('.info')?.textContent?.trim();
}

describe('Pagination info', () => {
	it('reads 0–0 of 0 with no items', () => {
		expect(info({ total_pages: 1, total_items: 0 })).toBe('Showing 0–0 of 0');
	});

	it('reads the range of the current page', () => {
		expect(info({ page: 2, total_pages: 3, total_items: 25, page_size: 10 })).toBe(
			'Showing 11–20 of 25',
		);
		expect(info({ page: 3, total_pages: 3, total_items: 25, page_size: 10 })).toBe(
			'Showing 21–25 of 25',
		);
	});
});

// @vitest-environment happy-dom

/**
 * A clicked page button stays that page's button: the run of pages is keyed,
 * so when it shifts, focus stays on the page the user chose instead of the
 * button that now holds a different number.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Pagination from './Pagination.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: { page: number; total_pages: number }) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(Pagination, { target, props });
	teardown = () => unmount(instance);
	flushSync();
	return target;
}

describe('Pagination page buttons', () => {
	it('keeps focus on the page that was clicked', () => {
		const target = render({ page: 1, total_pages: 20 });
		for (const n of [2, 3, 4, 5]) {
			const button = target.querySelector<HTMLButtonElement>(
				`[aria-label="Go to page ${n}"]`,
			)!;
			button.focus();
			button.click();
			flushSync();
			expect(document.activeElement).toBe(button);
			expect(button.getAttribute('aria-label')).toBe(`Go to page ${n}`);
			expect(button.getAttribute('aria-current')).toBe('page');
		}
	});
});

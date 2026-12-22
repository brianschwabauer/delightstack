// @vitest-environment happy-dom

/**
 * A breadcrumb trail is announced as a list with one entry per crumb: the separators
 * between crumbs are hidden decoration inside the crumbs, not list items of their own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Breadcrumbs from './Breadcrumbs.svelte';

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Breadcrumbs, { target, props }));
	flushSync();
	return target;
}

const items = [
	{ label: 'Projects', href: '/projects' },
	{ label: 'Delight', href: '/projects/delight' },
	{ label: 'Settings' },
];

describe('Breadcrumbs list', () => {
	it('has one list item per crumb, separators hidden inside them', () => {
		const nav = render({ items });
		// The collapsed-crumbs menu cell is there too, zero-width and inert until needed
		const entries = Array.from(nav.querySelectorAll('ol > li:not(.collapse-inv)'));
		expect(entries).toHaveLength(4);
		for (const entry of entries) expect(entry.classList.contains('sep')).toBe(false);
		const separators = Array.from(
			nav.querySelectorAll('ol > li:not(.collapse-inv) .sep'),
		);
		expect(separators).toHaveLength(3);
		for (const separator of separators) {
			expect(separator.tagName).toBe('SPAN');
			expect(separator.getAttribute('aria-hidden')).toBe('true');
		}
		// Each separator leads the crumb that follows it
		expect(entries[0].querySelector('.sep')).toBeNull();
		expect(entries[3].getAttribute('aria-current')).toBe('page');
		expect(entries[3].querySelector('.sep')).not.toBeNull();
	});

	it('takes two crumbs with the same address', () => {
		const nav = render({
			items: [
				{ label: 'Files', href: '/files' },
				{ label: 'Shared', href: '/files' },
				{ label: 'Plan' },
			],
		});
		expect(nav.textContent).toContain('Files');
		expect(nav.textContent).toContain('Shared');
	});

	it('keeps the separators out of the list when the middle collapses', () => {
		const nav = render({ items: [...items, { label: 'Billing' }], max_items: 3 });
		for (const entry of Array.from(nav.querySelectorAll('ol > li'))) {
			expect(entry.classList.contains('sep')).toBe(false);
		}
		expect(nav.querySelectorAll('ol > .sep, ol > li.sep')).toHaveLength(0);
	});
});

// @vitest-environment happy-dom

/**
 * In a narrow container the trail gives way from the crumb before the current
 * page: it truncates first (`.previous`) and folds into the "…" menu last, and
 * the current page is the only crumb pinned. Pinned too, that crumb pushed the
 * current page out of a narrow trail. The widths themselves are layout, checked
 * in a browser; this pins down the structure the CSS works on.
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

const reveal = (li: Element) =>
	parseFloat((li as HTMLElement).style.getPropertyValue('--bc-reveal'));

describe('Breadcrumbs in a narrow container', () => {
	it('fold the crumb before the current page last, never the current page', () => {
		const nav = render({
			items: [
				{ label: 'Shop', href: '#shop' },
				{ label: 'Audio', href: '#audio' },
				{ label: 'Headsets', href: '#headsets' },
				{ label: 'Wireless', href: '#wireless' },
				{ label: 'Pro X2' },
			],
		});
		const previous = nav.querySelector('li.previous')!;
		expect(previous.textContent?.trim()).toBe('Wireless');
		// It folds into the menu like the other middle crumbs…
		expect(previous.classList.contains('collapse')).toBe(true);
		// …but last: it needs the least room of them to show
		const middle = Array.from(nav.querySelectorAll('li[data-bc-mid]'));
		expect(middle.at(-1)).toBe(previous);
		for (const li of middle.slice(0, -1))
			expect(reveal(li)).toBeGreaterThan(reveal(previous));
		// The current page is always in the trail
		const current = nav.querySelector('li[aria-current="page"]')!;
		expect(current.classList.contains('collapse')).toBe(false);
		expect(current.textContent?.trim()).toBe('Pro X2');
	});

	it('truncate the crumb before the current page in a trail too short to fold', () => {
		const nav = render({
			items: [{ label: 'Electronics', href: '#e' }, { label: 'Headphones' }],
		});
		expect(nav.querySelector('li.previous')?.textContent?.trim()).toBe('Electronics');
		expect(nav.querySelector('li.collapse')).toBeNull();
	});
});

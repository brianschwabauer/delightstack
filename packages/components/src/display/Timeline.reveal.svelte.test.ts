// @vitest-environment happy-dom

/**
 * Items that are on screen when the timeline first renders (server HTML being hydrated)
 * stay on screen: none of them is ever switched to the hidden, waiting-to-reveal state.
 * Only items mounted on the client, such as a batch from `onloadmore`, scroll-reveal.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './TimelineHarness.test.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

describe('Timeline scroll reveal', () => {
	it('never hides an item that was rendered with the timeline', async () => {
		const props = $state({ titles: ['One', 'Two', 'Three'] });
		const target = document.createElement('div');
		document.body.append(target);

		// Records every item that is ever given the hidden reveal state
		const hidden: string[] = [];
		const observer = new MutationObserver((records) => {
			for (const record of records) {
				const el = record.target as HTMLElement;
				if (el.classList?.contains('item') && el.classList.contains('reveal')) {
					hidden.push(el.querySelector('.title')?.textContent?.trim() ?? '');
				}
			}
		});
		observer.observe(target, {
			attributes: true,
			attributeFilter: ['class'],
			subtree: true,
		});

		// Hydration: every item created now finds its own server-rendered element
		// already on the page
		const querySelector = document.querySelector.bind(document);
		const spy = vi
			.spyOn(document, 'querySelector')
			.mockImplementation((selector: string) =>
				selector.startsWith('[data-ssr-id=') ? document.body : querySelector(selector),
			);
		component = mount(Harness, { target, props });
		spy.mockRestore();
		flushSync();
		await Promise.resolve();
		flushSync();

		const items = () => Array.from(target.querySelectorAll<HTMLElement>('li.item'));
		expect(items()).toHaveLength(3);
		expect(items().filter((item) => item.classList.contains('reveal'))).toHaveLength(0);

		// A later batch arrives: only the new item waits to be revealed
		props.titles = [...props.titles, 'Four'];
		flushSync();
		await Promise.resolve();
		flushSync();
		observer.disconnect();

		const revealing = items()
			.filter((item) => item.classList.contains('reveal'))
			.map((item) => item.querySelector('.title')?.textContent?.trim());
		expect(revealing).toEqual(['Four']);
		expect(hidden.filter((title) => title !== 'Four')).toEqual([]);
	});

	it('reveals the items of a timeline mounted on the client', () => {
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(Harness, { target, props: { titles: ['One', 'Two'] } });
		flushSync();
		const revealing = target.querySelectorAll('li.item.reveal');
		expect(revealing).toHaveLength(2);
	});
});

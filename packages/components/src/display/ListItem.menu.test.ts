// @vitest-environment happy-dom

/** A row's `menu` closes once a button in it is picked. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import ListItem from './ListItem.svelte';
import type { ListContext } from './List.svelte';

beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({
			cancel() {},
			commitStyles() {},
			finish() {},
			pause() {},
			play() {},
			currentTime: 0,
			playState: 'finished',
			finished: Promise.resolve(),
			onfinish: null,
		});
	}
});

let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted) unmount(component);
	mounted = [];
	document.body.innerHTML = '';
});

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

describe('ListItem menu', () => {
	it('closes after a pick', async () => {
		const context: ListContext = {
			type: 'button',
			value: [],
			dense: false,
			comfortable: false,
			disabled: false,
			level: 1,
			id: 'list',
			register: () => () => {},
		};
		const target = document.createElement('ul');
		document.body.append(target);
		mounted.push(
			mount(ListItem, {
				target,
				props: {
					children: text('Report.pdf'),
					menu: createRawSnippet(() => ({
						render: () => `<button type="button" class="pick">Rename</button>`,
					})),
				},
				context: new Map([['list', context]]),
			}),
		);
		flushSync();
		const trigger = target.querySelector<HTMLButtonElement>(
			'[aria-label="More options"]',
		)!;
		trigger.click();
		flushSync();
		const pick = await vi.waitFor(
			() => {
				flushSync();
				const el = document.querySelector<HTMLButtonElement>('.pick');
				expect(el).not.toBeNull();
				return el!;
			},
			{ timeout: 5000 },
		);
		expect(trigger.getAttribute('aria-expanded')).toBe('true');
		pick.click();
		flushSync();
		await vi.waitFor(() => {
			flushSync();
			expect(trigger.getAttribute('aria-expanded')).toBe('false');
		});
	});
});

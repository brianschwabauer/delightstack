// @vitest-environment happy-dom

/**
 * A menu opened with a right-click leaves focus where it was, outside the menu:
 * Escape still closes it.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ContextMenu, { contextMenu } from './ContextMenu.svelte';

// happy-dom has no Web Animations API, which the Popover's transitions drive. These
// animations finish on the next task, so a closed menu really goes away.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => {
			const animation = {
				cancel() {},
				commitStyles() {},
				finish() {},
				pause() {},
				play() {},
				currentTime: 0,
				playState: 'finished',
				finished: Promise.resolve(),
				onfinish: null as null | (() => void),
			};
			setTimeout(() => animation.onfinish?.());
			return animation;
		};
	}
});

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	document.body.innerHTML = '';
});

async function settle() {
	for (let i = 0; i < 3; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
}

describe('ContextMenu Escape', () => {
	it('closes a right-clicked menu while focus stays outside it', async () => {
		const menu = mount(ContextMenu, { target: document.body });
		flushSync();
		const area = document.createElement('div');
		document.body.append(area);
		const detach = contextMenu({ actions: [{ label: 'Copy' }, { label: 'Paste' }] })(
			area,
		);
		cleanups.push(() => {
			if (typeof detach === 'function') detach();
			unmount(menu);
		});
		area.dispatchEvent(
			new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
		);
		await settle();
		expect(document.querySelectorAll('.list-item')).toHaveLength(2);
		expect(document.activeElement).toBe(document.body);

		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
		);
		await settle();
		expect(document.querySelector('.popover')).toBeNull();
	});
});

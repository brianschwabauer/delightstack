// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import AvatarGroup from './AvatarGroup.svelte';

// happy-dom has no Web Animations API; the avatars' transitions use it.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve() });
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function render(avatars: { name: string; href?: string }[]) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(AvatarGroup, {
		target,
		props: { avatars, max: 2, expandable: true },
	});
	flushSync();
	return target;
}

describe('AvatarGroup reveal', () => {
	// Revealing every avatar removes the focused "+N" button, and focus dropped
	// on the page.
	it('moves focus to the first revealed avatar', () => {
		const target = render(
			['Ann', 'Ben', 'Cy', 'Di'].map((name) => ({ name, href: `#${name}` })),
		);
		const more = target.querySelector<HTMLElement>('.overflow')!;
		more.focus();
		more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		flushSync();
		expect(target.querySelector('.overflow')).toBeNull();
		expect(document.activeElement).toBe(target.querySelector('a[href="#Cy"]'));
	});

	it('moves focus to the group when the revealed avatars take none', () => {
		const target = render(['Ann', 'Ben', 'Cy'].map((name) => ({ name })));
		const more = target.querySelector<HTMLElement>('.overflow')!;
		more.focus();
		more.click();
		flushSync();
		expect(document.activeElement).toBe(target.querySelector('[role="group"]'));
	});
});

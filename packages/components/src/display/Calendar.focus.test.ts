// @vitest-environment happy-dom

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Calendar from './Calendar.svelte';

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

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Calendar, { target, props });
	flushSync();
	return target;
}
const tabStops = (target: HTMLElement) =>
	Array.from(
		target.querySelectorAll<HTMLElement>('[role="grid"], [role="grid"] *'),
	).filter((el) => el.tabIndex >= 0);

describe('Calendar tab stops', () => {
	// The grid itself was a tab stop beside the day, so Tab stopped twice.
	it('has one tab stop in the grid: the selected day', () => {
		const target = render({ value: new Date(2026, 2, 18), month: new Date(2026, 2, 1) });
		const stops = tabStops(target);
		expect(stops).toHaveLength(1);
		expect(stops[0].dataset.date).toBe('2026-03-18');
	});

	it('starts the arrow keys from that day', () => {
		const target = render({ value: new Date(2026, 2, 18), month: new Date(2026, 2, 1) });
		const day = tabStops(target)[0];
		day.focus();
		day.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		flushSync();
		expect(tabStops(target)[0].dataset.date).toBe('2026-03-19');
	});

	it('puts the tab stop on the 1st of a month with neither a selection nor today', () => {
		const target = render({ month: new Date(2031, 6, 1) });
		const stops = tabStops(target);
		expect(stops).toHaveLength(1);
		expect(stops[0].dataset.date).toBe('2031-07-01');
	});
});

// @vitest-environment happy-dom

/**
 * A row of tabs too long for its container scrolls sideways inside itself
 * instead of widening the page: the row fades at each edge it can scroll
 * toward, and scrolls (only itself) to the tab the app or the keyboard picks,
 * clear of the fade. happy-dom has no layout, so the row is given one: twelve
 * 100px tabs in a 300px row.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Tabs, { type TabItem } from './Tabs.svelte';

const TAB_WIDTH = 100;
const ROW_WIDTH = 300;
const tabs: TabItem[] = Array.from({ length: 12 }, (_, i) => ({ label: `Tab ${i + 1}` }));

const stubbed = ['offsetLeft', 'offsetWidth', 'clientWidth', 'scrollWidth'] as const;
const originals = new Map<string, PropertyDescriptor | undefined>();

function tabIndex(el: HTMLElement) {
	return Array.from(el.parentElement?.querySelectorAll('[role="tab"]') ?? []).indexOf(el);
}

beforeAll(() => {
	for (const key of stubbed) {
		originals.set(key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
	}
	Object.defineProperties(HTMLElement.prototype, {
		offsetLeft: {
			configurable: true,
			get(this: HTMLElement) {
				return this.getAttribute('role') === 'tab' ? tabIndex(this) * TAB_WIDTH : 0;
			},
		},
		offsetWidth: {
			configurable: true,
			get(this: HTMLElement) {
				if (this.getAttribute('role') === 'tab') return TAB_WIDTH;
				return this.getAttribute('role') === 'tablist' ? ROW_WIDTH : 0;
			},
		},
		clientWidth: {
			configurable: true,
			get(this: HTMLElement) {
				return this.getAttribute('role') === 'tablist' ? ROW_WIDTH : 0;
			},
		},
		scrollWidth: {
			configurable: true,
			get(this: HTMLElement) {
				return this.getAttribute('role') === 'tablist' ? tabs.length * TAB_WIDTH : 0;
			},
		},
	});
});

afterAll(() => {
	for (const key of stubbed) {
		const original = originals.get(key);
		if (original) Object.defineProperty(HTMLElement.prototype, key, original);
		else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
	}
});

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
	vi.restoreAllMocks();
});

function render(props: Record<string, unknown> = {}) {
	const scrollTo = vi
		.spyOn(HTMLElement.prototype, 'scrollTo')
		.mockImplementation(() => {});
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Tabs<string | number>, { target, props: { tabs, ...props } }));
	flushSync();
	const list = target.querySelector<HTMLElement>('[role="tablist"]')!;
	const buttons = Array.from(target.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
	return { list, buttons, scrollTo };
}

/** The fade width in px: 3rem at happy-dom's 16px root font. */
const FADE = 48;

describe('Tabs that overflow their row', () => {
	it('fade the edges the row can scroll toward', () => {
		const { list } = render();
		expect(list.style.getPropertyValue('--fade-l')).toBe('0px');
		expect(list.style.getPropertyValue('--fade-r')).toBe('3rem');

		list.scrollLeft = 400;
		list.dispatchEvent(new Event('scroll'));
		flushSync();
		expect(list.style.getPropertyValue('--fade-l')).toBe('3rem');
		expect(list.style.getPropertyValue('--fade-r')).toBe('3rem');

		list.scrollLeft = tabs.length * TAB_WIDTH - ROW_WIDTH;
		list.dispatchEvent(new Event('scroll'));
		flushSync();
		expect(list.style.getPropertyValue('--fade-l')).toBe('3rem');
		expect(list.style.getPropertyValue('--fade-r')).toBe('0px');
	});

	it('start scrolled to the tab the app selects', () => {
		const { list, scrollTo } = render({ tab: 10 });
		const index = scrollTo.mock.contexts.indexOf(list);
		expect(index).toBeGreaterThanOrEqual(0);
		expect(scrollTo.mock.calls[index]?.[0]).toEqual({
			left: 10 * TAB_WIDTH + TAB_WIDTH + FADE - ROW_WIDTH,
			behavior: 'instant',
		});
	});

	it('scroll only the row to the tab the keyboard reaches, clear of the fade', () => {
		const { list, buttons, scrollTo } = render();
		const focus = vi.spyOn(buttons[11]!, 'focus');
		buttons[0]!.focus();
		buttons[0]!.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
		);
		flushSync();
		// The tab's own focus scroll would leave it at the edge, under the fade
		expect(focus).toHaveBeenCalledWith({ preventScroll: true });
		expect(scrollTo.mock.contexts.at(-1)).toBe(list);
		expect(scrollTo.mock.calls.at(-1)?.[0]).toEqual({
			left: 11 * TAB_WIDTH + TAB_WIDTH + FADE - ROW_WIDTH,
			behavior: 'instant',
		});
		expect(buttons[11]!.getAttribute('aria-selected')).toBe('true');
	});

	it('leave a vertical list to the browser', () => {
		const { list, buttons, scrollTo } = render({ orientation: 'vertical' });
		const focus = vi.spyOn(buttons[11]!, 'focus');
		buttons[0]!.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
		);
		flushSync();
		expect(focus).toHaveBeenCalledWith({ preventScroll: false });
		expect(scrollTo).not.toHaveBeenCalled();
		expect(list.style.getPropertyValue('--fade-r')).toBe('0px');
	});
});

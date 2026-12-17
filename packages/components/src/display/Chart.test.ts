// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Chart from './Chart.svelte';

const data = {
	labels: ['Jan', 'Feb', 'Mar'],
	datasets: [{ label: 'Sales', data: [3, 7, 4] }],
};

// happy-dom has no layout: give every element a width, and report it as soon as
// the chart starts observing its size.
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
	configurable: true,
	get: () => 600,
});
globalThis.ResizeObserver = class {
	#callback: ResizeObserverCallback;
	constructor(callback: ResizeObserverCallback) {
		this.#callback = callback;
	}
	observe(target: Element) {
		this.#callback(
			[{ target } as ResizeObserverEntry],
			this as unknown as ResizeObserver,
		);
	}
	unobserve() {}
	disconnect() {}
};

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function mountChart(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Chart, { target, props: { data, ...props } });
	flushSync();
	return target;
}

describe('Chart', () => {
	it('draws the outline of a pie with nothing to slice', () => {
		const zeros = { labels: ['A', 'B'], datasets: [{ label: 'Votes', data: [0, 0] }] };
		const pie = mountChart({ type: 'pie', data: zeros });
		expect(pie.querySelector('circle.pie-empty')).not.toBeNull();
		document.body.innerHTML = '';
		const filled = mountChart({ type: 'donut' });
		expect(filled.querySelector('circle.pie-empty')).toBeNull();
	});

	it('keeps the intro class on until the intro has played', () => {
		vi.useFakeTimers();
		const target = mountChart({ type: 'bar' });
		const chart = target.querySelector('.chart')!;
		expect(chart.classList.contains('animate')).toBe(true);
		// The bar grow runs 600ms; the class must outlast it.
		vi.advanceTimersByTime(700);
		flushSync();
		expect(chart.classList.contains('animate')).toBe(true);
		expect(chart.classList.contains('animated')).toBe(true);
		vi.advanceTimersByTime(500);
		flushSync();
		expect(chart.classList.contains('animate')).toBe(false);
	});

	it('gives marks no focus listeners when tooltips are off', async () => {
		// Chromium makes an SVG element with a focus listener a tab stop.
		const focus_targets: EventTarget[] = [];
		// The prototype that owns addEventListener (happy-dom's, not Node's global).
		let owner: object = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
		while (!Object.hasOwn(owner, 'addEventListener'))
			owner = Object.getPrototypeOf(owner);
		const events = owner as EventTarget;
		const add = events.addEventListener;
		vi.spyOn(events, 'addEventListener').mockImplementation(function (
			this: EventTarget,
			type: string,
			...rest: [EventListenerOrEventListenerObject | null, unknown?]
		) {
			if (type === 'focus' || type === 'blur') focus_targets.push(this);
			return add.call(this, type, ...(rest as [EventListenerOrEventListenerObject]));
		});
		const target = mountChart({ type: 'bar', show_tooltip: false });
		// Svelte adds focus listeners in a microtask.
		await Promise.resolve();
		const bars = target.querySelectorAll('.bar');
		expect(bars.length).toBe(3);
		for (const bar of Array.from(bars)) {
			expect(focus_targets).not.toContain(bar);
			expect(bar.hasAttribute('tabindex')).toBe(false);
		}
	});

	it('makes one mark a tab stop when tooltips are on', () => {
		const target = mountChart({ type: 'bar' });
		const stops = Array.from(target.querySelectorAll('.bar')).map((bar) =>
			bar.getAttribute('tabindex'),
		);
		expect(stops).toEqual(['0', '-1', '-1']);
	});
});

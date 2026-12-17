// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import Chart from './Chart.svelte';

// happy-dom has no layout: give every element a width, and report it as soon as
// the chart starts observing its size. The tooltip is 100px wide.
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
	configurable: true,
	get: () => 600,
});
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
	configurable: true,
	get(this: HTMLElement) {
		return this.classList.contains('tooltip') ? 100 : 600;
	},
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
});

function render(props: ComponentProps<typeof Chart>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Chart, { target, props });
	flushSync();
	return target;
}

describe('Chart tooltip', () => {
	// The plot clips it, and near an edge it ran off the plot.
	it('stays inside the plot near its edges', () => {
		const target = render({
			type: 'bar',
			data: {
				labels: ['Jan', 'Feb', 'Mar'],
				datasets: [{ label: 'Sales', data: [3, 7, 4] }],
			},
		});
		const bar = target.querySelectorAll('.bar')[2];
		bar.dispatchEvent(
			new PointerEvent('pointerenter', {
				clientX: 598,
				clientY: 10,
				pointerType: 'mouse',
			}),
		);
		flushSync();
		const tooltip = target.querySelector<HTMLElement>('.tooltip')!;
		// Half its width plus 4px in from the right edge, and below a pointer near the top
		expect(tooltip.style.left).toBe('546px');
		expect(tooltip.style.top).toBe('26px');

		bar.dispatchEvent(
			new PointerEvent('pointerenter', {
				clientX: 2,
				clientY: 200,
				pointerType: 'mouse',
			}),
		);
		flushSync();
		expect(tooltip.style.left).toBe('54px');
		expect(tooltip.style.top).toBe('160px');
	});
});

describe('Chart legend', () => {
	// A hidden index past the end of the data was counted as a hidden series, so
	// with one series left visible the legend refused to hide another.
	it('hides a series after the data dropped a hidden one', () => {
		const series = (n: number) =>
			Array.from({ length: n }, (_, i) => ({ label: `S${i}`, data: [1, 2] }));
		const props = $state<ComponentProps<typeof Chart>>({
			type: 'bar',
			data: { labels: ['A', 'B'], datasets: series(3) },
		});
		const target = render(props);
		const toggle = (i: number) =>
			target.querySelectorAll<HTMLButtonElement>('.legend button')[i];
		toggle(2).click();
		flushSync();
		expect(toggle(2).getAttribute('aria-pressed')).toBe('false');

		props.data = { labels: ['A', 'B'], datasets: series(2) };
		flushSync();
		toggle(0).click();
		flushSync();
		expect(toggle(0).getAttribute('aria-pressed')).toBe('false');
		expect(toggle(1).getAttribute('aria-pressed')).toBe('true');
	});
});

// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Harness from './TimelineHarness.test.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function mountTimeline(props: {
	titles: string[];
	dates?: string[];
	horizontal?: boolean;
}) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Harness, { target, props });
	flushSync();
	return target;
}

describe('Timeline dates', () => {
	it('shows a loose date string as given, never with a year the browser made up', () => {
		const target = mountTimeline({ titles: ['A', 'B'], dates: ['Jan 10', 'March 3'] });
		const times = target.querySelectorAll('time');
		expect(Array.from(times, (time) => time.textContent)).toEqual(['Jan 10', 'March 3']);
		expect(times[0]!.getAttribute('datetime')).toBe('');
	});

	it('reads a date-only ISO string as that calendar day, west of Greenwich too', () => {
		const tz = process.env.TZ;
		process.env.TZ = 'America/Chicago';
		try {
			const target = mountTimeline({
				titles: ['A', 'B'],
				dates: ['2024-03-15', '2024-03-15T23:30:00'],
			});
			const times = target.querySelectorAll('time');
			const day = { year: 'numeric', month: 'short', day: 'numeric' } as const;
			expect(times[0]!.textContent).toBe(
				new Date(2024, 2, 15).toLocaleDateString(undefined, day),
			);
			expect(times[0]!.textContent).toContain('15');
			expect(times[0]!.getAttribute('datetime')).toBe('2024-03-15');
			expect(times[1]!.textContent).toBe(times[0]!.textContent);
			expect(times[1]!.getAttribute('datetime')).toBe(
				new Date('2024-03-15T23:30:00').toISOString(),
			);
		} finally {
			process.env.TZ = tz;
		}
	});
});

describe('Timeline scroll buttons', () => {
	it('hands the focus to the other button when the focused one runs out', async () => {
		const target = mountTimeline({ titles: ['A', 'B', 'C', 'D'], horizontal: true });
		const list = target.querySelector<HTMLElement>('ol.timeline')!;
		let scroll_left = 0;
		Object.defineProperty(list, 'clientWidth', { configurable: true, get: () => 100 });
		Object.defineProperty(list, 'scrollWidth', { configurable: true, get: () => 300 });
		Object.defineProperty(list, 'scrollLeft', {
			configurable: true,
			get: () => scroll_left,
			set: (value: number) => (scroll_left = value),
		});
		const scrollTo = (left: number) => {
			scroll_left = left;
			list.dispatchEvent(new Event('scroll'));
			flushSync();
		};
		const navButton = (which: 'prev' | 'next') => {
			const host = target.querySelector<HTMLElement>(`.timeline-nav-${which}`);
			return host?.matches('button') ? host : host?.querySelector<HTMLElement>('button');
		};

		scrollTo(0);
		navButton('next')!.focus();
		expect(navButton('prev')).toBeFalsy();

		// Scrolled to the end: the forward button goes and the back button takes the focus
		scrollTo(200);
		await tick();
		expect(navButton('next')).toBeFalsy();
		expect(document.activeElement).toBe(navButton('prev'));

		// And back to the start: the focus returns to the forward button
		scrollTo(0);
		await tick();
		expect(navButton('prev')).toBeFalsy();
		expect(document.activeElement).toBe(navButton('next'));
	});
});

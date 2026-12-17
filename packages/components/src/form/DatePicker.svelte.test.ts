// @vitest-environment happy-dom

/**
 * DatePicker commits a date when one is picked and a range only once both ends
 * are; a range left half-picked keeps the value it had. Its hidden inputs submit
 * `YYYY-MM-DD`, and inside a Form `required` blocks an empty submit.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import DatePicker from './DatePicker.svelte';
import FormHarness from './DatePickerForm.test.svelte';

// happy-dom has no popover API: stand-ins that fire the toggle events
const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
function toggle(element: Element, newState: 'open' | 'closed') {
	element.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState }));
	element.dispatchEvent(Object.assign(new Event('toggle'), { newState }));
}
beforeAll(() => {
	proto.showPopover = function (this: Element) {
		toggle(this, 'open');
	};
	proto.hidePopover = function (this: Element) {
		toggle(this, 'closed');
	};
});
afterAll(() => {
	delete proto.showPopover;
	delete proto.hidePopover;
});

let instance: Record<string, unknown> | undefined;
afterEach(() => {
	if (instance) unmount(instance);
	instance = undefined;
	document.body.innerHTML = '';
});

const settle = async () => {
	flushSync();
	await tick();
	flushSync();
};

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	const state = $state(props);
	instance = mount(DatePicker, { target, props: state });
	flushSync();
	const panel = target.querySelector<HTMLElement>('.panel')!;
	const hide = vi.spyOn(panel, 'hidePopover');
	const open = async () => {
		panel.showPopover();
		await settle();
	};
	const pick = async (date: string) => {
		panel.querySelector<HTMLElement>(`[data-date="${date}"]`)!.click();
		await settle();
	};
	const hidden = () =>
		Array.from(target.querySelectorAll<HTMLInputElement>('input[type="hidden"]')).map(
			(input) => input.value,
		);
	// ICU puts thin spaces around the range dash
	const shown = () =>
		target.querySelector('.value')!.textContent!.replace(/\s/g, ' ').trim();
	return { state, panel, hide, open, pick, hidden, shown };
}

describe('DatePicker', () => {
	it('commits a picked date and closes', async () => {
		const onchange = vi.fn();
		const { state, hide, open, pick, hidden, shown } = render({
			name: 'due',
			value: new Date(2026, 2, 4),
			locale: 'en-US',
			onchange,
		});
		expect(hidden()).toEqual(['2026-03-04']);
		await open();
		await pick('2026-03-12');
		expect((state.value as Date).getDate()).toBe(12);
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(hidden()).toEqual(['2026-03-12']);
		expect(shown()).toBe('Mar 12, 2026');
		expect(hide).toHaveBeenCalled();
	});

	it('commits a range only once both ends are picked', async () => {
		const onchange = vi.fn();
		const { state, hide, open, pick, hidden, shown } = render({
			name: 'stay',
			range: true,
			value: [new Date(2026, 2, 2), new Date(2026, 2, 3)],
			locale: 'en-US',
			onchange,
		});
		await open();
		await pick('2026-03-10');
		expect(onchange).not.toHaveBeenCalled();
		expect(hide).not.toHaveBeenCalled();
		expect(hidden()).toEqual(['2026-03-02', '2026-03-03']);

		await pick('2026-03-14');
		expect(onchange).toHaveBeenCalledTimes(1);
		expect((state.value as Date[]).map((d) => d.getDate())).toEqual([10, 14]);
		expect(hidden()).toEqual(['2026-03-10', '2026-03-14']);
		expect(shown()).toBe('Mar 10 – 14, 2026');
		expect(hide).toHaveBeenCalled();
	});

	it('keeps its range when one is left half-picked', async () => {
		const { state, panel, open, pick, hidden } = render({
			name: 'stay',
			range: true,
			value: [new Date(2026, 2, 10), new Date(2026, 2, 14)],
		});
		await open();
		await pick('2026-03-20');
		panel.hidePopover();
		await settle();
		expect((state.value as Date[]).map((d) => d.getDate())).toEqual([10, 14]);
		expect(hidden()).toEqual(['2026-03-10', '2026-03-14']);

		// Reopened, the calendar shows the kept range, not the lone start
		await open();
		const selected = Array.from(panel.querySelectorAll('[aria-selected="true"]')).map(
			(el) => el.getAttribute('data-date'),
		);
		expect(selected).toEqual(['2026-03-10', '2026-03-14']);
	});

	it('blocks an empty submit inside a Form when required', async () => {
		const target = document.createElement('div');
		document.body.append(target);
		const onsubmit = vi.fn();
		instance = mount(FormHarness, { target, props: { onsubmit } });
		flushSync();
		target.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
		flushSync();
		expect(onsubmit).not.toHaveBeenCalled();
		expect(target.querySelector('.error-text')?.textContent).toBe('Choose a date');
	});
});

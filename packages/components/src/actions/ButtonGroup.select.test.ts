// @vitest-environment happy-dom

/**
 * A segmented ButtonGroup whose value starts out undefined (nothing picked yet) is still a
 * segmented control: `selectable` or an `onchange` handler turns it on, not only a value.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './ButtonGroupHarness.test.svelte';

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Harness, { target, props }));
	flushSync();
	// Buttons render disabled until their mount effect has run
	flushSync();
	return {
		group: target.querySelector('[role="group"]')!,
		option: (label: string) =>
			Array.from(target.querySelectorAll('button')).find(
				(button) => button.textContent?.trim() === label,
			)!,
	};
}

describe('ButtonGroup selection without a starting value', () => {
	it('selects an option when the group is `selectable`', () => {
		const { group, option } = render({ selectable: true });
		expect(group.classList.contains('selectable')).toBe(true);
		expect(option('Week').getAttribute('aria-pressed')).toBe('false');
		option('Week').click();
		flushSync();
		expect(option('Week').getAttribute('aria-pressed')).toBe('true');
		expect(option('Day').getAttribute('aria-pressed')).toBe('false');
	});

	it('selects an option and reports it when only `onchange` is given', () => {
		const onchange = vi.fn();
		const { option } = render({ onchange });
		option('Month').click();
		flushSync();
		expect(onchange).toHaveBeenCalledWith({ value: 'month' });
		expect(option('Month').getAttribute('aria-pressed')).toBe('true');
	});

	it('stays a plain group of buttons without any of them', () => {
		const { group, option } = render({});
		expect(group.classList.contains('selectable')).toBe(false);
		expect(option('Day').hasAttribute('aria-pressed')).toBe(false);
	});
});

describe('ButtonGroup name', () => {
	it('names the group with its aria-label', () => {
		const { group } = render({ label: 'Date range' });
		expect(group.getAttribute('aria-label')).toBe('Date range');
	});
});

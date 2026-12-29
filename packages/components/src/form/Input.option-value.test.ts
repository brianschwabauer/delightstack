// @vitest-environment happy-dom

/**
 * Picking a suggestion inserts the option's value, as a native `<datalist>`
 * does; the label is only what the list shows. The bound value, the form's
 * value, the field and `onchange` all used to disagree: three got the label.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './InputOptionValue.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

describe('Input suggestion pick', () => {
	it('inserts the option value everywhere', () => {
		const onchange = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const component = mount(Harness, {
			target,
			props: {
				options: [{ value: 'ada@example.com', label: 'Ada Lovelace' }],
				onchange,
			},
		});
		teardown = () => unmount(component);
		flushSync();

		const field = target.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		field.focus();
		field.dispatchEvent(new FocusEvent('focus'));
		flushSync();
		target.querySelector<HTMLButtonElement>('[role="option"]')!.click();
		flushSync();

		expect(component.read()).toBe('ada@example.com');
		expect(target.querySelector('output')!.textContent!.trim()).toBe('ada@example.com');
		expect(field.value).toBe('ada@example.com');
		expect(onchange).toHaveBeenCalledWith({ value: 'ada@example.com' });
	});
});

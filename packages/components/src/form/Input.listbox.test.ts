// @vitest-environment happy-dom

/**
 * The autocomplete panel is a listbox whose options are the rows' own buttons: each has
 * `role="option"`, the id the field's `aria-activedescendant` names, and `aria-selected`
 * while highlighted. No list semantics sit between the listbox and its options.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Input from './Input.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Input, { target, props });
	teardown = () => unmount(component);
	flushSync();
	return target;
}

describe('Input autocomplete listbox', () => {
	it('exposes the rows as options of the listbox', () => {
		const target = render({
			label: 'Fruit',
			options: [
				{ value: 'apple', label: 'Apple' },
				{ value: 'banana', label: 'Banana' },
			],
		});
		const field = target.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		expect(field.hasAttribute('aria-activedescendant')).toBe(false);

		field.focus();
		field.dispatchEvent(new FocusEvent('focus'));
		flushSync();

		const listbox = target.querySelector('[role="listbox"]')!;
		const options = Array.from(listbox.querySelectorAll('[role="option"]'));
		expect(options).toHaveLength(2);
		expect(options.every((option) => option.tagName === 'BUTTON')).toBe(true);

		// Nothing between the listbox and its options carries list semantics
		for (const option of options) {
			let el = option.parentElement;
			while (el && el !== listbox) {
				const tag = el.tagName;
				if (tag === 'UL' || tag === 'LI') expect(el.getAttribute('role')).toBe('none');
				el = el.parentElement;
			}
		}

		const active_id = field.getAttribute('aria-activedescendant');
		expect(active_id).toBeTruthy();
		const active = target.ownerDocument.getElementById(active_id!);
		expect(active).toBe(options[0]);
		expect(options[0].getAttribute('aria-selected')).toBe('true');
		expect(options[1].getAttribute('aria-selected')).toBe('false');

		field.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		flushSync();
		expect(field.getAttribute('aria-activedescendant')).toBe(options[1].id);
		expect(options[1].getAttribute('aria-selected')).toBe('true');
		expect(options[0].getAttribute('aria-selected')).toBe('false');
	});
});

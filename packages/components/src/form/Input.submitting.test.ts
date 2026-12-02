// @vitest-environment happy-dom

/**
 * Pressing Enter in a field submits its Form, and the Form locks its fields
 * while the submit runs. A `disabled` attribute would blur the field the user
 * is typing in, so a submitting Form locks it with `readonly` and
 * `aria-disabled` instead. A real disable still sets `disabled`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FormContext } from './Form.svelte';
import Input from './Input.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function form(state: { is_submitting: boolean; disabled: boolean }): FormContext {
	const data: Record<string, unknown> = { email: 'a@b.co' };
	return {
		data,
		errors: {},
		touched: {},
		is_dirty: false,
		is_valid: true,
		validate_on: 'blur',
		...state,
		register() {},
		unregister() {},
		setValue(name, value) {
			data[name] = value;
		},
		getValue: (name) => data[name],
		setTouched() {},
		validateField() {},
	};
}

function render(props: Record<string, unknown>, ctx: FormContext) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(Input, { target, props, context: new Map([['form', ctx]]) });
	teardown = () => unmount(instance);
	flushSync();
	return target.querySelector('input')!;
}

describe('Input in a submitting Form', () => {
	it('stays focusable: readonly and aria-disabled, not disabled', () => {
		// Submitting sets the form's disabled flag too, as Form does
		const input = render(
			{ name: 'email', label: 'Email' },
			form({ is_submitting: true, disabled: true }),
		);
		input.focus();
		expect(input.disabled).toBe(false);
		expect(input.readOnly).toBe(true);
		expect(input.getAttribute('aria-disabled')).toBe('true');
		expect(document.activeElement).toBe(input);
	});

	it('keeps a real disable as the disabled attribute', () => {
		const input = render(
			{ name: 'email', label: 'Email', disabled: true },
			form({ is_submitting: true, disabled: true }),
		);
		expect(input.disabled).toBe(true);
		expect(input.hasAttribute('aria-disabled')).toBe(false);
	});

	it('is disabled by a disabled Form that is not submitting', () => {
		const input = render(
			{ name: 'email', label: 'Email' },
			form({ is_submitting: false, disabled: true }),
		);
		expect(input.disabled).toBe(true);
		expect(input.readOnly).toBe(false);
	});
});

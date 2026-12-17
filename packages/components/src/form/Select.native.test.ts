// @vitest-environment happy-dom

/**
 * Select against the browser's own behavior: Space works as on a native select,
 * focus leaving closes the panel and marks the field touched, the search field
 * takes focus inside the tap that opened it (iOS opens its keyboard only then),
 * keys an IME composes with stay the IME's, and a native `<form>` reset puts
 * the value back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FormContext } from './Form.svelte';
import Select from './Select.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const COUNTRIES = [
	{ value: 'ca', label: 'Canada' },
	{ value: 'uk', label: 'United Kingdom' },
	{ value: 'us', label: 'United States' },
];

function render(
	props: Record<string, unknown>,
	{
		context,
		in_form = false,
	}: { context?: Map<string, unknown>; in_form?: boolean } = {},
) {
	const target = document.createElement(in_form ? 'form' : 'div');
	document.body.appendChild(target);
	const after = document.createElement('button');
	after.textContent = 'Next field';
	document.body.appendChild(after);
	// Mounted inside the form, as in an app (a form as the mount target ran delegated handlers twice)
	const root = target.appendChild(document.createElement('div'));
	const component = mount(Select, { target: root, props, context });
	teardown = () => unmount(component);
	flushSync();
	return {
		target,
		after,
		trigger: target.querySelector<HTMLElement>('[role="combobox"]')!,
	};
}

function press(element: HTMLElement, key: string, init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent('keydown', {
		key,
		bubbles: true,
		cancelable: true,
		...init,
	});
	element.dispatchEvent(event);
	flushSync();
	return event;
}

/** Moves focus to `to` (the browser sends the focusout, naming `to`). */
function moveFocus(to: HTMLElement) {
	to.focus();
	flushSync();
}

function formContext(touched_values: unknown[]): FormContext {
	const data: Record<string, unknown> = { country: 'ca' };
	return {
		data,
		errors: {},
		touched: {},
		is_dirty: false,
		is_submitting: false,
		is_valid: true,
		disabled: false,
		validate_on: 'blur',
		register() {},
		unregister() {},
		setValue: (name, value) => (data[name] = value),
		getValue: (name) => data[name],
		setTouched: (name) => touched_values.push(data[name]),
		validateField() {},
	};
}

describe('Select Space key', () => {
	it('opens the panel and picks the highlighted option', () => {
		const { trigger } = render({ label: 'Country', options: COUNTRIES });
		trigger.focus();
		expect(press(trigger, ' ').defaultPrevented).toBe(true);
		expect(trigger.getAttribute('aria-expanded')).toBe('true');
		press(trigger, 'ArrowDown');
		press(trigger, 'ArrowDown');
		press(trigger, ' ');
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		expect(trigger.textContent).toContain('United Kingdom');
	});

	it('keeps a space typed inside a type-ahead', () => {
		const { trigger } = render({ label: 'Country', options: COUNTRIES });
		trigger.focus();
		for (const key of 'united') press(trigger, key);
		expect(press(trigger, ' ').defaultPrevented).toBe(true);
		press(trigger, 's');
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		expect(trigger.textContent).toContain('United States');
	});
});

describe('Select focus leaving', () => {
	it('closes the panel and marks the field touched with its value', () => {
		const touched: unknown[] = [];
		const { trigger, after } = render(
			{ label: 'Country', name: 'country', options: COUNTRIES },
			{ context: new Map([['form', formContext(touched)]]) },
		);
		trigger.focus();
		press(trigger, 'Enter');
		expect(trigger.getAttribute('aria-expanded')).toBe('true');
		moveFocus(after);
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		expect(touched).toEqual(['ca']);
	});

	it('marks the field touched when focus only passes through', () => {
		const touched: unknown[] = [];
		const { trigger, after } = render(
			{ label: 'Country', name: 'country', options: COUNTRIES },
			{ context: new Map([['form', formContext(touched)]]) },
		);
		trigger.focus();
		moveFocus(after);
		expect(touched).toEqual(['ca']);
	});
});

describe('Select search', () => {
	it('takes focus in the key press that opens the panel', () => {
		const { target, trigger } = render({
			label: 'Country',
			options: COUNTRIES,
			searchable: true,
		});
		trigger.focus();
		press(trigger, 'Enter');
		const search = target.querySelector<HTMLInputElement>('.search input')!;
		expect(document.activeElement).toBe(search);
		expect(search.getAttribute('enterkeyhint')).toBe('enter');
	});

	it('leaves an Enter that confirms a composition to the IME', () => {
		const onchange = vi.fn();
		const { target, trigger } = render({
			label: 'Country',
			options: COUNTRIES,
			searchable: true,
			onchange,
		});
		press(trigger, 'Enter');
		const search = target.querySelector<HTMLInputElement>('.search input')!;
		search.value = 'Uni';
		search.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		press(search, 'Enter', { isComposing: true });
		press(search, 'Enter', { keyCode: 229 });
		expect(onchange).not.toHaveBeenCalled();
		press(search, 'Enter');
		expect(onchange).toHaveBeenCalledWith({ value: 'uk' });
	});
});

describe('Select', () => {
	it('tells assistive tech the field is required', () => {
		const { trigger } = render({ label: 'Country', options: COUNTRIES, required: true });
		expect(trigger.getAttribute('aria-required')).toBe('true');
	});

	it('goes back to its starting value on a native form reset', async () => {
		const { target, trigger } = render(
			{ label: 'Country', name: 'country', options: COUNTRIES, value: 'ca' },
			{ in_form: true },
		);
		const form = target as HTMLFormElement;
		press(trigger, 'Enter');
		target.querySelectorAll<HTMLElement>('[role="option"]')[2].click();
		flushSync();
		expect(new FormData(form).get('country')).toBe('us');
		form.reset();
		await new Promise((resolve) => setTimeout(resolve, 5));
		flushSync();
		expect(new FormData(form).get('country')).toBe('ca');
		expect(trigger.textContent).toContain('Canada');
	});
});

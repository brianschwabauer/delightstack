// @vitest-environment happy-dom

/**
 * A control inside a Form with a `name` reads its value from the form data —
 * but only when the consumer passed no value of their own. A control given a
 * value (or `bind:value`) keeps it; the form never overwrites it. The choice
 * is made once, at mount, the same way for every form control. Writing is
 * not conditional: a user change always reaches the form data, so a bound
 * value is still what the form submits.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import type { FormContext } from './Form.svelte';
import Rating from './Rating.svelte';
import Range from './Range.svelte';
import RadioGroupHarness from './RadioGroupHarness.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

/** Just enough of a Form's context for a field to read and write its value */
function fakeForm(data: Record<string, unknown>): FormContext {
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
		setValue(name, value) {
			data[name] = value;
		},
		getValue: (name) => data[name],
		setTouched() {},
		validateField() {},
	};
}

function render<Props extends Record<string, unknown>>(
	component: Component<Props>,
	props: Props,
	form: FormContext,
) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(component, {
		target,
		props,
		context: new Map([['form', form]]),
	});
	teardown = () => unmount(instance);
	flushSync();
	return target;
}

describe('Rating in a Form', () => {
	it('keeps an explicit value', () => {
		const target = render(Rating, { name: 'stars', value: 2 }, fakeForm({ stars: 4 }));
		expect(target.querySelector('[role="slider"]')!.getAttribute('aria-valuenow')).toBe(
			'2',
		);
	});

	it('takes the form value when none is passed', () => {
		const target = render(Rating, { name: 'stars' }, fakeForm({ stars: 4 }));
		expect(target.querySelector('[role="slider"]')!.getAttribute('aria-valuenow')).toBe(
			'4',
		);
	});

	it('writes a user change to the form data when given a value', () => {
		const form = fakeForm({ stars: 4 });
		const target = render(Rating, { name: 'stars', value: 2 }, form);
		target
			.querySelector('[role="slider"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		flushSync();
		expect(form.data.stars).toBe(3);
	});
});

describe('Range in a Form', () => {
	it('keeps an explicit value', () => {
		const target = render(Range, { name: 'volume', value: 20 }, fakeForm({ volume: 70 }));
		expect(target.querySelector('input')!.getAttribute('aria-valuenow')).toBe('20');
	});

	it('takes the form value when none is passed', () => {
		const target = render(Range, { name: 'volume' }, fakeForm({ volume: 70 }));
		expect(target.querySelector('input')!.getAttribute('aria-valuenow')).toBe('70');
	});

	it('writes a user change to the form data when given a value', () => {
		const form = fakeForm({ volume: 70 });
		const target = render(Range, { name: 'volume', value: 20 }, form);
		const input = target.querySelector<HTMLInputElement>('input[type="range"]')!;
		input.value = '35';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(form.data.volume).toBe(35);
	});
});

describe('RadioGroup in a Form', () => {
	const checked = (target: HTMLElement) =>
		target
			.querySelector('[role="radio"][aria-checked="true"]')
			?.closest('.radio')
			?.textContent?.trim();

	it('keeps an explicit value', () => {
		const target = render(RadioGroupHarness, { value: 'a' }, fakeForm({ choice: 'c' }));
		expect(checked(target)).toBe('A');
	});

	it('takes the form value when none is passed', () => {
		const target = render(RadioGroupHarness, {}, fakeForm({ choice: 'c' }));
		expect(checked(target)).toBe('C');
	});

	it('writes a user change to the form data when given a value', () => {
		const form = fakeForm({ choice: 'c' });
		const target = render(RadioGroupHarness, { value: 'a' }, form);
		const radio_b = Array.from(target.querySelectorAll<HTMLElement>('.radio')).find(
			(el) => el.textContent?.trim() === 'B',
		)!;
		radio_b.click();
		flushSync();
		expect(form.data.choice).toBe('b');
		expect(checked(target)).toBe('B');
	});
});

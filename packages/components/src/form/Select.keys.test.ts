// @vitest-environment happy-dom

/**
 * Select keyboard and pick behavior: the arrow keys on a closed select step over
 * disabled options, a pick reaches the form before the field is marked touched
 * (a Form validating on blur checks the new value), and a pick made from the
 * search input hands focus back to the trigger instead of dropping it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FormContext } from './Form.svelte';
import Select from './Select.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const FRUIT = [
	{ value: 'apple', label: 'Apple' },
	{ value: 'banana', label: 'Banana', disabled: true },
	{ value: 'cherry', label: 'Cherry' },
];

function render(props: Record<string, unknown>, context?: Map<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Select, { target, props, context });
	teardown = () => unmount(component);
	flushSync();
	return { target, trigger: target.querySelector<HTMLElement>('[role="combobox"]')! };
}

function press(element: HTMLElement, key: string) {
	element.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
	);
	flushSync();
}

describe('Select', () => {
	it('steps over a disabled option with the arrow keys', () => {
		const { trigger } = render({ label: 'Fruit', options: FRUIT, value: 'apple' });
		press(trigger, 'ArrowDown');
		expect(trigger.textContent).toContain('Cherry');
		press(trigger, 'ArrowUp');
		expect(trigger.textContent).toContain('Apple');
	});

	it('gives the form the picked value before marking the field touched', () => {
		const data: Record<string, unknown> = { fruit: 'apple' };
		const value_when_touched: unknown[] = [];
		const form: FormContext = {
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
			setTouched: (name) => value_when_touched.push(data[name]),
			validateField() {},
		};
		const { target, trigger } = render(
			{ label: 'Fruit', name: 'fruit', options: FRUIT },
			new Map([['form', form]]),
		);
		press(trigger, 'Enter');
		target.querySelectorAll<HTMLElement>('[role="option"]')[2].click();
		flushSync();
		expect(value_when_touched).toEqual(['cherry']);
	});

	// The first arrow in a panel opened by a click or Enter went to the top of the
	// list, not on from the value.
	it('steps from the selected option in a panel that just opened', () => {
		const LETTERS = ['a', 'b', 'c', 'd'].map((v) => ({
			value: v,
			label: v.toUpperCase(),
		}));
		const { target, trigger } = render({ label: 'Letter', options: LETTERS, value: 'b' });
		const highlighted = () =>
			target.querySelector('[role="option"].highlighted')?.textContent;
		press(trigger, 'Enter');
		press(trigger, 'ArrowDown');
		expect(highlighted()).toContain('C');
		press(trigger, 'Escape');
		press(trigger, 'Enter');
		press(trigger, 'ArrowUp');
		expect(highlighted()).toContain('A');
	});

	it('opens on the selected option when an arrow opens a searchable select', () => {
		const LETTERS = ['a', 'b', 'c', 'd'].map((v) => ({
			value: v,
			label: v.toUpperCase(),
		}));
		const { target, trigger } = render({
			label: 'Letter',
			options: LETTERS,
			value: 'c',
			searchable: true,
		});
		const highlighted = () =>
			target.querySelector('[role="option"].highlighted')?.textContent;
		press(trigger, 'ArrowDown');
		expect(highlighted()).toContain('C');
		const input = target.querySelector<HTMLInputElement>('.search input')!;
		press(input, 'ArrowDown');
		expect(highlighted()).toContain('D');
	});

	// The highlight followed pointerenter, which a tap fires too, so it stayed on
	// the tapped option.
	it('takes no highlight from a touch', () => {
		const { target, trigger } = render({ label: 'Fruit', options: FRUIT });
		press(trigger, 'Enter');
		const cherry = target.querySelectorAll<HTMLElement>('[role="option"]')[2];
		cherry.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
		flushSync();
		expect(cherry.classList.contains('highlighted')).toBe(false);
		cherry.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		flushSync();
		expect(cherry.classList.contains('highlighted')).toBe(true);
	});

	it('hands focus back to the trigger after a pick from the search input', () => {
		const { target, trigger } = render({
			label: 'Fruit',
			options: FRUIT,
			searchable: true,
		});
		press(trigger, 'Enter');
		const input = target.querySelector<HTMLInputElement>('.search input')!;
		input.focus();
		input.value = 'Che';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		press(input, 'Enter');
		expect(trigger.textContent).toContain('Cherry');
		expect(document.activeElement).toBe(trigger);
	});
});

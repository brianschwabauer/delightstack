// @vitest-environment happy-dom

/**
 * `required` on a Select or a chips Input is a native constraint: hidden inputs
 * can't carry one, so an invisible, unnamed input does, empty while the control
 * is. A plain form won't submit past it, and Form reports it under the field's
 * name (`data-constraint-for`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import Select from './Select.svelte';
import Input from './Input.svelte';

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render<P extends Record<string, unknown>>(component: Component<P>, props: P) {
	const form = document.createElement('form');
	document.body.appendChild(form);
	const instance = mount(component, { target: form, props });
	teardown = () => unmount(instance);
	flushSync();
	const constraint = form.querySelector<HTMLInputElement>('input[data-constraint-for]');
	return { form, constraint };
}

const OPTIONS = [
	{ value: 'red', label: 'Red' },
	{ value: 'blue', label: 'Blue' },
];

describe('a required Select', () => {
	it('carries the constraint, empty without a value', () => {
		const { form, constraint } = render(Select, {
			label: 'Color',
			name: 'color',
			required: true,
			options: OPTIONS,
		} as never);
		expect(constraint?.dataset.constraintFor).toBe('color');
		expect(constraint?.name).toBe('');
		expect(constraint?.validity.valueMissing).toBe(true);
		expect(form.checkValidity()).toBe(false);
	});

	it('is satisfied once it has a value', () => {
		const { form, constraint } = render(Select, {
			label: 'Color',
			name: 'color',
			required: true,
			options: OPTIONS,
			value: 'red',
		} as never);
		expect(constraint?.validity.valid).toBe(true);
		expect(form.checkValidity()).toBe(true);
	});

	it('has none when not required', () => {
		const { constraint } = render(Select, {
			label: 'Color',
			name: 'color',
			options: OPTIONS,
		} as never);
		expect(constraint).toBeNull();
	});
});

describe('a required chips Input', () => {
	it('carries the constraint until it holds a chip', () => {
		const empty = render(Input, {
			label: 'Tags',
			name: 'tags',
			multiple: true,
			required: true,
		} as never);
		expect(empty.constraint?.validity.valueMissing).toBe(true);
		teardown?.();
		document.body.innerHTML = '';
		const filled = render(Input, {
			label: 'Tags',
			name: 'tags',
			multiple: true,
			required: true,
			value: ['alpha'],
		} as never);
		expect(filled.constraint?.validity.valid).toBe(true);
	});
});

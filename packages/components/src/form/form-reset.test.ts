// @vitest-environment happy-dom

/**
 * A native reset of a plain `<form>` puts each control back where it started,
 * as it does a native control, and the native inputs back in step with what
 * the control shows. (The controls ignored it: the browser reset their inputs
 * while they kept showing the old state, so the form submitted something else
 * than it showed.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import Checkbox from './Checkbox.svelte';
import Toggle from './Toggle.svelte';
import Radio from './Radio.svelte';
import RadioGroupHarness from './RadioGroupHarness.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(component: Component<never>, props: Record<string, unknown>) {
	const form = document.createElement('form');
	document.body.appendChild(form);
	const root = form.appendChild(document.createElement('div'));
	const instance = mount(component as Component<Record<string, unknown>>, {
		target: root,
		props,
	});
	teardown = () => unmount(instance);
	flushSync();
	return form;
}

async function reset(form: HTMLFormElement) {
	form.reset();
	await new Promise((resolve) => setTimeout(resolve, 5));
	flushSync();
}

describe('native form reset', () => {
	it('puts a Checkbox back to its starting state', async () => {
		const form = render(Checkbox as Component<never>, {
			name: 'agree',
			label: 'Agree',
			checked: false,
		});
		form.querySelector<HTMLElement>('.checkbox')!.click();
		flushSync();
		expect(new FormData(form).has('agree')).toBe(true);
		await reset(form);
		expect(new FormData(form).has('agree')).toBe(false);
		expect(form.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe(
			'false',
		);
	});

	it('puts a Checkbox that started checked back to checked', async () => {
		const form = render(Checkbox as Component<never>, {
			name: 'agree',
			label: 'Agree',
			checked: true,
		});
		form.querySelector<HTMLElement>('.checkbox')!.click();
		flushSync();
		expect(new FormData(form).has('agree')).toBe(false);
		await reset(form);
		expect(new FormData(form).has('agree')).toBe(true);
		expect(form.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe(
			'true',
		);
	});

	it('puts a Toggle back to its starting state', async () => {
		const form = render(Toggle as Component<never>, {
			name: 'alerts',
			label: 'Alerts',
			checked: true,
		});
		const input = form.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
		input.click();
		flushSync();
		expect(new FormData(form).get('alerts')).toBeNull();
		await reset(form);
		expect(input.checked).toBe(true);
		expect(new FormData(form).get('alerts')).toBe('on');
		expect(form.querySelector('.toggle')!.classList.contains('checked')).toBe(true);
	});

	it('puts a RadioGroup back to its starting choice', async () => {
		const form = render(RadioGroupHarness as Component<never>, { value: 'b' });
		const radios = form.querySelectorAll<HTMLElement>('[role="radio"]');
		radios[2].click();
		flushSync();
		expect(new FormData(form).get('choice')).toBe('c');
		await reset(form);
		expect(new FormData(form).get('choice')).toBe('b');
		expect(radios[1].getAttribute('aria-checked')).toBe('true');
		expect(radios[2].getAttribute('aria-checked')).toBe('false');
	});

	it('puts a lone Radio back to unchecked', async () => {
		const form = render(Radio as Component<never>, {
			name: 'only',
			value: 'yes',
			label: 'Yes',
		});
		form.querySelector<HTMLElement>('[role="radio"]')!.click();
		flushSync();
		expect(new FormData(form).get('only')).toBe('yes');
		await reset(form);
		expect(new FormData(form).get('only')).toBeNull();
		expect(form.querySelector('[role="radio"]')!.getAttribute('aria-checked')).toBe(
			'false',
		);
	});
});

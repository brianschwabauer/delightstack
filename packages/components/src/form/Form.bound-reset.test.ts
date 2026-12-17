// @vitest-environment happy-dom

/**
 * `<Form>` cancels the native reset and resets its own `data`, and the controls
 * only reset on a reset nobody cancelled: a control bound to the app's own
 * state (`bind:value`, `bind:checked`) kept showing what the user typed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './FormBoundReset.test.svelte';

let component:
	| { read: () => { email: string; agree: boolean; data: unknown } }
	| undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

function render(props: { reset_on_submit?: boolean } = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	const mounted = mount(Harness, { target, props });
	component = mounted;
	const api = {
		email: () => mounted.read().email,
		agree: () => mounted.read().agree,
		data: () => mounted.read().data,
	};
	flushSync();
	const [email, city] = Array.from(
		target.querySelectorAll<HTMLInputElement>(
			'input:not([type="checkbox"]):not([type="hidden"])',
		),
	);
	const type = (input: HTMLInputElement, text: string) => {
		input.value = text;
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
	};
	const check = () => {
		target
			.querySelector<HTMLElement>('[role="checkbox"], input[type="checkbox"]')!
			.click();
		flushSync();
	};
	return { api, target, email, city, type, check };
}

describe('Form reset', () => {
	it('puts controls bound to their own state back', async () => {
		const { api, target, email, city, type, check } = render();
		type(email, 'x@y.z');
		type(city, 'Rome');
		check();
		expect(api.agree()).toBe(true);

		target.querySelector<HTMLButtonElement>('button[type="reset"]')!.click();
		await nextTask();
		flushSync();

		expect(api.email()).toBe('a@b.co');
		expect(email.value).toBe('a@b.co');
		expect(api.agree()).toBe(false);
		expect(city.value).toBe('Paris');
		expect(api.data()).toEqual({ city: 'Paris' });
	});

	it('puts them back on reset_on_submit too', async () => {
		const { api, target, email, type } = render({ reset_on_submit: true });
		type(email, 'x@y.z');
		target.querySelector('form')!.requestSubmit();
		for (let i = 0; i < 5; i++) await nextTask();
		flushSync();
		expect(api.email()).toBe('a@b.co');
		expect(email.value).toBe('a@b.co');
	});
});

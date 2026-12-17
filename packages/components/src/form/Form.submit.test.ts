// @vitest-environment happy-dom

/**
 * A second submit while the first one is still validating against an async
 * schema (a double click, Enter twice) is ignored: the form validates and
 * submits once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Form from './Form.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

describe('Form submit', () => {
	it('submits once when submitted twice while an async schema runs', async () => {
		let finish_validation: (() => void) | undefined;
		const validate = vi.fn(
			() =>
				new Promise<{ value: unknown }>((resolve) => {
					finish_validation = () => resolve({ value: {} });
				}),
		);
		const schema = { '~standard': { version: 1 as const, vendor: 'test', validate } };
		const onsubmit = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(Form, { target, props: { schema, onsubmit } });
		teardown = () => unmount(instance);
		flushSync();

		const form = target.querySelector('form')!;
		form.requestSubmit();
		form.requestSubmit();
		await Promise.resolve();
		finish_validation?.();
		await vi.waitFor(() => expect(onsubmit).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(validate).toHaveBeenCalledTimes(1);
		expect(onsubmit).toHaveBeenCalledTimes(1);

		// The form takes a new submit once the first one is done
		form.requestSubmit();
		await Promise.resolve();
		finish_validation?.();
		await vi.waitFor(() => expect(onsubmit).toHaveBeenCalledTimes(2));
	});
});

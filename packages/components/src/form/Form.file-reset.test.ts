// @vitest-environment happy-dom

/**
 * The form's snapshot of its starting data keeps a File as the same File.
 * `structuredClone` and `$state.snapshot` both make a new File, which the dirty
 * check (Files by identity) never matches, so the form read dirty on mount and
 * after every reset. `structuredClone` also threw on a function in the data.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './FormFileReset.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

function mountHarness(props: { attachment: File; extra?: Record<string, unknown> }) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Harness, { target, props });
	teardown = () => unmount(component);
	flushSync();
	return { component, target, output: target.querySelector('output')! };
}

describe('Form with a File in its data', () => {
	it('is clean on mount, dirty for another File, and clean again after a reset', async () => {
		const original = new File(['hello'], 'hello.txt', { type: 'text/plain' });
		const { component, target, output } = mountHarness({ attachment: original });
		expect(output.dataset.dirty).toBe('false');

		component.setAttachment(new File(['other'], 'other.txt', { type: 'text/plain' }));
		flushSync();
		expect(output.dataset.dirty).toBe('true');

		target.querySelector<HTMLButtonElement>('button[type="reset"]')!.click();
		await nextTask();
		flushSync();

		expect(component.read()).toBe(original);
		expect(output.dataset.dirty).toBe('false');
	});

	it('does not throw on a function in the data, on mount or on reset', async () => {
		const onpick = () => {};
		const original = new File(['hello'], 'hello.txt');
		const { target, output } = mountHarness({ attachment: original, extra: { onpick } });
		expect(output.dataset.dirty).toBe('false');

		target.querySelector<HTMLButtonElement>('button[type="reset"]')!.click();
		await nextTask();
		flushSync();
		expect(output.dataset.dirty).toBe('false');
	});
});

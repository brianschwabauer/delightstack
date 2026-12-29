// @vitest-environment happy-dom

/**
 * The form's snapshot of its starting data keeps Dates as Dates. It used to go
 * through JSON, so a reset put an ISO string where the Date was (a DatePicker
 * then showed nothing), and a Date compared equal to its own string.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './FormDateReset.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

describe('Form reset with a Date', () => {
	it('puts the Date back and tracks a changed time as dirty', async () => {
		const due = new Date('2026-03-14T09:30:00Z');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const component = mount(Harness, { target, props: { due } });
		teardown = () => unmount(component);
		flushSync();
		const output = target.querySelector('output')!;
		expect(output.dataset.dirty).toBe('false');

		component.setDue(new Date('2026-03-15T09:30:00Z'));
		flushSync();
		expect(output.dataset.dirty).toBe('true');

		target.querySelector<HTMLButtonElement>('button[type="reset"]')!.click();
		await nextTask();
		flushSync();

		const restored = component.read();
		expect(restored).toBeInstanceOf(Date);
		expect((restored as Date).getTime()).toBe(due.getTime());
		expect(output.dataset.dirty).toBe('false');
	});
});

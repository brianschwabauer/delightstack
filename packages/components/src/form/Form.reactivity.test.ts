// @vitest-environment happy-dom

/**
 * The form's data is reactive whether or not the app passes state: a field
 * write shows up in the fields that read it and in the dirty state, with no
 * `data` at all or with a plain object.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FormHarness from './FormHarness.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(FormHarness, { target, props });
	teardown = () => unmount(instance);
	flushSync();
	return target;
}

describe('Form data', () => {
	for (const [label, props] of [
		['without data', {}],
		['with a plain data object', { data: { email: '' } }],
	] as const) {
		it(`tracks a field write ${label}`, () => {
			const target = render({ ...props });
			const output = target.querySelector('output')!;
			expect(output.dataset.dirty).toBe('false');
			target.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
			flushSync();
			expect(output.textContent).toBe('a@b.co');
			expect(output.dataset.dirty).toBe('true');
		});
	}

	it('submits the current data', async () => {
		const onsubmit = vi.fn();
		const target = render({ onsubmit });
		target.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
		flushSync();
		target.querySelector('form')!.requestSubmit();
		await vi.waitFor(() => expect(onsubmit).toHaveBeenCalled());
		expect(onsubmit.mock.calls[0][0].data).toEqual({ email: 'a@b.co' });
	});

	it('shows it is submitting while onsubmit runs', async () => {
		let finish = () => {};
		const onsubmit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		const target = render({ onsubmit });
		target.querySelector('form')!.requestSubmit();
		await vi.waitFor(() => expect(onsubmit).toHaveBeenCalled());
		flushSync();
		expect(target.querySelector('output')!.dataset.submitting).toBe('true');
		finish();
		await vi.waitFor(() => {
			flushSync();
			expect(target.querySelector('output')!.dataset.submitting).toBe('false');
		});
	});
});

describe('Form validation', () => {
	it("reports native constraints as the form's own errors, not the browser popup", async () => {
		const onsubmit = vi.fn();
		const onerror = vi.fn();
		const target = render({ onsubmit, onerror, with_required: true });
		const form = target.querySelector('form')!;
		expect(form.noValidate).toBe(true);
		form.requestSubmit();
		await vi.waitFor(() => expect(onerror).toHaveBeenCalled());
		// happy-dom words no validationMessage; a browser does
		const message =
			target.querySelector<HTMLInputElement>('input[name="title"]')!.validationMessage;
		expect(onerror).toHaveBeenCalledWith({ errors: { title: message } });
		expect(onsubmit).not.toHaveBeenCalled();
	});
});

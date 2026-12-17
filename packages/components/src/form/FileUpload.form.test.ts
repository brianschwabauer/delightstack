// @vitest-environment happy-dom

/**
 * FileUpload in a plain `<form>`: the native input holds every file in the
 * list, so the form submits them (it was emptied after each pick, and the form
 * posted none), and a native reset empties the list too.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FileUpload from './FileUpload.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const form = document.createElement('form');
	document.body.appendChild(form);
	// Mounted inside the form, as in an app (a form as the mount target ran delegated handlers twice)
	const root = form.appendChild(document.createElement('div'));
	const component = mount(FileUpload, { target: root, props });
	teardown = () => unmount(component);
	flushSync();
	const input = form.querySelector<HTMLInputElement>('input[type="file"]')!;
	return { form, input };
}

/** Picks `files` in the native picker, which replaces what the input held. */
function pick(input: HTMLInputElement, files: File[]) {
	const transfer = new DataTransfer();
	for (const file of files) transfer.items.add(file);
	input.files = transfer.files;
	input.dispatchEvent(new Event('change', { bubbles: true }));
	flushSync();
}

const names = (input: HTMLInputElement) =>
	Array.from(input.files ?? []).map((f) => f.name);

describe('FileUpload in a native form', () => {
	it('keeps every picked file on the input', () => {
		const { input } = render({ name: 'docs', multiple: true });
		pick(input, [new File(['a'], 'a.txt')]);
		expect(names(input)).toEqual(['a.txt']);
		pick(input, [new File(['b'], 'b.txt')]);
		expect(names(input)).toEqual(['a.txt', 'b.txt']);
	});

	it('skips a file it already holds when it is picked again', () => {
		const { input } = render({ name: 'docs', multiple: true });
		const a = new File(['a'], 'a.txt', { lastModified: 1 });
		pick(input, [a]);
		pick(input, [
			new File(['a'], 'a.txt', { lastModified: 1 }),
			new File(['b'], 'b.txt'),
		]);
		expect(names(input)).toEqual(['a.txt', 'b.txt']);
	});

	it('keeps the list on the input when a pick is turned away', () => {
		const { input } = render({ name: 'docs', multiple: true, accept: '.txt' });
		pick(input, [new File(['a'], 'a.txt')]);
		pick(input, [new File(['b'], 'b.png', { type: 'image/png' })]);
		expect(names(input)).toEqual(['a.txt']);
	});

	it('drops a removed file from the input', async () => {
		const { form, input } = render({ name: 'docs', multiple: true });
		pick(input, [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')]);
		form.querySelector<HTMLButtonElement>('.remove-button')!.click();
		flushSync();
		await Promise.resolve();
		flushSync();
		expect(names(input)).toEqual(['b.txt']);
	});

	it('empties the list on a native reset', async () => {
		const { form, input } = render({ name: 'docs', multiple: true });
		pick(input, [new File(['a'], 'a.txt')]);
		expect(form.querySelectorAll('.file-list .remove-button')).toHaveLength(1);
		form.reset();
		await new Promise((resolve) => setTimeout(resolve, 5));
		flushSync();
		expect(form.querySelectorAll('.file-list .remove-button')).toHaveLength(0);
		expect(names(input)).toEqual([]);
	});
});

// @vitest-environment happy-dom

/**
 * A file that fails validation is explained once: below the upload area when nobody
 * else handles it, and only through `onerror` when the app passes a handler (which may
 * show it as a toast).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FileUpload from './FileUpload.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function pickWrongType(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(FileUpload, { target, props: { accept: '.pdf', ...props } });
	teardown = () => unmount(component);
	flushSync();

	const input = target.querySelector<HTMLInputElement>('input[type="file"]')!;
	const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
	// Writable, as in a browser: the component puts its list back on the input
	Object.defineProperty(input, 'files', {
		configurable: true,
		writable: true,
		value: [file],
	});
	input.dispatchEvent(new Event('change', { bubbles: true }));
	flushSync();
	return target;
}

describe('FileUpload rejection message', () => {
	it('shows the reason when there is no onerror handler', () => {
		const target = pickWrongType({});
		expect(target.querySelector('.error-message')?.textContent).toContain('not accepted');
	});

	it('leaves the reason to the onerror handler when one is passed', () => {
		const onerror = vi.fn();
		const target = pickWrongType({ onerror });
		expect(onerror).toHaveBeenCalledOnce();
		expect(onerror.mock.calls[0][0].error).toContain('not accepted');
		expect(target.querySelector('.error-message')).toBeNull();
	});

	it('still shows an error prop alongside an onerror handler', () => {
		const target = pickWrongType({ onerror: () => {}, error: 'Upload failed' });
		expect(target.querySelector('.error-message')?.textContent).toBe('Upload failed');
	});
});

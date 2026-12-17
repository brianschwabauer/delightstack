// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Code from './Code.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

function render() {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Code, { target, props: { code: 'let a = 1;', language: 'js' } });
	flushSync();
	return target.querySelector<HTMLButtonElement>('.header button')!;
}

describe('Code copy', () => {
	it('copies the code', async () => {
		const writeText = vi.fn(() => Promise.resolve());
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		render().click();
		await Promise.resolve();
		expect(writeText).toHaveBeenCalledWith('let a = 1;');
	});

	// A page over plain http has no Clipboard API, and the button threw.
	it('does not throw without a Clipboard API', () => {
		vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
		const button = render();
		const errors: unknown[] = [];
		const onError = (e: ErrorEvent) => errors.push(e.error);
		window.addEventListener('error', onError);
		try {
			button.click();
			flushSync();
		} finally {
			window.removeEventListener('error', onError);
		}
		expect(errors).toEqual([]);
		expect(button.getAttribute('aria-label')).toBe("Couldn't copy");
	});

	it('says so when the copy is denied', async () => {
		vi.useFakeTimers();
		const writeText = vi.fn(() => Promise.reject(new Error('denied')));
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		const button = render();
		button.click();
		await vi.waitFor(() => {
			flushSync();
			expect(button.getAttribute('aria-label')).toBe("Couldn't copy");
		});
		expect(button.classList.contains('failed')).toBe(true);
		vi.advanceTimersByTime(2000);
		flushSync();
		expect(button.getAttribute('aria-label')).toBe('Copy code');
		vi.useRealTimers();
	});
});

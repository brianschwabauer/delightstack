// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { lockBodyScroll } from './scroll-lock.helper.js';

afterEach(() => {
	document.body.style.overflow = '';
});

describe('lockBodyScroll', () => {
	it('keeps the page locked while any holder remains, released in any order', () => {
		document.body.style.overflow = 'auto';
		const release_a = lockBodyScroll();
		const release_b = lockBodyScroll();
		expect(document.body.style.overflow).toBe('hidden');
		// The swap order that broke: the first holder lets go while the second is open
		release_a();
		expect(document.body.style.overflow).toBe('hidden');
		release_b();
		expect(document.body.style.overflow).toBe('auto');
	});

	it('ignores a second call to the same release', () => {
		const release_a = lockBodyScroll();
		const release_b = lockBodyScroll();
		release_a();
		release_a();
		expect(document.body.style.overflow).toBe('hidden');
		release_b();
		expect(document.body.style.overflow).toBe('');
	});
});

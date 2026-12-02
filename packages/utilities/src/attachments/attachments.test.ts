// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fitText } from './fit-text.attachment.svelte.js';
import { mutationObserver } from './mutation-observer.attachment.svelte.js';
import { ripple } from './ripple.attachment.svelte.js';
import { truncateText } from './truncate-text.attachment.svelte.js';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

/** Resolves after pending MutationObserver callbacks have run */
const flushMutations = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('mutationObserver', () => {
	it('observes children, attributes and text by default', async () => {
		const el = document.createElement('div');
		document.body.appendChild(el);
		const onmutate = vi.fn();
		const cleanup = mutationObserver({ onmutate })(el);
		el.appendChild(document.createElement('span'));
		el.setAttribute('data-x', '1');
		await flushMutations();
		expect(onmutate).toHaveBeenCalled();
		const types = onmutate.mock.calls.flatMap(([records]) =>
			(records as MutationRecord[]).map((record) => record.type),
		);
		expect(types).toContain('childList');
		expect(types).toContain('attributes');
		cleanup?.();
	});

	it('uses the options the caller passes', async () => {
		const el = document.createElement('div');
		document.body.appendChild(el);
		const onmutate = vi.fn();
		const cleanup = mutationObserver({ onmutate, options: { attributes: true } })(el);
		el.appendChild(document.createElement('span'));
		await flushMutations();
		expect(onmutate).not.toHaveBeenCalled();
		el.setAttribute('data-x', '1');
		await flushMutations();
		expect(onmutate).toHaveBeenCalledTimes(1);
		cleanup?.();
	});

	it('debounces into one call with every record', async () => {
		const el = document.createElement('div');
		document.body.appendChild(el);
		const onmutate = vi.fn();
		const cleanup = mutationObserver({ onmutate, debounce: 30 })(el);
		el.appendChild(document.createElement('span'));
		await flushMutations();
		el.appendChild(document.createElement('span'));
		await flushMutations();
		expect(onmutate).not.toHaveBeenCalled();
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(onmutate).toHaveBeenCalledTimes(1);
		expect((onmutate.mock.calls[0][0] as MutationRecord[]).length).toBe(2);
		cleanup?.();
	});

	it('does not fire a pending debounced call after cleanup', async () => {
		const el = document.createElement('div');
		document.body.appendChild(el);
		const onmutate = vi.fn();
		const cleanup = mutationObserver({ onmutate, debounce: 30 })(el);
		el.appendChild(document.createElement('span'));
		await flushMutations();
		cleanup?.();
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(onmutate).not.toHaveBeenCalled();
	});
});

describe('ripple', () => {
	// happy-dom has no Web Animations API; the ripple only reads the list
	const had_get_animations = 'getAnimations' in Element.prototype;
	beforeAll(() => {
		if (!had_get_animations) {
			Object.defineProperty(Element.prototype, 'getAnimations', {
				value: () => [],
				configurable: true,
			});
		}
	});
	afterAll(() => {
		if (!had_get_animations) Reflect.deleteProperty(Element.prototype, 'getAnimations');
	});

	for (const key of ['Enter', ' ']) {
		it(`starts a ripple for the ${JSON.stringify(key)} key`, () => {
			const el = document.createElement('button');
			document.body.appendChild(el);
			const cleanup = ripple()(el);
			el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
			expect(el.querySelector('.ripple')).not.toBeNull();
			cleanup?.();
		});
	}

	it('ignores other keys', () => {
		const el = document.createElement('button');
		document.body.appendChild(el);
		const cleanup = ripple()(el);
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
		expect(el.querySelector('.ripple')).toBeNull();
		cleanup?.();
	});
});

describe('fitText', () => {
	it('arms fresh observers when the attachment runs again after cleanup', () => {
		const observe = vi.spyOn(MutationObserver.prototype, 'observe');
		const el = document.createElement('div');
		el.textContent = 'Fit me';
		document.body.appendChild(el);
		const attachment = fitText({ disableBalance: true });
		const cleanup = attachment(el);
		expect(observe).toHaveBeenCalledTimes(1);
		cleanup?.();
		const cleanupAgain = attachment(el);
		expect(observe).toHaveBeenCalledTimes(2);
		cleanupAgain?.();
	});
});

describe('truncateText', () => {
	function setup(html: string) {
		const parent = document.createElement('div');
		const el = document.createElement('span');
		el.innerHTML = html;
		parent.appendChild(el);
		document.body.appendChild(parent);
		return el;
	}

	it('truncates text without splitting HTML entities', () => {
		const el = setup('Tom &amp; Jerry &amp; friends');
		const cleanup = truncateText({ limit: 6, location: 'end' })(el);
		expect(el.textContent).toBe('Tom & ...');
		expect(el.innerHTML).not.toMatch(/&am(?!p;)/);
		cleanup?.();
	});

	it('puts plain text, not markup, in the aria-label', () => {
		const el = setup('A <b>bold</b> &amp; brave name');
		const cleanup = truncateText({ limit: 4, location: 'start' })(el);
		expect(el.getAttribute('aria-label')).toBe('A bold & brave name');
		cleanup?.();
	});

	it('keeps an existing aria-label', () => {
		const el = setup('Some long text');
		el.setAttribute('aria-label', 'Custom');
		const cleanup = truncateText({ limit: 4 })(el);
		expect(el.getAttribute('aria-label')).toBe('Custom');
		cleanup?.();
	});
});

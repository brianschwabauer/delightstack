// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fitText } from './fit-text.attachment.svelte.js';
import { mutationObserver } from './mutation-observer.attachment.svelte.js';
import { onDragDropFile } from './on-drag-drop-file.attachment.svelte.js';
import { onFocusWithin } from './on-focus-within.attachment.svelte.js';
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

	// happy-dom never fires transitionend, like a browser under
	// prefers-reduced-motion, where every transition lasts 0s
	it('removes the ripple after its fade even when transitionend never fires', () => {
		vi.useFakeTimers();
		const el = document.createElement('button');
		document.body.appendChild(el);
		const cleanup = ripple()(el);
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		expect(el.querySelector('.ripple')).not.toBeNull();
		// The keyboard ripple is centered: a 0.5s fade
		vi.advanceTimersByTime(700);
		expect(el.querySelector('.ripple')).toBeNull();
		cleanup?.();
	});

	it('removes a pointer ripple after release even when transitionend never fires', () => {
		vi.useFakeTimers();
		const el = document.createElement('button');
		document.body.appendChild(el);
		const cleanup = ripple()(el);
		el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
		expect(el.querySelector('.ripple')).not.toBeNull();
		vi.advanceTimersByTime(5000);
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
		expect(el.getAttribute('aria-label')).toBe('Custom');
	});

	it('leaves text within the limit whole', () => {
		for (const location of ['start', 'middle', 'end'] as const) {
			const el = setup('Short');
			const cleanup = truncateText({ limit: 10, location })(el);
			expect(el.textContent).toBe('Short');
			cleanup?.();
		}
	});

	it('shows exactly `limit` characters in the middle, odd or even', () => {
		const el = setup('abcdefghij');
		let cleanup = truncateText({ limit: 5 })(el);
		expect(el.textContent).toBe('abc...ij');
		cleanup?.();
		cleanup = truncateText({ limit: 1 })(el);
		expect(el.textContent).toBe('a...');
		cleanup?.();
	});

	it('starts again from the full text when it runs with new options', () => {
		const el = setup('A rather long file name.pdf');
		const cleanup = truncateText({ limit: 6, location: 'end' })(el);
		expect(el.textContent).toBe('A rath...');
		cleanup?.();
		expect(el.textContent).toBe('A rather long file name.pdf');
		expect(el.hasAttribute('aria-label')).toBe(false);
		const again = truncateText({ limit: 12, location: 'end' })(el);
		expect(el.textContent).toBe('A rather lon...');
		expect(el.getAttribute('aria-label')).toBe('A rather long file name.pdf');
		again?.();
	});

	// Svelte keeps the text node it rendered and writes the app's next text to
	// it, as here: replaced by the cut, that node was off the page and the new
	// text never showed.
	it('shows the text the app writes to its text node as the new full text', async () => {
		const el = setup('');
		const text = document.createTextNode('A rather long file name.pdf');
		el.append(text);
		const cleanup = truncateText({ limit: 6, location: 'end' })(el);
		expect(el.textContent).toBe('A rath...');
		expect(el.firstChild).toBe(text);
		text.nodeValue = 'Quarterly report.xlsx';
		await flushMutations();
		expect(el.textContent).toBe('Quarte...');
		expect(el.getAttribute('aria-label')).toBe('Quarterly report.xlsx');
		cleanup?.();
		expect(el.textContent).toBe('Quarterly report.xlsx');
	});

	it('takes text the app puts in place of its own as the new full text', async () => {
		const el = setup('A rather long file name.pdf');
		const cleanup = truncateText({ limit: 6, location: 'end' })(el);
		el.textContent = 'Quarterly report.xlsx';
		await flushMutations();
		expect(el.textContent).toBe('Quarte...');
		expect(el.getAttribute('aria-label')).toBe('Quarterly report.xlsx');
		cleanup?.();
		expect(el.textContent).toBe('Quarterly report.xlsx');
	});
});

describe('onFocusWithin', () => {
	function setup() {
		const el = document.createElement('div');
		const input = document.createElement('input');
		el.appendChild(input);
		document.body.appendChild(el);
		return { el, input };
	}

	it('reports focus moving in and out of the element', () => {
		vi.useFakeTimers();
		const { el, input } = setup();
		const onfocuswithin = vi.fn();
		const cleanup = onFocusWithin({ onfocuswithin })(el);
		input.focus();
		vi.advanceTimersByTime(50);
		expect(el.classList.contains('focus-within')).toBe(true);
		expect(onfocuswithin).toHaveBeenLastCalledWith(true);
		input.blur();
		vi.advanceTimersByTime(50);
		expect(el.classList.contains('focus-within')).toBe(false);
		expect(onfocuswithin).toHaveBeenLastCalledWith(false);
		cleanup?.();
	});

	it('runs no pending check after cleanup', () => {
		vi.useFakeTimers();
		const { el, input } = setup();
		const onfocuswithin = vi.fn();
		const cleanup = onFocusWithin({ onfocuswithin })(el);
		input.focus();
		cleanup?.();
		vi.advanceTimersByTime(50);
		expect(onfocuswithin).not.toHaveBeenCalled();
	});
});

describe('onDragDropFile', () => {
	// happy-dom has no Web Animations API; the drop indicator only starts one
	const had_animate = 'animate' in Element.prototype;
	beforeAll(() => {
		if (!had_animate) {
			Object.defineProperty(Element.prototype, 'animate', {
				value: () => ({}),
				configurable: true,
			});
		}
	});
	afterAll(() => {
		if (!had_animate) Reflect.deleteProperty(Element.prototype, 'animate');
	});

	it('keeps the files that follow a dropped folder', async () => {
		const el = document.createElement('div');
		el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 200);
		document.body.appendChild(el);
		const onDrop = vi.fn();
		const cleanup = onDragDropFile({ onDrop, fileTypes: ['*'] })(el);

		// As in a browser, the drag data reads as null once the drop event has returned
		let dispatching = false;
		const inside = new File(['a'], 'inside.txt', { type: 'text/plain' });
		const loose = new File(['b'], 'loose.txt', { type: 'text/plain' });
		const inside_entry = {
			isFile: true,
			isDirectory: false,
			file: (done: (file: File) => void) => done(inside),
		};
		let read = false;
		const folder_entry = {
			isFile: false,
			isDirectory: true,
			createReader: () => ({
				readEntries: (done: (entries: unknown[]) => void) =>
					setTimeout(() => done(read ? [] : ((read = true), [inside_entry]))),
			}),
		};
		const item = (entry: unknown, file: File | null, type = '') => ({
			kind: 'file',
			type,
			webkitGetAsEntry: () => (dispatching ? entry : null),
			getAsFile: () => (dispatching ? file : null),
		});
		const link = {
			kind: 'string',
			type: 'text/uri-list',
			webkitGetAsEntry: () => null,
			getAsFile: () => null,
		};
		const data_transfer = {
			types: ['Files'],
			items: [
				item(folder_entry, null),
				item({ isFile: true, isDirectory: false }, loose, 'text/plain'),
				link,
			],
			files: [],
			dropEffect: 'none',
			setDragImage: () => {},
		};
		const fire = (type: string) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'dataTransfer', { value: data_transfer });
			dispatching = true;
			el.dispatchEvent(event);
			dispatching = false;
		};
		fire('dragenter');
		fire('drop');
		await vi.waitFor(() => expect(onDrop).toHaveBeenCalled());
		expect(onDrop.mock.calls[0][0]).toEqual([inside, loose]);
		cleanup?.();
	});
});

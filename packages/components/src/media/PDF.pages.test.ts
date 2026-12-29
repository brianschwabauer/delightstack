// @vitest-environment happy-dom

/**
 * Every page that scrolled into view kept its canvas, several MB each, so a
 * long document held gigabytes and iOS Safari blanked the tab. Only the pages
 * near the visible ones keep a canvas now.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

const TOTAL_PAGES = 20;

const fake_page = {
	getViewport: ({ scale }: { scale: number }) => ({
		width: 100 * scale,
		height: 130 * scale,
		transform: [1, 0, 0, 1, 0, 0],
	}),
	render: () => ({ promise: Promise.resolve() }),
	getTextContent: () =>
		Promise.resolve({ items: [{ str: 'text', transform: [1, 0, 0, 1, 0, 0] }] }),
};

vi.mock('pdfjs-dist', () => ({
	version: '6.5.438',
	GlobalWorkerOptions: { workerSrc: 'worker.js' },
	getDocument: () => ({
		promise: Promise.resolve({
			numPages: TOTAL_PAGES,
			getPage: () => Promise.resolve(fake_page),
		}),
		destroy: async () => {},
	}),
}));

type ObserverCallback = (entries: { target: Element; isIntersecting: boolean }[]) => void;
let observer_callback: ObserverCallback | undefined;

class FakeIntersectionObserver {
	constructor(callback: ObserverCallback) {
		observer_callback = callback;
	}
	observe() {}
	unobserve() {}
	disconnect() {}
}

const { default: PDF, keptPageRange } = await import('./PDF.svelte');

describe('keptPageRange', () => {
	it('keeps three pages on each side of the visible ones', () => {
		expect(keptPageRange(10, 12, 300)).toEqual({ first: 7, last: 15 });
	});

	it('stops at the first and last page', () => {
		expect(keptPageRange(1, 2, 300)).toEqual({ first: 1, last: 5 });
		expect(keptPageRange(299, 300, 300)).toEqual({ first: 296, last: 300 });
		expect(keptPageRange(1, 1, 2)).toEqual({ first: 1, last: 2 });
	});
});

describe('PDF page canvases', () => {
	let component: ReturnType<typeof mount> | undefined;

	beforeEach(() => {
		vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
		// happy-dom has no canvas backend; pdf.js is faked, so any context will do
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
			{} as CanvasRenderingContext2D,
		);
	});

	afterEach(() => {
		if (component) unmount(component);
		component = undefined;
		observer_callback = undefined;
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		document.body.innerHTML = '';
	});

	function pageElement(page_num: number) {
		const el = document.querySelector<HTMLDivElement>(
			`.pdf-page[data-page="${page_num}"]`,
		);
		if (!el) throw new Error(`no page ${page_num}`);
		return el;
	}

	function drawnPages() {
		return Array.from(document.querySelectorAll<HTMLDivElement>('.pdf-page'))
			.filter((el) => el.querySelector('canvas'))
			.map((el) => Number(el.dataset.page));
	}

	function show(visible: number[], hidden: number[] = []) {
		observer_callback?.([
			...hidden.map((n) => ({ target: pageElement(n), isIntersecting: false })),
			...visible.map((n) => ({ target: pageElement(n), isIntersecting: true })),
		]);
	}

	it('frees a far page and draws it again when it comes back', async () => {
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(PDF, { target, props: { src: 'doc.pdf', searchable: false } });

		await vi.waitFor(() => expect(observer_callback).toBeDefined());
		// happy-dom has no layout, so the fit-to-width zoom draws every page once
		await vi.waitFor(() => expect(drawnPages()).toHaveLength(TOTAL_PAGES));

		show([1]);
		await vi.waitFor(() => expect(drawnPages()).toEqual([1, 2, 3, 4]));
		const first_canvas = pageElement(1).querySelector('canvas');

		show([10], [1]);
		// Page 10 and its neighbors are drawn; 7, 8, 12 and 13 were freed by the
		// previous step and are only drawn once they are visible or next to it
		await vi.waitFor(() => expect(drawnPages()).toEqual([9, 10, 11]));
		expect(first_canvas?.width).toBe(0);
		expect(first_canvas?.height).toBe(0);
		expect(pageElement(1).querySelector('.pdf-text-layer')).toBeNull();
		// The placeholder is back, and the slot keeps its size
		expect(pageElement(1).querySelector('.placeholder')).not.toBeNull();
		expect(pageElement(1).style.width).not.toBe('');

		show([1], [10]);
		await vi.waitFor(() => expect(pageElement(1).querySelector('canvas')).not.toBeNull());
		await tick();
		expect(pageElement(1).querySelector('canvas')).not.toBe(first_canvas);
		expect(drawnPages()).toEqual([1, 2]);
	});
});

import type { Attachment } from 'svelte/attachments';

export interface TruncateTextOptions {
	/** The number of characters to limit the text to. If not provided, it will truncate based on container size */
	limit?: number;

	/** Where the truncation should take place in the string. @default 'middle' */
	location?: 'start' | 'middle' | 'end';
}

/**
 * Truncates the text in an element so it fits without wrapping.
 * Works on the element's text content: any markup inside it is replaced by plain text.
 */
export function truncateText(
	options?: Partial<TruncateTextOptions> | undefined,
): Attachment<HTMLElement> {
	return (el: HTMLElement) => {
		const parent = el.parentElement;
		if (!parent) return;
		// Slicing text (not innerHTML) so a cut can never land inside a tag or an
		// entity like `&amp;`, and so the aria-label gets plain text, not markup.
		let originalText = el.textContent ?? '';
		const labelled_by_us = el.getAttribute('aria-label') === null;
		if (labelled_by_us) el.setAttribute('aria-label', originalText);
		/**
		 * Puts text in the element. A lone text node keeps its identity and only
		 * its data changes: Svelte holds that node and writes the app's next text
		 * to it, so replacing it (as `textContent =` does) would leave the app
		 * writing to a node no longer on the page.
		 */
		function show(text: string) {
			const only = el.childNodes.length === 1 ? el.firstChild : null;
			if (only?.nodeType === Node.TEXT_NODE) (only as Text).data = text;
			else el.textContent = text;
		}
		const convertToNumber = (px: string) => {
			if (!px.length) return 0;
			return +px.slice(0, -2);
		};
		function truncate() {
			if (options?.limit) {
				const limit = options.limit;
				// Text within the limit is shown whole, with no ellipsis
				if (originalText.length <= limit) {
					show(originalText);
				} else if (options?.location === 'start') {
					show(`...${originalText.slice(-limit)}`);
				} else if (options?.location === 'end') {
					show(`${originalText.slice(0, limit)}...`);
				} else {
					// An odd limit gives the extra character to the start
					const head = Math.ceil(limit / 2);
					const tail = limit - head;
					const start = originalText.slice(0, head);
					// slice(-0) would be the whole text
					const end = tail ? originalText.slice(-tail) : '';
					show(`${start}...${end}`);
				}
				return;
			}
			if (!parent) return;
			const leftPad = convertToNumber(
				getComputedStyle(parent).getPropertyValue('padding-left'),
			);
			const rightPad = convertToNumber(
				getComputedStyle(parent).getPropertyValue('padding-right'),
			);
			const parentWidth = parent.offsetWidth - leftPad - rightPad;
			for (let i = 0; i < originalText.length; i++) {
				if (el.scrollWidth > parentWidth) {
					if (options?.location === 'start') {
						show(`...${originalText.slice(-originalText.length + i)}`);
					} else if (options?.location === 'end') {
						show(`${originalText.slice(0, originalText.length - i)}...`);
					} else {
						const start = originalText.slice(0, originalText.length / 2 - i);
						const end = originalText.slice(-(originalText.length / 2) + i);
						show(`${start}...${end}`);
					}
				} else {
					show(originalText);
				}
				if (el.scrollWidth <= parentWidth) break;
			}
		}

		// What truncate() left in the element, to tell its own writes from the app's
		let shown = '';
		function update() {
			truncate();
			shown = el.textContent ?? '';
		}

		update();
		const r = new ResizeObserver(update);
		r.observe(parent);
		// Text the app puts in the element later is the new full text. Without this
		// the next resize cut the old text and put it back over the new one.
		const m = new MutationObserver(() => {
			const text = el.textContent ?? '';
			if (text === shown) return;
			originalText = text;
			if (labelled_by_us) el.setAttribute('aria-label', text);
			update();
		});
		m.observe(el, { childList: true, characterData: true, subtree: true });
		return () => {
			r.disconnect();
			m.disconnect();
			// The full text goes back, so a run with new options starts from it
			// instead of reading the cut text as the original.
			show(originalText);
			if (labelled_by_us) el.removeAttribute('aria-label');
		};
	};
}

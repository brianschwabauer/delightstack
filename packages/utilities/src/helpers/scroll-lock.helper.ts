/**
 * Stops the page behind an overlay from scrolling, for as long as any overlay
 * holds a lock.
 *
 * Each overlay that saved `body.style.overflow` and put it back on close broke
 * when two overlapped: swapping one BottomSheet for another runs the new one's
 * lock before the old one's release, so the old one "restores" the page to
 * scrollable under the open sheet, and the new one later restores `hidden` with
 * nothing open. Holders are counted here instead: the first lock saves the
 * page's own value, and the last release puts it back.
 */

let holders = 0;
let page_overflow = '';

/** Locks page scrolling and returns the release. Calling the release again does nothing. */
export function lockBodyScroll(): () => void {
	if (typeof document === 'undefined') return () => {};
	if (holders === 0) {
		page_overflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
	}
	holders++;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		holders--;
		if (holders === 0) document.body.style.overflow = page_overflow;
	};
}

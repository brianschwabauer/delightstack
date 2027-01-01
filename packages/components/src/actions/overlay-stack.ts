/**
 * The open overlays (Modal, Alert, BottomSheet, CommandPalette), in the order they
 * opened, so one Escape press closes only the topmost one.
 *
 * Each overlay registers when it opens and releases its entry when it closes. Only the
 * top entry acts on Escape; Toast's Escape-to-dismiss waits until none are open.
 */

/** One open overlay's place in the stack */
export interface OverlayEntry {
	/** Whether this overlay is the most recently opened one still open */
	isTop(): boolean;
	/** Take this overlay off the stack. Safe to call more than once. */
	release(): void;
}

const stack: OverlayEntry[] = [];

/** When each open overlay opened, as a count of all overlays opened so far */
const opened_at = new WeakMap<OverlayEntry, number>();
let opened_so_far = 0;

/** Put a newly opened overlay on top of the stack */
export function registerOverlay(): OverlayEntry {
	const entry: OverlayEntry = {
		isTop: () => stack[stack.length - 1] === entry,
		release: () => {
			const index = stack.indexOf(entry);
			if (index !== -1) stack.splice(index, 1);
		},
	};
	stack.push(entry);
	opened_at.set(entry, ++opened_so_far);
	return entry;
}

/** Whether any overlay is open */
export function hasOpenOverlay() {
	return stack.length > 0;
}

/** How many overlays are open */
export function overlayCount() {
	return stack.length;
}

/** How many overlays have opened so far. Kept to ask `overlayOpenedSince` later. */
export function overlaysOpenedSoFar() {
	return opened_so_far;
}

/** Whether an overlay that opened after `mark` is still open, so on top of what was there */
export function overlayOpenedSince(mark: number) {
	const top = stack[stack.length - 1];
	return !!top && (opened_at.get(top) ?? 0) > mark;
}

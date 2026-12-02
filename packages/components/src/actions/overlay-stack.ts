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
	return entry;
}

/** Whether any overlay is open */
export function hasOpenOverlay() {
	return stack.length > 0;
}

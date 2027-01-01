/**
 * Android's Back closes what is open over the page instead of leaving it, through a close
 * watcher where the browser has one. The newest watcher gets the press, so a popover in a
 * dialog closes before the dialog.
 *
 * Escape is a close request too, but only one no keydown handler took, so a component's
 * own Escape handling comes first.
 */
import { overlayCount } from './overlay-stack.js';

/** Not in TypeScript's DOM types yet */
declare const CloseWatcher:
	| undefined
	| (new () => { onclose: (() => void) | null; destroy(): void });

/** How many open components have a close watcher */
let watching = 0;

/**
 * Close this on Back. Returns the function that stops watching.
 *
 * Without a recent click or key press the browser ties a new watcher to the one before it,
 * and one Back would close both. So something opened that way (by a timer or a hover) is
 * watched only when nothing else is open.
 *
 * A watcher works once. When `close` returns `false` (the dialog's `onclose` refused, or
 * something is open over it) a new one takes its place.
 *
 * @param own_overlays How many entries of the overlay stack are the caller's own
 */
export function watchClose(close: () => boolean | void, own_overlays = 0): () => void {
	if (typeof CloseWatcher === 'undefined') return () => {};
	const alone =
		watching === 0 &&
		overlayCount() <= own_overlays &&
		!document.querySelector('dialog[open]');
	if (!navigator.userActivation?.isActive && !alone) return () => {};
	const watcher = new CloseWatcher();
	watching++;
	let watched = true;
	let stopNext: (() => void) | undefined;
	function stop() {
		if (watched) watching--;
		watched = false;
		watcher.destroy();
		stopNext?.();
		stopNext = undefined;
	}
	watcher.onclose = () => {
		const refused = close() === false;
		// Closing may have stopped it already
		if (!refused || !watched) return;
		watched = false;
		watching--;
		stopNext = watchClose(close, own_overlays);
	};
	return stop;
}

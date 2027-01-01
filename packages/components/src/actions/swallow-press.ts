/**
 * Lets a touch or pen press do one thing only: close what is open over the page. Nothing
 * else on the page hears about it: no click on the button under the finger, no stroke on
 * a canvas that draws on `pointerdown`, no focus for a field. The browser still scrolls
 * the page with that finger.
 */

const PRESS_EVENTS = [
	'pointermove',
	'pointerup',
	'pointercancel',
	'touchstart',
	'touchmove',
	'touchend',
	'touchcancel',
	'mousedown',
	'mouseup',
	'click',
	'contextmenu',
] as const;

/** How long after the finger lifts its click can still come, in ms */
const CLICK_WAIT = 60;

/** The press being swallowed, if one is: only one finger starts a press at a time */
let stopSwallowing: (() => void) | undefined;

/**
 * Swallow a press from its `pointerdown` until its click is over. Call it from a
 * capture listener on `window`, so nothing on the page has heard the event yet.
 */
export function swallowPress(down: PointerEvent) {
	stopSwallowing?.();
	stopEvent(down);

	let timer: ReturnType<typeof setTimeout> | undefined;
	function onDown(event: PointerEvent) {
		// A second finger of the same touch is part of the press; a new press isn't
		if (!event.isPrimary) stopEvent(event);
		else stop();
	}
	function onEvent(event: Event) {
		event.stopImmediatePropagation();
		// Cancelling the end of a touch is what stops its click, its focus and its
		// emulated mouse events; the start and the moves stay the browser's, which
		// scrolls with them
		if (event.type !== 'touchstart' && event.type !== 'touchmove' && event.cancelable)
			event.preventDefault();
		const lifted =
			event.type === 'pointerup' ||
			((event.type === 'touchend' || event.type === 'touchcancel') &&
				(event as TouchEvent).touches.length === 0);
		if (!lifted) return;
		clearTimeout(timer);
		timer = setTimeout(stop, CLICK_WAIT);
	}
	function stop() {
		clearTimeout(timer);
		window.removeEventListener('pointerdown', onDown, true);
		for (const type of PRESS_EVENTS) window.removeEventListener(type, onEvent, true);
		if (stopSwallowing === stop) stopSwallowing = undefined;
	}

	window.addEventListener('pointerdown', onDown, true);
	for (const type of PRESS_EVENTS)
		window.addEventListener(type, onEvent, { capture: true, passive: false });
	stopSwallowing = stop;
}

function stopEvent(event: Event) {
	event.stopImmediatePropagation();
	if (event.cancelable) event.preventDefault();
}

/** Whether a finger or a pen made this press, so not a mouse */
export function isTouchPress(event: PointerEvent) {
	return event.pointerType === 'touch' || event.pointerType === 'pen';
}

/** Whether focus is in a field the user types in */
export function isTyping() {
	const focused = document.activeElement;
	return (
		focused instanceof HTMLElement &&
		(focused.isContentEditable ||
			focused.matches(
				'textarea, input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="submit"])',
			))
	);
}

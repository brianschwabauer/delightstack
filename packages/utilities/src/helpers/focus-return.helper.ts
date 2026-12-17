/**
 * Where focus goes when something that holds it closes. One rule for every
 * delightstack component that closes: the overlays under a focus trap (Modal,
 * Alert, Popover, BottomSheet, CommandPalette, Gallery's lightbox), Callout and
 * Toast.
 *
 * 1. Back to the opener, while it is still in the document and can take focus.
 * 2. The opener was inside something else that closed too (a menu item that
 *    opened an Alert): where that thing sends focus.
 * 3. The nearest element Tab reaches after the opener's place, then before it.
 *    With no opener, the place is the closing element's own.
 *
 * The place is noted up front, while the opener is known: by the time focus
 * goes back, the opener may be gone (an Alert that deletes the row its button
 * sat in), so the elements before it are listed while they are still there.
 * The nearest one left then marks the place.
 */

/** What can hold focus */
export type FocusReturnTarget = HTMLElement | SVGElement;

export interface FocusReturnOptions {
	/** The element focus came from. `<body>` counts as none. */
	opener?: Element | null;
	/**
	 * Where to look for the nearest element when there is no opener. Something
	 * portaled passes its own layer: its place in the document says nothing
	 * about where the user was. @default the document
	 */
	within?: Element;
}

const CANDIDATES = [
	'a[href]',
	'area[href]',
	'button',
	'input:not([type="hidden"])',
	'select',
	'textarea',
	'iframe',
	'audio[controls]',
	'video[controls]',
	'summary',
	'[contenteditable]:not([contenteditable="false"])',
	'[tabindex]',
].join(',');

/** Whether an element can be given focus: a control or `tabindex`, enabled, shown, not inert */
function canTakeFocus(node: Element): node is FocusReturnTarget {
	if (!node.isConnected || !node.matches(CANDIDATES)) return false;
	if (node.matches(':disabled') || node.closest('[inert]')) return false;
	// Hidden by `display`, `visibility` or `content-visibility`
	if (typeof node.checkVisibility === 'function')
		return node.checkVisibility({ visibilityProperty: true });
	return true;
}

/** Whether Tab reaches an element */
function isTabbable(node: Element): node is FocusReturnTarget {
	return canTakeFocus(node) && (node as HTMLElement).tabIndex >= 0;
}

/** Where focus goes once a closing element is gone, by that element */
const returns = new WeakMap<Element, FindFocusReturn>();

/**
 * Finds where focus goes once a closing element is gone. It takes the element the
 * closing thing would rather send focus to (an overlay's own pick), which wins
 * while it can take focus.
 */
export type FindFocusReturn = (
	preferred?: Element | null,
) => FocusReturnTarget | undefined;

/**
 * Notes where focus should go once `closing` closes (see the rule above), and
 * returns a function that finds it then: `undefined` when nothing can take it.
 * Nothing inside `closing` is a candidate. Call it while `closing` still holds
 * focus, or as it opens.
 */
export function noteFocusReturn(
	closing: Element,
	options: FocusReturnOptions = {},
): FindFocusReturn {
	const doc = closing.ownerDocument;
	const { opener } = options;
	const from =
		opener &&
		opener !== doc.body &&
		opener !== doc.documentElement &&
		!closing.contains(opener)
			? opener
			: undefined;

	// Something holding the opener that has its own place to send focus
	let outer: FindFocusReturn | undefined;
	for (let node = from?.parentElement; node && !outer; node = node.parentElement)
		outer = returns.get(node);

	const anchor = from ?? closing;
	const scope = from ? doc : (options.within ?? doc);
	const candidates = () => Array.from(scope.querySelectorAll(CANDIDATES));
	// What comes before the anchor (its ancestors too), nearest first
	const before = candidates()
		.filter(
			(node) =>
				!!(anchor.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING),
		)
		.reverse();
	const usable = (node: Element): node is FocusReturnTarget =>
		!closing.contains(node) && isTabbable(node);

	const find: FindFocusReturn = (preferred) => {
		if (preferred && canTakeFocus(preferred)) return preferred;
		if (from && canTakeFocus(from)) return from;
		const back = outer?.();
		if (back) return back;
		// The nearest element before it that is still there marks the place. What
		// is there now counts, so a control that took the place (a "Show again"
		// button where a dismissed callout was) is the next one.
		const mark = before.find((node) => node.isConnected);
		const now = candidates();
		const split = mark
			? now.findIndex(
					(node) =>
						!!(mark.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING),
				)
			: 0;
		const after = split === -1 ? [] : now.slice(split);
		const preceding = (split === -1 ? now : now.slice(0, split)).reverse();
		return after.find(usable) ?? preceding.find(usable);
	};
	returns.set(closing, find);
	return find;
}

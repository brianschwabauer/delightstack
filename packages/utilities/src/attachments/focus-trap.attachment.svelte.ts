import type { Attachment } from 'svelte/attachments';
import { noteFocusReturn, type FindFocusReturn } from '../helpers/focus-return.helper.js';

/** An element, or a selector for one */
type FocusTarget = HTMLElement | SVGElement | string;

export interface FocusTrapOptions {
	/** Whether the focus trap should be enabled. @default true */
	enabled?: boolean;

	/** Called once, when the attachment first runs and creates its trap */
	oninit?: (trap: FocusTrapHandle) => void;

	/**
	 * Where focus goes as the trap comes up, a tick after it does: an element, a
	 * selector, or a function returning either. `false` leaves focus where it is.
	 * A selector that matches nothing sends focus to the container. Otherwise,
	 * when the pick can't take focus or there is none, an element inside that
	 * already has focus keeps it, then the first tabbable element, then the
	 * container.
	 */
	initialFocus?: FocusTarget | false | (() => FocusTarget | false | undefined);

	/**
	 * Where focus goes back to as the trap comes down. A function gets the element
	 * that had focus when the trap came up. `false` leaves focus alone. A pick that
	 * can no longer take focus goes near where the opener was (see
	 * `noteFocusReturn`). @default the element that had focus when the trap came up
	 */
	setReturnFocus?:
		| FocusTarget
		| false
		| ((noted: HTMLElement | SVGElement) => FocusTarget | false);

	/** Whether focus goes back as the trap comes down. @default true */
	returnFocusOnDeactivate?: boolean;

	/**
	 * Whether Escape takes the trap down, or a function deciding per keydown. It
	 * listens on the document in the bubble phase, so a handler on the way can
	 * cancel it, and this function can stop the event before `window` sees it.
	 * @default true
	 */
	escapeDeactivates?: boolean | ((event: KeyboardEvent) => boolean);

	/**
	 * Whether a mousedown or touchstart outside the container takes the trap
	 * down (focus goes back unless `returnFocusOnDeactivate` is `false`), or a
	 * function deciding per event. @default false
	 */
	clickOutsideDeactivates?: boolean | ((event: MouseEvent | TouchEvent) => boolean);

	/**
	 * Whether a click outside goes through while the trap stays up. When `false`
	 * (and `clickOutsideDeactivates` doesn't take the trap down), the click is
	 * cancelled. Focus that the click moves outside is still brought back.
	 * @default false
	 */
	allowOutsideClick?: boolean;

	/**
	 * Which elements outside may hold focus while the trap stays up, asked as focus
	 * lands on one. For something a third party draws over the page on its own, such
	 * as a bank's confirmation in a payment script's iframe. @default none
	 */
	allowOutsideFocus?: (target: Element) => boolean;

	/** Called as the trap comes down */
	onDeactivate?: () => void;

	/** Called a tick after the trap comes down, once focus has gone back */
	onPostDeactivate?: () => void;

	/**
	 * Whether moving focus (in, around and back) leaves the scroll position alone. By
	 * default it does for the container itself and for focus going back (an opener in a
	 * sticky bar would scroll the page to where the bar sits in the document), while an
	 * element inside that takes focus is scrolled into view. `true` never scrolls,
	 * `false` always lets the browser scroll.
	 */
	preventScroll?: boolean;
}

/** What `oninit` hands over: the trap, for taking it down from code */
export interface FocusTrapHandle {
	/** Whether the trap is up */
	readonly active: boolean;
	/** Takes the trap down, sending focus back as Escape would */
	deactivate(): void;
}

/** A trap as the stack sees it */
interface Trap extends FocusTrapHandle {
	activate(): void;
	/** Stops listening while a newer trap is on top */
	pause(): void;
	/** Listens again once the trap above it came down */
	resume(): void;
}

/**
 * Every trap that is up, the newest last. Only the last one listens: a Popover
 * opened inside a Modal holds focus, and the Modal takes over when it closes.
 */
const trap_stack: Trap[] = [];

/** What takes Tab without a `tabindex` */
const NATIVE_TABBABLE = [
	'a[href]',
	'area[href]',
	'button',
	'input:not([type="hidden"])',
	'select',
	'textarea',
	'[contenteditable]:not([contenteditable="false"])',
	'audio[controls]',
	'video[controls]',
	// Only a details element's own summary is a control
	'details > summary:first-of-type',
].join(',');

const FOCUSABLE = `${NATIVE_TABBABLE},[tabindex]`;

/** Whether a node has `focus()`: an HTML or SVG element */
function isFocusTarget(node: unknown): node is HTMLElement | SVGElement {
	return typeof (node as HTMLElement | null)?.focus === 'function';
}

/**
 * An element's place in the Tab order. Read from the attribute, because
 * `tabIndex` isn't reliable for the native controls everywhere (it reads -1 for
 * a contenteditable or a `<video controls>` in some engines).
 */
function tabIndexOf(node: Element) {
	const value = Number.parseInt(node.getAttribute('tabindex') ?? '', 10);
	if (!Number.isNaN(value)) return value;
	return node.matches(NATIVE_TABBABLE) ? 0 : -1;
}

/** Whether an element can take focus: a control or `tabindex`, enabled, not inert, rendered */
function canFocus(node: Element): node is HTMLElement | SVGElement {
	if (!node.isConnected || !isFocusTarget(node) || !node.matches(FOCUSABLE)) return false;
	if (node.matches(':disabled') || node.closest('[inert]')) return false;
	// Hidden by `display`, `visibility` or `content-visibility`
	if (typeof node.checkVisibility === 'function')
		return node.checkVisibility({ visibilityProperty: true });
	return true;
}

function isRadio(node: Element): node is HTMLInputElement {
	return node.localName === 'input' && (node as HTMLInputElement).type === 'radio';
}

/** What Tab reaches inside `container`, in the order the browser visits it */
function tabbableNodes(container: Element) {
	const nodes = Array.from(container.querySelectorAll(FOCUSABLE)).filter(
		(node): node is HTMLElement | SVGElement => canFocus(node) && tabIndexOf(node) >= 0,
	);
	// A radio group is one stop: its checked radio, or every radio while none is
	const radios = nodes.filter(isRadio);
	const stops = nodes.filter(
		(node) =>
			!isRadio(node) ||
			node.checked ||
			!node.name ||
			!radios.some(
				(other) => other.checked && other.name === node.name && other.form === node.form,
			),
	);
	// Positive values first, lowest first, then everything else in document order
	const positive = stops
		.filter((node) => tabIndexOf(node) > 0)
		.sort((a, b) => tabIndexOf(a) - tabIndexOf(b));
	return [...positive, ...stops.filter((node) => tabIndexOf(node) === 0)];
}

/** An option that is a value or a function of the event */
function resolve<E extends Event>(
	value: boolean | ((event: E) => boolean) | undefined,
	event: E,
) {
	return typeof value === 'function' ? value(event) : value;
}

/** The node an event started at, inside an open shadow root too */
function targetOf(event: Event) {
	return (event.composedPath()[0] ?? event.target) as Node | null;
}

/** One time the trap was up: where focus came from, and the last input since */
interface Session {
	opener: Element | null;
	find_return: FindFocusReturn;
	/** Whether the last input while the trap was up was a pointer */
	pointer: boolean;
	/** Stops watching the input */
	stop: () => void;
}

function createTrap(el: HTMLElement, options: FocusTrapOptions | undefined): Trap {
	const doc = el.ownerDocument;
	let active = false;
	let paused = false;
	/** The last element focused inside, where focus goes when it strays */
	let last_focused: HTMLElement | SVGElement | undefined;
	let focus_timer: ReturnType<typeof setTimeout> | undefined;
	let session: Session | undefined;

	const isInside = (event: Event) => event.composedPath().includes(el);

	function tryFocus(node: HTMLElement | SVGElement | false) {
		if (node === false || node === doc.activeElement) return;
		node.focus({ preventScroll: options?.preventScroll ?? node === el });
		last_focused = node;
		// Text in a field the trap moves to is selected, ready to type over
		if (node.localName === 'input') (node as HTMLInputElement).select();
	}

	function initialFocusNode(): HTMLElement | SVGElement | false {
		const option = options?.initialFocus;
		const value = typeof option === 'function' ? option() : option;
		if (value === false) return false;
		const node = typeof value === 'string' ? doc.querySelector(value) : value;
		if (typeof value === 'string' && !node) return el;
		if (node && canFocus(node)) return node;
		const focused = doc.activeElement;
		if (focused && el.contains(focused) && isFocusTarget(focused)) return focused;
		return tabbableNodes(el)[0] ?? el;
	}

	/** Where focus goes when it strayed: back where it was, or in from the start */
	function bringBack() {
		if (last_focused && el.contains(last_focused) && canFocus(last_focused))
			return tryFocus(last_focused);
		tryFocus(initialFocusNode() || (tabbableNodes(el)[0] ?? el));
	}

	// Tab is only taken over where the browser would leave the container: at
	// either end, from the container itself, and from outside. In between, the
	// browser moves focus, which also covers what the selector can't see
	// (iframes, shadow roots). With a positive `tabindex` inside, the browser's
	// order spans the whole page, so every Tab is moved by hand.
	function onTabKey(event: KeyboardEvent) {
		if (event.key !== 'Tab') return;
		const backward = event.shiftKey;
		// Read on every press, so children that turned tabbable since are in
		const nodes = tabbableNodes(el);
		const target = targetOf(event);
		const first = nodes[0];
		const last = nodes[nodes.length - 1];
		let destination: HTMLElement | SVGElement | undefined;
		if (!first || !last) {
			destination = el;
		} else if (!target || !isInside(event)) {
			destination = backward ? last : first;
		} else {
			const index = nodes.indexOf(target as HTMLElement);
			if (index === -1) {
				// The container itself, or something Tab skips that has focus (a
				// negative tabindex): the browser goes on in document order, unless
				// nothing tabbable is left that way
				const direction = backward
					? Node.DOCUMENT_POSITION_PRECEDING
					: Node.DOCUMENT_POSITION_FOLLOWING;
				const onward =
					target !== el &&
					nodes.some((node) => target.compareDocumentPosition(node) & direction);
				if (!onward) destination = backward ? last : first;
			} else if (nodes.some((node) => tabIndexOf(node) > 0)) {
				destination = nodes[(index + (backward ? -1 : 1) + nodes.length) % nodes.length];
			} else if (backward && index === 0) {
				destination = last;
			} else if (!backward && index === nodes.length - 1) {
				destination = first;
			}
		}
		if (!destination) return;
		event.preventDefault();
		tryFocus(destination);
	}

	function onEscapeKey(event: KeyboardEvent) {
		if (event.key !== 'Escape' && event.key !== 'Esc') return;
		if (resolve(options?.escapeDeactivates ?? true, event) === false) return;
		event.preventDefault();
		trap.deactivate();
	}

	// On mousedown and touchstart rather than click, so it comes before the focus
	// the press moves
	function onPointerDown(event: MouseEvent | TouchEvent) {
		if (isInside(event)) return;
		if (resolve(options?.clickOutsideDeactivates, event)) return trap.deactivate();
		if (options?.allowOutsideClick) return;
		event.preventDefault();
	}

	function onClick(event: MouseEvent) {
		if (isInside(event)) return;
		if (resolve(options?.clickOutsideDeactivates, event)) return;
		if (options?.allowOutsideClick) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	function onFocusIn(event: FocusEvent) {
		if (isInside(event)) {
			const target = targetOf(event);
			if (isFocusTarget(target)) last_focused = target;
			return;
		}
		// Firefox focuses the document for a moment when Tab leaves an iframe
		const outside = targetOf(event);
		if (outside?.nodeType === Node.DOCUMENT_NODE) return;
		if (outside && options?.allowOutsideFocus?.(outside as Element)) return;
		event.stopImmediatePropagation();
		bringBack();
	}

	// The focused element went with a re-render, and focus fell to <body>
	const observer =
		typeof MutationObserver === 'undefined'
			? undefined
			: new MutationObserver(() => {
					if (last_focused && !last_focused.isConnected) tryFocus(initialFocusNode());
				});

	function listen() {
		doc.addEventListener('focusin', onFocusIn, true);
		doc.addEventListener('mousedown', onPointerDown, {
			capture: true,
			passive: false,
		});
		doc.addEventListener('touchstart', onPointerDown, {
			capture: true,
			passive: false,
		});
		doc.addEventListener('click', onClick, { capture: true, passive: false });
		doc.addEventListener('keydown', onTabKey, {
			capture: true,
			passive: false,
		});
		doc.addEventListener('keydown', onEscapeKey);
		observer?.observe(el, { subtree: true, childList: true });
	}

	function unlisten() {
		doc.removeEventListener('focusin', onFocusIn, true);
		doc.removeEventListener('mousedown', onPointerDown, true);
		doc.removeEventListener('touchstart', onPointerDown, true);
		doc.removeEventListener('click', onClick, true);
		doc.removeEventListener('keydown', onTabKey, true);
		doc.removeEventListener('keydown', onEscapeKey);
		observer?.disconnect();
	}

	/** Notes where focus goes back to, and starts watching the last input */
	function startSession(): Session {
		const opener = doc.activeElement;
		const started: Session = {
			opener,
			// Without an opener there is nowhere to go back to: the container is a
			// layer of its own, so its place in the document says nothing
			find_return: noteFocusReturn(el, { opener, within: el }),
			pointer: false,
			stop: () => {
				doc.removeEventListener('pointerdown', onPointer, true);
				doc.removeEventListener('keydown', onKey, true);
			},
		};
		const onPointer = () => (started.pointer = true);
		const onKey = () => (started.pointer = false);
		doc.addEventListener('pointerdown', onPointer, true);
		doc.addEventListener('keydown', onKey, true);
		return started;
	}

	function returnFocus(ended: Session) {
		const noted = isFocusTarget(ended.opener) ? ended.opener : doc.body;
		const own = options?.setReturnFocus;
		let pick: Element | string | false | null =
			typeof own === 'function' ? own(noted) : (own ?? noted);
		if (pick === false) return;
		if (typeof pick === 'string') pick = doc.querySelector(pick) ?? noted;
		// Gone, or no longer focusable (an Alert's opener in the row it deleted):
		// near where it was
		const target = ended.find_return(pick);
		if (!target || target === doc.activeElement) return;
		const focus_options: FocusOptions & { focusVisible?: boolean } = {
			preventScroll: options?.preventScroll ?? true,
		};
		if (ended.pointer) focus_options.focusVisible = false;
		target.focus(focus_options);
	}

	const trap: Trap = {
		get active() {
			return active;
		},
		activate() {
			if (active) return;
			active = true;
			paused = false;
			last_focused = undefined;
			session = startSession();
			trap_stack.at(-1)?.pause();
			trap_stack.push(trap);
			listen();
			// A tick later, so the children created in the same flush are there to
			// take it (a delightstack Button turns tabbable in its own mount effect)
			focus_timer = setTimeout(() => {
				focus_timer = undefined;
				tryFocus(initialFocusNode());
			}, 0);
		},
		deactivate() {
			if (!active) return;
			clearTimeout(focus_timer);
			focus_timer = undefined;
			if (!paused) unlisten();
			active = false;
			paused = false;
			const ended = session;
			session = undefined;
			const return_focus = options?.returnFocusOnDeactivate ?? true;
			// Scheduled before the trap below resumes, so its check runs after this
			setTimeout(() => {
				if (return_focus && ended) returnFocus(ended);
				ended?.stop();
				options?.onPostDeactivate?.();
			}, 0);
			const index = trap_stack.indexOf(trap);
			if (index !== -1) trap_stack.splice(index, 1);
			trap_stack.at(-1)?.resume();
			options?.onDeactivate?.();
		},
		pause() {
			if (!active || paused) return;
			paused = true;
			clearTimeout(focus_timer);
			focus_timer = undefined;
			unlisten();
		},
		resume() {
			if (!active || !paused) return;
			paused = false;
			listen();
			// Once the trap that closed has sent focus back, it belongs in here again
			focus_timer = setTimeout(() => {
				focus_timer = undefined;
				if (!el.contains(doc.activeElement)) bringBack();
			}, 0);
		},
	};
	return trap;
}

/**
 * Keeps focus inside the element while `enabled`: Tab and Shift+Tab wrap
 * around, focus that lands outside is brought back, and focus goes back where
 * it came from when the trap comes down. Traps stack: one that comes up while
 * another is up takes over, and hands back when it comes down.
 *
 * The trap comes up in the attach itself. Initial focus waits a tick, because
 * an attachment runs while the elements it wraps are still arriving:
 * `{@attach focusTrap()}` fires in the same flush that creates the modal's
 * children, and a child that is not tabbable *yet* (a delightstack `Button`
 * renders `disabled tabindex="-1"` until its own mount effect lands) can leave
 * the container empty of tabbable nodes even then. The container itself holds
 * focus in that case, so it is given `tabindex="-1"` when it has none; the
 * real children are found on the next Tab, which reads them afresh.
 *
 * Focus goes back by delightstack's one rule (see `noteFocusReturn`): to the
 * element `setReturnFocus` picks (the opener by default) while it can take
 * focus, otherwise near where the opener was instead of to `<body>`. Returned
 * after a pointer closed the trap, it shows no focus ring: Chrome shows one for
 * a script focus whenever a key was pressed earlier, a click since or not.
 *
 * @example
 * ```svelte
 * <div {@attach focusTrap({ enabled: true })}></div>
 * ```
 */
export function focusTrap(options?: FocusTrapOptions): Attachment<HTMLElement> {
	let trap: Trap | undefined;
	return (el: HTMLElement) => {
		// The container holds focus while nothing inside can (see above), so it
		// needs a `tabindex`. Re-checked every run, because a teardown between
		// runs takes it back off again.
		const added_tabindex = !el.hasAttribute('tabindex');
		if (added_tabindex) el.setAttribute('tabindex', '-1');
		if (!trap) {
			trap = createTrap(el, options);
			options?.oninit?.(trap);
		}
		if (options?.enabled ?? true) trap.activate();
		else trap.deactivate();
		return () => {
			// Focus goes back a tick after this
			trap?.deactivate();
			if (added_tabindex) el.removeAttribute('tabindex');
		};
	};
}

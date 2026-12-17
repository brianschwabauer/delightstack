// Types only: the package itself is loaded on first use (see `loadFocusTrap()`),
// so focus-trap and tabbable stay out of the startup bundle of every app that
// imports an overlay component or this package.
import type { Options, FocusTrap } from 'focus-trap';
import type { Attachment } from 'svelte/attachments';
import { noteFocusReturn, type FindFocusReturn } from '../helpers/focus-return.helper.js';

export interface FocusTrapOptions extends Options {
	/** Whether the focus trap should be enabled. @default true */
	enabled?: boolean;

	/**
	 * Called when the focus trap is created. The focus-trap package is loaded on
	 * first use, so on the very first attach this can fire after the load rather
	 * than during the attach.
	 */
	oninit?: (event: FocusTrap) => void;
}

type FocusTrapModule = typeof import('focus-trap');

/** The loaded focus-trap module, once the first load has resolved */
let focus_trap_module: FocusTrapModule | undefined;
/** The one in-flight (or settled) load, shared by every caller */
let focus_trap_loading: Promise<FocusTrapModule> | undefined;

/** Loads focus-trap once. A failed load is forgotten so the next caller retries. */
function loadFocusTrap() {
	focus_trap_loading ??= import('focus-trap').then(
		(module) => (focus_trap_module = module),
		(error: unknown) => {
			focus_trap_loading = undefined;
			throw error;
		},
	);
	return focus_trap_loading;
}

/** What `preloadFocusTrap()` hands back in the browser, so repeat calls share it */
let preload_promise: Promise<void> | undefined;

/**
 * Starts loading the focus-trap package, so a later `focusTrap()` attach can
 * create and activate its trap synchronously. Call it ahead of the first
 * overlay opening (on mount, in an idle callback). Idempotent: every call
 * shares one load, and on the server it does nothing. The returned promise
 * settles when the load does and never rejects; a failed load is logged.
 */
export function preloadFocusTrap(): Promise<void> {
	if (typeof window === 'undefined') return Promise.resolve();
	preload_promise ??= loadFocusTrap().then(
		() => undefined,
		(error: unknown) => {
			preload_promise = undefined;
			console.error('[delightstack] focus-trap could not be loaded', error);
		},
	);
	return preload_promise;
}

/**
 * Simple svelte attachment wrapper around the focus-trap package.
 * This is useful for when you want to use focus-trap in a Svelte component because this handles the lifecycle of the focus trap.
 *
 * The container itself is used as the trap's `fallbackFocus` unless the caller
 * names one, because an attachment runs while the elements it wraps are still
 * arriving: `{@attach focusTrap()}` fires in the same flush that creates the
 * modal's children, and a child that is not tabbable *yet* (a delightstack
 * `Button` renders `disabled tabindex="-1"` until its own mount effect lands)
 * leaves the container momentarily empty of tabbable nodes. focus-trap refuses
 * to activate in that state, and since it throws before setting `active` the
 * trap would otherwise stay off for good — no Escape, no Tab containment, no
 * initial focus. Holding focus on the container bridges that window; the real
 * tabbable children are picked up by the next `updateTabbableNodes()` (any
 * focusin, or the first Tab).
 *
 * The focus-trap package is loaded on first use. Once it has loaded (see
 * `preloadFocusTrap()`), every attach creates and activates its trap in the
 * same run. An attach that arrives before then starts the load and creates the
 * trap when it lands, provided it is still attached at that point, with the
 * `enabled` value current at that moment.
 *
 * Focus goes back by delightstack's one rule (see `noteFocusReturn`): to the
 * element `setReturnFocus` picks (the opener by default) while it can take
 * focus, otherwise near where the opener was instead of to `<body>`. Returned
 * after a pointer closed the trap, it shows no focus ring: Chrome shows one for
 * a script focus whenever a key was pressed earlier, a click since or not.
 *
 * @example
 * ```svelte
 * <div {@attach focusTrap({ enabled: true })}</div>
 * ```
 */
export function focusTrap(options?: FocusTrapOptions): Attachment<HTMLElement> {
	let trap: FocusTrap | undefined;
	/** Whether the `tabindex` on the container is ours to take back off. */
	let added_tabindex = false;
	const own_fallback = options?.fallbackFocus === undefined;
	return (el: HTMLElement) => {
		// `fallbackFocus` has to be programmatically focusable to be of any use,
		// so give the container the `tabindex` it is missing. Re-checked every
		// run, because a teardown between runs takes it back off again.
		if (own_fallback && !el.hasAttribute('tabindex')) {
			el.setAttribute('tabindex', '-1');
			added_tabindex = true;
		}
		/** Cleared by this run's teardown, so a load that lands later leaves it alone */
		let attached = true;
		/** Where focus goes back to, noted as the trap activates */
		let find_return: FindFocusReturn | undefined;
		/** Whether the last input while the trap was up was a pointer */
		let last_input_pointer = false;
		const onInputPointer = () => (last_input_pointer = true);
		const onInputKey = () => (last_input_pointer = false);
		const stopInputWatch = () => {
			el.ownerDocument.removeEventListener('pointerdown', onInputPointer, true);
			el.ownerDocument.removeEventListener('keydown', onInputKey, true);
		};
		const applyTrap = ({ createFocusTrap }: FocusTrapModule) => {
			if (!trap) {
				trap = createFocusTrap(el, {
					...options,
					fallbackFocus: options?.fallbackFocus ?? el,
					onActivate: () => {
						const doc = el.ownerDocument;
						// Without an opener there is nowhere to go back to: the container is
						// a layer of its own, so its place in the document says nothing
						find_return = noteFocusReturn(el, { opener: doc.activeElement, within: el });
						last_input_pointer = false;
						stopInputWatch();
						doc.addEventListener('pointerdown', onInputPointer, true);
						doc.addEventListener('keydown', onInputKey, true);
						options?.onActivate?.();
					},
					setReturnFocus: (noted) => {
						const own = options?.setReturnFocus;
						let pick = typeof own === 'function' ? own(noted) : (own ?? noted);
						if (pick === false) return false;
						if (typeof pick === 'string')
							pick = el.ownerDocument.querySelector<HTMLElement>(pick) ?? noted;
						// Gone, or no longer focusable (an Alert's opener in the row it deleted):
						// near where it was
						const target = find_return ? find_return(pick) : pick;
						if (target && target !== el.ownerDocument.activeElement) {
							const focus_options: FocusOptions & { focusVisible?: boolean } = {
								preventScroll: !!options?.preventScroll,
							};
							if (last_input_pointer) focus_options.focusVisible = false;
							target.focus(focus_options);
						}
						// Focused here, with the ring decided above
						return false;
					},
					onPostDeactivate: () => {
						stopInputWatch();
						options?.onPostDeactivate?.();
					},
				});
				options?.oninit?.(trap);
			}
			const should_enable = options?.enabled ?? true;
			if (should_enable && !trap.active) {
				try {
					trap.activate();
				} catch (error) {
					// Never swallow this: activation is all-or-nothing, so a trap
					// that failed here is a modal the keyboard can walk straight
					// out of, with nothing else to show for it.
					console.error('[delightstack] focusTrap could not activate', error, el);
				}
			}
			if (!should_enable && trap.active) trap.deactivate();
		};
		if (focus_trap_module) {
			applyTrap(focus_trap_module);
		} else {
			// Read `enabled` now as well, so a reactive `enabled` is still tracked
			// by this run and a change re-runs the attachment while the load is
			// in flight. `applyTrap()` reads it again once the module is here.
			void options?.enabled;
			loadFocusTrap().then(
				(module) => {
					if (attached) applyTrap(module);
				},
				(error: unknown) => {
					if (attached)
						console.error('[delightstack] focus-trap could not be loaded', error, el);
				},
			);
		}
		return () => {
			attached = false;
			// Still listening for the trap's return, which comes a tick after this
			trap?.deactivate();
			if (added_tabindex) {
				el.removeAttribute('tabindex');
				added_tabindex = false;
			}
		};
	};
}

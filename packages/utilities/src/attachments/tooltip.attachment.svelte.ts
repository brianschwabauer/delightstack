import { generateID } from './../helpers/id.helper.js';
import type { Attachment } from 'svelte/attachments';

/**
 * Shared across every tooltip on the page: once one tooltip has shown, moving to
 * another tooltip while the group is "warm" shows it instantly instead of waiting
 * out the full show delay again. Leaving a tooltip starts a grace timer that lets
 * the warm window survive the gap between elements (they don't have to touch);
 * when it expires the next tooltip uses the normal delay again.
 */
let groupWarm = false;
let groupCooldownTimer: ReturnType<typeof setTimeout>;
/**
 * The currently-shown tooltip's "snap away instantly" callback. When a new
 * tooltip shows it dismisses this one with no out-animation, so a warm handoff
 * reads as a single tooltip moving and swapping text — and there's never two
 * tooltips visible at once to overlap/paint over each other. The tooltip you
 * leave for good is never dismissed this way, so it still fades out normally.
 */
let hideActiveTooltip: (() => void) | undefined;
/**
 * A host whose tooltip was showing, or waiting out its show delay, when its
 * attachment was torn down. A new message re-runs the attachment on the same
 * host while the pointer or focus is still there, so no new `pointerenter` or
 * `focusin` will come: the new run picks this up and carries on, showing the
 * new text in place. An entry no new run claims expires after the current task.
 */
const carried_over = new WeakMap<HTMLElement, 'shown' | 'pending'>();
const SHOW_DELAY = 400;
const HIDE_DELAY = 200;
const GROUP_GRACE_PERIOD = 400;
// NB: the fallback must be an unquoted easing keyword. A quoted 'ease' is an
// invalid <easing-function>, which makes the whole `transition` invalid at
// computed-value time and silently drops it — so the tooltip would snap in with
// no animation. `--ease-spring` is the overshoot (ease-out-back) curve shipped in
// @delightstack/styles; `ease` keeps the transition valid without that package.
const TOOLTIP_TRANSITION = `transform 150ms var(--ease-spring, ease), opacity 150ms`;

/** Shows a tooltip message when the element is hovered/focused */
export function tooltip(tooltipMessage: string): Attachment<HTMLElement> {
	return (parent: HTMLElement) => {
		const oldLabel = parent.getAttribute('aria-label');
		let el: HTMLDivElement | undefined;
		const message = (tooltipMessage || '').trim();
		let destroyed = false;

		function showTooltip(instant = false) {
			if (!el) return;
			// Take over from whatever tooltip was showing: snap it away with no
			// out-animation so the handoff looks like one tooltip moving rather than
			// a cross-fade (and so the outgoing one can't paint over this one).
			if (hideActiveTooltip && hideActiveTooltip !== hideSelfInstantly)
				hideActiveTooltip();
			hideActiveTooltip = hideSelfInstantly;
			// When the group is warm we skip the enter animation entirely so moving
			// between tooltips feels immediate, instead of fading and scaling in from
			// scratch (a fresh node is created per tooltip) every single time.
			if (instant) el.style.transition = 'none';
			el.style.transform = 'scale(1)';
			el.style.opacity = '1';
			if (instant) {
				// Commit the no-transition jump, then restore the transition so the
				// tooltip still animates out on leave.
				void el.offsetHeight;
				el.style.transition = TOOLTIP_TRANSITION;
			}
			// The group is now warm — the next tooltip skips the show delay.
			groupWarm = true;
		}

		function hideTooltip(instant = false) {
			if (!el) return;
			// `instant` (no fade) is used when a newer tooltip takes over; the normal
			// path keeps the fade so leaving a tooltip for good still animates out.
			unlinkDescription();
			if (instant) el.style.transition = 'none';
			el.style.transform = 'scale(.65)';
			el.style.opacity = '0';
			if (instant) {
				void el.offsetHeight;
				el.style.transition = TOOLTIP_TRANSITION;
			}
		}
		// Stable identity so showTooltip can recognize "the active tooltip is me".
		const hideSelfInstantly = () => hideTooltip(true);

		let showTimer: ReturnType<typeof setTimeout>;
		/** Whether a show is waiting out its delay */
		let show_pending = false;
		/** Whether a hide is waiting out its delay */
		let hide_pending = false;
		function delayShowTooltip(e: PointerEvent | FocusEvent) {
			if ('pointerType' in e && e.pointerType === 'touch') return;
			// Keyboard focus only: a mouse click on a button also focuses it, but
			// `:focus-visible` doesn't match then (and the pointer path covers it).
			if (e.type === 'focusin' && !isFocusVisible(e.target)) return;
			startShowing();
		}
		function startShowing() {
			createTooltip();
			linkDescription();
			clearTimeout(showTimer);
			clearTimeout(hideTimer);
			hide_pending = false;
			// Keep the warm window alive while we're hovering this element.
			clearTimeout(groupCooldownTimer);
			// Warm group: pop in instantly with no enter animation. Cold start: wait
			// out the show delay, then fade in.
			if (groupWarm) showTooltip(true);
			else {
				show_pending = true;
				showTimer = setTimeout(() => {
					show_pending = false;
					showTooltip();
				}, SHOW_DELAY);
			}
		}

		let hideTimer: ReturnType<typeof setTimeout>;
		function delayHideTooltip(e: PointerEvent | FocusEvent) {
			// Focus moving between elements inside the host is not a blur of the host
			if (
				e.type === 'focusout' &&
				'relatedTarget' in e &&
				e.relatedTarget instanceof Node &&
				parent.contains(e.relatedTarget)
			)
				return;
			clearTimeout(showTimer);
			clearTimeout(hideTimer);
			show_pending = false;
			hide_pending = true;
			hideTimer = setTimeout(() => {
				hide_pending = false;
				hideTooltip();
			}, HIDE_DELAY);
			// Leaving the element starts the grace period: enter another tooltip
			// before it elapses and that tooltip shows instantly; otherwise the
			// group goes cold and the next tooltip waits out the full delay.
			clearTimeout(groupCooldownTimer);
			groupCooldownTimer = setTimeout(() => (groupWarm = false), GROUP_GRACE_PERIOD);
		}
		function onKeyDown(e: KeyboardEvent) {
			if (e.key !== 'Escape') return;
			// Also cancel a show that is still waiting out its delay
			clearTimeout(showTimer);
			show_pending = false;
			hideTooltip();
		}

		function detectTransformOrigin() {
			if (!el || !parent) return;
			const tooltipRect = el.getBoundingClientRect();
			const parentRect = parent.getBoundingClientRect();
			const tooltipMidY = (tooltipRect.top + tooltipRect.bottom) / 2;
			const parentMidY = (parentRect.top + parentRect.bottom) / 2;
			el.style.transformOrigin =
				tooltipMidY < parentMidY ? 'bottom center' : 'top center';
		}

		function createTooltip() {
			if (el) return;
			el = document.createElement('div');
			const id = generateID();
			const anchorName = `--tooltip-anchor-${id}`;
			(parent.style as CSSStyleDeclaration & { anchorName: string }).anchorName =
				anchorName;
			el.id = id;
			el.setAttribute('role', 'tooltip');
			el.setAttribute('inert', 'true');
			el.innerText = message || '';
			Object.assign(el.style, {
				display: 'block',
				width: 'max-content',
				position: 'fixed',
				inset: 'auto',
				positionAnchor: anchorName,
				bottom: 'anchor(top)',
				justifySelf: 'anchor-center',
				marginBottom: '8px',
				positionTryFallbacks: 'flip-block',
				background: 'var(--panel, light-dark(#1f2937, #f3f4f6))',
				color: 'var(--panel-text, light-dark(#f9fafb, #111827))',
				padding: '10px 14px',
				opacity: '0',
				transform: 'scale(.65)',
				transition: TOOLTIP_TRANSITION,
				'pointer-events': 'none',
				// Above popovers, modals and toasts (tokens.css --layer-tooltip): a tooltip
				// on a control inside a popover, or on the button that opened it, must
				// never sit behind the panel.
				'z-index': 'var(--layer-tooltip, 700)',
				'box-shadow': 'var(--shadow-2)',
				'max-width': 'min(40ch, 90vw)',
				'border-radius': '10px',
				'font-size': '90%',
				'line-height': '1.3',
				'overflow-wrap': 'break-word',
			});
			// Squircle corners where supported — the inline-style equivalent of the
			// nested `@supports (corner-shape: squircle)` block the components use
			// (double the radius by --squircle-ratio to keep the same visual curve).
			if (typeof CSS !== 'undefined' && CSS.supports('corner-shape', 'squircle')) {
				el.style.setProperty('corner-shape', 'squircle');
				el.style.borderRadius = 'calc(10px * var(--squircle-ratio, 2))';
			}
			let portal = document.querySelector('#tooltips');
			if (!portal) {
				portal = document.createElement('div');
				portal.id = 'tooltips';
				document.body.appendChild(portal);
			}
			portal.appendChild(el);
			if (destroyed) return;
			// Detect transform-origin after first layout
			requestAnimationFrame(() => detectTransformOrigin());
		}

		// An unnamed button or link (icon-only) takes the tooltip text as its
		// name, set up front so assistive tech has it before the tooltip is ever
		// shown. Only buttons and links: on a labelled input `aria-label` would
		// override the label, and on a role-less element it isn't allowed.
		let namedByTooltip = false;
		function nameHostIfUnnamed() {
			if (!isButtonOrLink(parent) || hasOwnName(parent)) return;
			parent.setAttribute('aria-label', message);
			namedByTooltip = true;
		}

		// Every other host is described by the tooltip, only while it is showing.
		// The link is made as the show starts (not after the delay) so a screen
		// reader announces it with the focus that triggered it.
		let describedElement: HTMLElement | undefined;
		function linkDescription() {
			if (namedByTooltip || !el || describedElement) return;
			const target = descriptionTarget(parent);
			// An icon button already named with this exact text would hear it twice
			if (target.getAttribute('aria-label')?.trim() === message) return;
			const current = target.getAttribute('aria-describedby')?.trim();
			target.setAttribute('aria-describedby', current ? `${current} ${el.id}` : el.id);
			describedElement = target;
		}
		// Removes only this tooltip's id, so ids the component set on the element
		// in the meantime survive.
		function unlinkDescription() {
			if (!describedElement || !el) return;
			const id = el.id;
			const rest = (describedElement.getAttribute('aria-describedby') ?? '')
				.split(/\s+/)
				.filter((token) => token && token !== id)
				.join(' ');
			if (rest) describedElement.setAttribute('aria-describedby', rest);
			else describedElement.removeAttribute('aria-describedby');
			describedElement = undefined;
		}

		function startListening() {
			nameHostIfUnnamed();
			parent.addEventListener('pointerenter', delayShowTooltip);
			parent.addEventListener('pointerleave', delayHideTooltip);
			// focusin/focusout rather than focus/blur: several hosts are wrappers
			// (a label, a field container) around the control that takes focus.
			parent.addEventListener('focusin', delayShowTooltip);
			parent.addEventListener('focusout', delayHideTooltip);
			parent.addEventListener('keydown', onKeyDown);
		}
		function destroy() {
			destroyed = true;
			clearTimeout(showTimer);
			clearTimeout(hideTimer);
			const state =
				!el || hide_pending
					? undefined
					: el.style.opacity === '1'
						? 'shown'
						: show_pending
							? 'pending'
							: undefined;
			if (state) {
				carried_over.set(parent, state);
				setTimeout(() => carried_over.delete(parent));
			}
			// Don't leave a removed tooltip registered as the active one.
			if (hideActiveTooltip === hideSelfInstantly) hideActiveTooltip = undefined;
			parent.removeEventListener('pointerenter', delayShowTooltip);
			parent.removeEventListener('pointerleave', delayHideTooltip);
			parent.removeEventListener('focusin', delayShowTooltip);
			parent.removeEventListener('focusout', delayHideTooltip);
			parent.removeEventListener('keydown', onKeyDown);
			unlinkDescription();
			if (namedByTooltip) restoreAttribute('aria-label', oldLabel);
			(parent.style as CSSStyleDeclaration & { anchorName: string }).anchorName = '';
			if (el) el.remove();
			if (el) el = undefined;
		}

		function restoreAttribute(name: string, value: string | null) {
			if (value === null) parent.removeAttribute(name);
			else parent.setAttribute(name, value);
		}

		if (message) {
			startListening();
			// The same host re-ran with a new message while its tooltip was up
			const state = carried_over.get(parent);
			carried_over.delete(parent);
			if (state === 'shown') {
				createTooltip();
				linkDescription();
				showTooltip(true);
			} else if (state === 'pending') startShowing();
		}
		return () => destroy();
	};
}

const FOCUSABLE =
	'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable]:not([contenteditable="false"])';

function isButtonOrLink(element: HTMLElement) {
	const role = element.getAttribute('role');
	if (role) return role === 'button' || role === 'link';
	return (
		element.localName === 'button' ||
		(element.localName === 'a' && element.hasAttribute('href'))
	);
}

/** Whether the element already has an accessible name the tooltip must not replace */
function hasOwnName(element: HTMLElement) {
	if (element.textContent?.trim()) return true;
	if (element.getAttribute('aria-label')?.trim()) return true;
	if (element.getAttribute('aria-labelledby')?.trim()) return true;
	if (element.getAttribute('title')?.trim()) return true;
	for (const img of element.querySelectorAll('img[alt]')) {
		if (img.getAttribute('alt')?.trim()) return true;
	}
	for (const svg of element.querySelectorAll('svg')) {
		if (svg.getAttribute('aria-label')?.trim()) return true;
		if (svg.querySelector(':scope > title')?.textContent?.trim()) return true;
	}
	return false;
}

/**
 * A role-less wrapper (`div`/`span`) around a single focusable control passes
 * the description to that control, since a screen reader only reads the
 * description of the element that has focus.
 */
function descriptionTarget(host: HTMLElement): HTMLElement {
	if (
		(host.localName !== 'div' && host.localName !== 'span') ||
		host.hasAttribute('role')
	)
		return host;
	const controls = Array.from(host.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
		(control) =>
			!control.closest('[aria-hidden="true"]') && !control.matches(':disabled'),
	);
	return controls.length === 1 ? controls[0] : host;
}

/** Whether the focused element shows a keyboard focus ring (`:focus-visible`) */
function isFocusVisible(target: EventTarget | null) {
	if (!(target instanceof Element)) return false;
	try {
		return target.matches(':focus-visible');
	} catch {
		// Engines without :focus-visible: treat any focus as keyboard focus
		return true;
	}
}

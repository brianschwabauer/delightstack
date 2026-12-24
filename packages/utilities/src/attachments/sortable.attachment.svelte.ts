import { tick } from 'svelte';
import type { Attachment } from 'svelte/attachments';

export interface SortableOptions {
	/** Which elements inside the container can be dragged, as a selector. @default its children */
	items?: string;

	/** The part of an item that starts a drag, as a selector. @default the whole item */
	handle?: string;

	/** Turns dragging off. @default true */
	enabled?: boolean;

	/**
	 * Called when an item is dropped in a new place. Move it in your own data; the
	 * element itself isn't moved. When the data doesn't change, the item goes back.
	 */
	onsort: (move: { from: number; to: number; element: HTMLElement }) => void;
}

/** How far (px) the mouse moves before a press becomes a drag */
const DISTANCE = 5;
/**
 * How long (ms) a finger rests on an item before it lifts, so a swipe still scrolls.
 * A `handle` isn't something to scroll by, so a finger drags it like a mouse does.
 */
const HOLD = 240;
/** Within this many px of the scroll area's edge, a drag scrolls it */
const EDGE = 48;
const SETTLE = 'cubic-bezier(0.2, 0.9, 0.25, 1)';
/** Pressing one of these types, picks or clicks; it doesn't drag the item */
const CONTROLS =
	'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"])';

interface Slot {
	element: HTMLElement;
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * Drag to reorder a container's children: a list, a row or a grid. The other items
 * make room while one is dragged, and it settles into its place when it's dropped.
 * With a mouse or on a `handle` a drag starts at once, with a finger elsewhere after
 * a short hold. Escape puts the item back.
 *
 * The dragged item has a `data-dragging` attribute to style it by. Key the `{#each}`,
 * and give people a way to reorder without a pointer too (a menu, or the arrow keys on
 * the handle).
 * @example
 * ```svelte
 * <ul {@attach sortable({ handle: '.grip', onsort: ({ from, to }) => move(from, to) })}>
 *   {#each items as item (item.id)}<li>…</li>{/each}
 * </ul>
 * ```
 */
export function sortable(options: SortableOptions): Attachment<HTMLElement> {
	return (container) => {
		if (options.enabled === false) return;
		/** Ends the press or the drag in progress, putting everything back */
		let cancel: (() => void) | undefined;

		function findItems(): HTMLElement[] {
			const found = options.items
				? container.querySelectorAll<HTMLElement>(options.items)
				: (container.children as HTMLCollectionOf<HTMLElement>);
			return [...found].filter((element) => element.offsetParent !== null);
		}

		function handlePointerDown(event: PointerEvent) {
			if (event.button !== 0 || !event.isPrimary || cancel) return;
			const target = event.target as HTMLElement;
			const element = findItems().find((item) => item.contains(target));
			if (!element) return;
			if (options.handle) {
				const handle = target.closest(options.handle);
				if (!handle || !element.contains(handle)) return;
			} else {
				const control = target.closest(CONTROLS);
				if (control && control !== element && element.contains(control)) return;
			}
			press(event, element);
		}

		function press(down: PointerEvent, element: HTMLElement) {
			const touch = down.pointerType !== 'mouse';
			const holds = touch && !options.handle;
			let drag: ReturnType<typeof lift> | undefined;
			let hold: ReturnType<typeof setTimeout> | undefined;
			const listeners = new AbortController();
			const { signal } = listeners;

			function start() {
				drag = lift(element, down.clientX, down.clientY);
			}
			function end() {
				clearTimeout(hold);
				listeners.abort();
				cancel = undefined;
			}
			cancel = () => {
				end();
				drag?.drop(false);
			};

			if (holds) hold = setTimeout(start, HOLD);

			window.addEventListener(
				'pointermove',
				(event) => {
					if (event.pointerId !== down.pointerId) return;
					if (!drag) {
						const moved = Math.hypot(
							event.clientX - down.clientX,
							event.clientY - down.clientY,
						);
						if (moved < DISTANCE) return;
						// A finger that moves before the hold is scrolling
						if (holds) return end();
						start();
					}
					drag?.move(event.clientX, event.clientY);
				},
				{ signal },
			);
			window.addEventListener(
				'pointerup',
				(event) => {
					if (event.pointerId !== down.pointerId) return;
					end();
					if (!drag) return;
					// The release after a drag isn't a click on the item
					const swallow = (click: Event) => {
						click.preventDefault();
						click.stopPropagation();
					};
					window.addEventListener('click', swallow, { capture: true, once: true });
					setTimeout(() => window.removeEventListener('click', swallow, true));
					drag.drop(true);
				},
				{ signal },
			);
			window.addEventListener('pointercancel', () => cancel?.(), { signal });
			window.addEventListener('blur', () => cancel?.(), { signal });
			window.addEventListener(
				'keydown',
				(event) => {
					if (!drag || event.key !== 'Escape') return;
					// Only the drag ends, not the dialog the list is in
					event.preventDefault();
					event.stopPropagation();
					cancel?.();
				},
				{ signal, capture: true },
			);
			// Once lifted, a finger drags the item instead of scrolling the page
			window.addEventListener('touchmove', (event) => drag && event.preventDefault(), {
				signal,
				passive: false,
			});
			window.addEventListener(
				'contextmenu',
				(event) => (drag || touch) && event.preventDefault(),
				{ signal },
			);
			window.addEventListener('dragstart', (event) => event.preventDefault(), { signal });
			window.addEventListener('selectstart', (event) => event.preventDefault(), {
				signal,
			});
		}

		function lift(element: HTMLElement, start_x: number, start_y: number) {
			const reduced_motion = matchMedia('(prefers-reduced-motion: reduce)').matches;
			const scroller = findScroller(container);
			const scroll_x = scroller.scrollLeft;
			const scroll_y = scroller.scrollTop;
			const elements = findItems();
			const slots: Slot[] = elements.map((item) => {
				settle(item);
				const { left, top, width, height } = item.getBoundingClientRect();
				return { element: item, left, top, width, height };
			});
			const from = elements.indexOf(element);
			let to = from;
			let x = start_x;
			let y = start_y;
			let frame = 0;

			const saved = new Map(elements.map((item) => [item, item.style.cssText]));
			const page_cursor = document.documentElement.style.cursor;
			document.documentElement.style.cursor = 'grabbing';
			for (const item of elements) {
				if (item === element) continue;
				item.style.transition = reduced_motion ? 'none' : `translate 200ms ${SETTLE}`;
			}
			const style = getComputedStyle(element);
			if (style.position === 'static') element.style.position = 'relative';
			// See-through rows would show the ones they pass over
			if (/^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor)) {
				element.style.backgroundColor = 'var(--color-bg)';
			}
			element.style.zIndex = '10';
			element.style.pointerEvents = 'none';
			element.style.transition = reduced_motion
				? 'none'
				: `scale 150ms ${SETTLE}, box-shadow 150ms`;
			element.style.boxShadow = '0 8px 24px light-dark(rgb(0 0 0 / 0.18), transparent)';
			element.setAttribute('data-dragging', '');
			// Wide rows grow by the same few pixels as narrow ones
			if (!reduced_motion)
				element.style.scale = `${1 + Math.min(0.025, 8 / slots[from].width)}`;
			navigator.vibrate?.(8);

			/** Items on the same line sit beside each other, so it's a grid or a row */
			const is_grid = slots.some(
				(slot, i) => i > 0 && slot.top < slots[i - 1].top + slots[i - 1].height / 2,
			);

			/** Where each of the others sits with the dragged item in slot `to` */
			function shift(index: number): { x: number; y: number } {
				const forward = index > from && index <= to;
				const back = index < from && index >= to;
				if (!forward && !back) return { x: 0, y: 0 };
				if (is_grid) {
					const next = slots[index + (forward ? -1 : 1)];
					return { x: next.left - slots[index].left, y: next.top - slots[index].top };
				}
				// Rows can differ in height: they move by the space the dragged one leaves
				const space =
					from < slots.length - 1
						? slots[from + 1].top - slots[from].top
						: slots[from].top +
							slots[from].height -
							(slots[from - 1].top + slots[from - 1].height);
				return { x: 0, y: forward ? -space : space };
			}

			function update() {
				const moved_x = x - start_x + scroller.scrollLeft - scroll_x;
				const moved_y = y - start_y + scroller.scrollTop - scroll_y;
				element.style.translate = `${is_grid ? moved_x : 0}px ${moved_y}px`;

				const own = slots[from];
				const center_x = own.left + own.width / 2 + moved_x;
				const center_y = own.top + own.height / 2 + moved_y;
				let next = from;
				if (is_grid) {
					let nearest = Infinity;
					slots.forEach((slot, i) => {
						const distance = Math.hypot(
							slot.left + slot.width / 2 - center_x,
							slot.top + slot.height / 2 - center_y,
						);
						if (distance < nearest) {
							nearest = distance;
							next = i;
						}
					});
				} else {
					// It takes a row's place once its leading edge passes that row's middle
					const top = own.top + moved_y;
					const bottom = top + own.height;
					slots.forEach((slot, i) => {
						const middle = slot.top + slot.height / 2;
						if (i > from && bottom > middle) next = i;
						if (i < from && top < middle) next = Math.min(next, i);
					});
				}
				if (next === to) return;
				to = next;
				slots.forEach((slot, i) => {
					if (i === from) return;
					const offset = shift(i);
					slot.element.style.translate = `${offset.x}px ${offset.y}px`;
				});
			}

			/** Scrolls while the pointer rests near an edge */
			function autoScroll() {
				const is_page = scroller === document.scrollingElement;
				const box = scroller.getBoundingClientRect();
				const top = is_page ? 0 : box.top;
				const bottom = is_page ? innerHeight : box.bottom;
				const speed =
					y < top + EDGE
						? -(top + EDGE - y) / 4
						: y > bottom - EDGE
							? (y - bottom + EDGE) / 4
							: 0;
				if (speed) {
					const before = scroller.scrollTop;
					scroller.scrollTop += Math.max(-16, Math.min(16, speed));
					if (scroller.scrollTop !== before) update();
				}
				frame = requestAnimationFrame(autoScroll);
			}
			frame = requestAnimationFrame(autoScroll);

			return {
				move(next_x: number, next_y: number) {
					x = next_x;
					y = next_y;
					update();
				},
				/** Hands the move over, then slides everything from where it is to where it belongs */
				async drop(commit: boolean) {
					cancelAnimationFrame(frame);
					document.documentElement.style.cursor = page_cursor;
					// Its place without the lift's growth, which shrinks back on its own
					const scale = element.style.scale;
					element.style.transition = 'none';
					element.style.scale = '';
					const seen = new Map(
						elements.map((item) => {
							const { left, top } = item.getBoundingClientRect();
							return [item, { left, top }];
						}),
					);
					for (const [item, css] of saved) item.style.cssText = css;
					element.removeAttribute('data-dragging');
					if (commit && to !== from) {
						options.onsort({ from, to, element });
						await tick();
					}
					if (reduced_motion) return;
					for (const item of elements) {
						const before = seen.get(item);
						if (!before || !item.isConnected) continue;
						const now = item.getBoundingClientRect();
						const x = before.left - now.left;
						const y = before.top - now.top;
						if (item !== element) {
							if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
							item.animate(
								{ translate: [`${x}px ${y}px`, '0px 0px'] },
								{ duration: 200, easing: SETTLE },
							);
							continue;
						}
						// It stays above the ones it passes until it lands
						const { position, zIndex } = item.style;
						item.style.position = position || 'relative';
						item.style.zIndex = '10';
						item
							.animate(
								{ translate: [`${x}px ${y}px`, '0px 0px'], scale: [scale || '1', '1'] },
								{ duration: 280, easing: SETTLE },
							)
							.finished.catch(() => undefined)
							.then(() => {
								item.style.position = position;
								item.style.zIndex = zIndex;
							});
					}
				},
			};
		}

		container.addEventListener('pointerdown', handlePointerDown);
		return () => {
			container.removeEventListener('pointerdown', handlePointerDown);
			cancel?.();
		};
	};
}

/** Ends an item's move from an earlier drop, so its box is where it will stay */
function settle(item: HTMLElement) {
	for (const animation of item.getAnimations()) {
		// An endless animation (a skeleton's shimmer) can't be finished
		if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
	}
}

/** The nearest ancestor that scrolls up and down, or the page */
function findScroller(element: HTMLElement): Element {
	for (let el: HTMLElement | null = element; el; el = el.parentElement) {
		const { overflowY } = getComputedStyle(el);
		if (/auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight) return el;
	}
	return document.scrollingElement ?? document.documentElement;
}

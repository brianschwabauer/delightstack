<script lang="ts" module>
	export type PopoverPlacement =
		| 'top'
		| 'top-start'
		| 'top-end'
		| 'bottom'
		| 'bottom-start'
		| 'bottom-end'
		| 'left'
		| 'left-start'
		| 'left-end'
		| 'right'
		| 'right-start'
		| 'right-end';
	export type PopoverStrategy = 'fixed' | 'absolute';
	type Corner = 'tl' | 'tr' | 'br' | 'bl';
</script>

<script lang="ts">
	import { scale } from 'svelte/transition';
	import { backOut, backIn } from 'svelte/easing';
	import { focusTrap } from '@delightstack/utilities';
	import { tick, untrack, type Snippet } from 'svelte';
	import Portal from './Portal.svelte';
	import { watchClose } from './close-watcher.js';
	import { overlayOpenedSince, overlaysOpenedSoFar } from './overlay-stack.js';
	import { scrollbar } from './scrollbar.js';
	import { isTouchPress, isTyping, swallowPress } from './swallow-press.js';

	const propId = $props.id();
	let {
		/** The HTML element that the popover will be attached to */
		ref_element = $bindable() as HTMLElement | undefined,

		/** Whether the popover is currently open */
		opened = $bindable(false) as boolean,

		/** Where the popover should be attempted to be placed (it can move to fit on screen) */
		placement = 'bottom' as PopoverPlacement,

		/** How the item should be placed with css */
		strategy = 'fixed' as PopoverStrategy,

		/** Whether the 'arrow' pointing to the target element should be shown */
		arrow = true,

		/** The x position (in px) where the popover's ref_element/target is. This is used for context menu (right click) */
		x = undefined as number | undefined,

		/** The y position (in px) where the popover's ref_element/target is. This is used for context menu (right click) */
		y = undefined as number | undefined,

		/** Whether the popover should open when the ref element is hover overed */
		open_on_hover = false,

		/** Whether the popover should open when the ref element is clicked */
		open_on_click = false,

		/** Whether the popover should open when the ref element is focused (closes on blur) */
		open_on_focus = false,

		/** Whether the popover should close when clicked outside of the popover */
		close_on_outside_click = true,

		/** Whether the popover should close when a button like element is clicked inside of the popover */
		close_on_inside_click = false,

		/** Whether the popover should close when the escape key is pressed */
		close_on_escape_key = true,

		/** Whether the intial focus should not be set automatically when opening the popover */
		disable_initial_focus = false,

		/** The number of milliseconds that the popover wait before popping up. Only applies when 'open_on_hover' is true */
		hover_delay = 100,

		/**
		 * Whether the popover panel should be transparent — removes the background,
		 * border, shadow, padding, and arrow so inner content (e.g. a List) provides
		 * its own surface.
		 */
		transparent = false,

		/** Whether the popover should have less padding */
		dense = false,

		/** Whether the popover should have more padding */
		comfortable = false,

		/** The css amount (@example '0') of padding around the content, for content that runs to the edges */
		padding = undefined as string | undefined,

		/** The border radius of the popover */
		radius = undefined as string | undefined,

		/** The content shown in the element */
		children = undefined as undefined | Snippet,

		/** The id of the popover element */
		id = propId,

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** The css style string added to the component from the parent */
		style = '',
	} = $props();

	const ARROW_SIZE = 20;
	/** Half the arrow's visible base: the shape is 28px wide, shoulders included */
	const ARROW_HALF_BASE = 14;
	/**
	 * The arrow, pointing up, in a 28×10 box whose bottom row lies over the
	 * panel's 1px border. The edge runs along y = 9.5 at both ends — the
	 * border's own centre line — curves up into the slopes, and turns over a
	 * rounded tip.
	 *
	 * The fill is that outline closed 1.5px *inside* the panel, plus the whole
	 * border strip under the shape. Closing it exactly on the border's bottom
	 * edge left a hairline: the border is snapped to device pixels and the SVG
	 * is not, so at a fractional position the two anti-aliased edges each
	 * cover part of a pixel and some border shows through under the mouth.
	 * Overdrawing into the panel (surface on surface, invisible) hides all of
	 * it, and the stroke then draws the one edge.
	 */
	const ARROW_EDGE =
		'M0 9.5C4.6 9.5 7.4 8.4 9.5 5.8L12.3 2.2Q14 0.2 15.7 2.2L18.5 5.8C20.6 8.4 23.4 9.5 28 9.5';
	const ARROW_FILL = `${ARROW_EDGE}V11.5H0Z M0 9H28V11.5H0Z`;
	/** Minimum gap kept between the popover and the viewport edges when shifting */
	const VIEWPORT_MARGIN = 8;
	const OFFSET = 4;
	const OFFSET_WITH_ARROW = 12;
	const TRANSITION_IN_DURATION = 200;
	/** Reduced motion turns the pop (scale from 0.7 with overshoot) into a
	 * plain fade: `scale` with start 1 only animates opacity. */
	const reducedMotion = () =>
		typeof matchMedia !== 'undefined' &&
		matchMedia('(prefers-reduced-motion: reduce)').matches;
	const TRANSITION_OUT_DURATION = 150;

	let popoverElement = $state<HTMLElement | undefined>(undefined);
	let arrowElement = $state<HTMLElement | undefined>(undefined);
	let left = $state('0px');
	// Initial off-screen park depends only on the mount-time strategy; the
	// positioning code assigns `top` on every reposition afterwards.
	let top = $state(untrack(() => (strategy === 'fixed' ? '-1000px' : '0px')));
	let hitBoxLength = $state(0); // the total length of the hit box
	let hitBoxLengthA = $state(0); // the length of the long side of the trapezoid
	let hitBoxLengthB = $state(0); // the length of the short side of the trapezoid
	let hitBoxLengthZ = $state(0); // the length of the 'height' of the trapezoid
	let hitBoxOffsetA = $state(0); // How far the long side of the trapezoid is from the edge of the hit box
	let hitBoxOffsetB = $state(0); // How far the short side of the trapezoid is from the edge of the hit box
	let transformOrigin = $state(`top center`);
	let arrowX = $state('');
	let arrowY = $state('');
	// Seeded from the prop once; the positioning code recomputes it (flipping
	// when the preferred placement doesn't fit) on every reposition.
	let realPlacement = $state(untrack(() => placement));
	let forcedOpened = $state(false);
	let positioned = $state(false);
	let popoverIndex = $state(0);
	let shiftX = $state(0); // px the popover is nudged along x so the arrow can point at the target
	let shiftY = $state(0); // px the popover is nudged along y so the arrow can point at the target
	let cornerRadii = $state<Partial<Record<Corner, string>>>({}); // per-corner radius overrides (corner flattening)
	let baseRadiusCache: Partial<Record<Corner, number>> = {};

	const anchorOffset = $derived(arrow ? OFFSET_WITH_ARROW : OFFSET);

	const hitBoxShape = $derived.by(() => {
		const points: string[] = [];
		if (realPlacement.startsWith('bottom')) {
			points.push(`M${hitBoxOffsetA},${hitBoxLengthZ}`);
			points.push(`L${hitBoxOffsetB},0`);
			points.push(`l${hitBoxLengthB},0`);
			points.push(`L${hitBoxOffsetA + hitBoxLengthA},${hitBoxLengthZ}`);
			points.push(`L${hitBoxOffsetA},${hitBoxLengthZ}`);
		} else if (realPlacement.startsWith('top')) {
			points.push(`M${hitBoxOffsetA},0`);
			points.push(`L${hitBoxOffsetB},${hitBoxLengthZ}`);
			points.push(`l${hitBoxLengthB},0`);
			points.push(`L${hitBoxOffsetA + hitBoxLengthA},0`);
			points.push(`L${hitBoxOffsetA},0`);
		} else if (realPlacement.startsWith('left')) {
			points.push(`M0,${hitBoxOffsetA}`);
			points.push(`L${hitBoxLengthZ},${hitBoxOffsetB}`);
			points.push(`l0,${hitBoxLengthB}`);
			points.push(`L0,${hitBoxOffsetA + hitBoxLengthA}`);
			points.push(`L0,${hitBoxOffsetA}`);
		} else if (realPlacement.startsWith('right')) {
			points.push(`M${hitBoxLengthZ},${hitBoxOffsetA}`);
			points.push(`L0,${hitBoxOffsetB}`);
			points.push(`l0,${hitBoxLengthB}`);
			points.push(`L${hitBoxLengthZ},${hitBoxOffsetA + hitBoxLengthA}`);
			points.push(`L${hitBoxLengthZ},${hitBoxOffsetA}`);
		}
		return points.join(' ');
	});

	// Determine when the portal component should be shown
	// This is necessary because the portal component needs to exist while the popover is animating away
	let portalOpened = $state(false);
	let portalOpenedTimeout: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		clearTimeout(portalOpenedTimeout);
		if (opened) {
			portalOpened = true;
		} else {
			portalOpenedTimeout = setTimeout(() => {
				if (untrack(() => !opened)) portalOpened = false;
			}, TRANSITION_OUT_DURATION);
		}
	});

	// Show the popover with a small delay to trigger the intro animation to play
	let shown = $state(false);
	$effect(() => {
		if (opened) {
			// Reset arrow/corner state from a previous open before measuring anew
			baseRadiusCache = {};
			cornerRadii = {};
			shiftX = 0;
			shiftY = 0;
			flipped = false;
			crossed = null;
			fitHeight = undefined;
			// Closed again before the tick: stay hidden
			tick().then(() => {
				if (untrack(() => opened)) shown = true;
			});
		} else {
			shown = false;
		}
	});

	// Set anchor-name on ref_element before DOM update so CSS anchor positioning
	// resolves on first paint. Exactly one element may carry this popover's
	// anchor name at a time: with duplicates (e.g. after re-anchoring to a new
	// ref_element, or closing and reopening during the outro) the browser
	// resolves the anchor to the last duplicate in DOM order — the popover
	// visibly attaches to the wrong element. anchored_el tracks the current
	// holder so the previous one is always released first.
	let anchored_el: HTMLElement | null = null;
	$effect.pre(() => {
		if (shown && ref_element) {
			if (anchored_el && anchored_el !== ref_element) {
				anchored_el.style.removeProperty('anchor-name');
			}
			anchored_el = ref_element;
			ref_element.style.setProperty('anchor-name', `--popover-anchor-${id}`);
		}
	});

	/**
	 * Whether the popover goes on the other side of its target from
	 * `placement`. The CSS below already flips on its own through
	 * `position-try-fallbacks`, but the browser only takes a fallback that fits
	 * on both axes. A popover wider than the room beside its target sticks out
	 * on the cross axis wherever it goes (the shift in detectAndUpdate brings it
	 * back on screen), so the browser keeps the first placement and the popover
	 * hangs off the bottom of the screen. detectAndUpdate sets this from the
	 * main axis alone.
	 */
	let flipped = $state(false);
	/**
	 * A side placement (left or right) too wide for the room on either side of its
	 * target goes below it or above it instead, whichever has more room, rather than
	 * being shifted back on screen over the target.
	 */
	let crossed = $state<'top' | 'bottom' | null>(null);
	/** The placement the popover tries before flipping: `placement`, or its crossing */
	const basePlacement = $derived.by((): PopoverPlacement => {
		if (!crossed) return placement;
		const align = placement.split('-')[1];
		return `${crossed}${align ? `-${align}` : ''}` as PopoverPlacement;
	});
	/** A height cap for a popover too tall for the room on either side. */
	let fitHeight = $state<string | undefined>(undefined);
	const OPPOSITE_SIDE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
	const tryPlacement = $derived.by((): PopoverPlacement => {
		if (!flipped) return basePlacement;
		const [side, align] = basePlacement.split('-') as [
			keyof typeof OPPOSITE_SIDE,
			string?,
		];
		return `${OPPOSITE_SIDE[side]}${align ? `-${align}` : ''}` as PopoverPlacement;
	});

	// CSS anchor positioning style for real element path
	const anchorPositionStyle = $derived.by(() => {
		if (!ref_element) return '';
		const anchor = `--popover-anchor-${id}`;
		const parts = [`position: ${strategy}`, `position-anchor: ${anchor}`, 'inset: auto'];
		switch (tryPlacement) {
			case 'bottom':
				parts.push(
					`top: anchor(bottom)`,
					`justify-self: anchor-center`,
					`margin-top: ${anchorOffset}px`,
					`position-try-fallbacks: flip-block`,
				);
				break;
			case 'bottom-start':
				parts.push(
					`top: anchor(bottom)`,
					`left: anchor(left)`,
					`margin-top: ${anchorOffset}px`,
					`position-try-fallbacks: flip-block`,
				);
				break;
			case 'bottom-end':
				parts.push(
					`top: anchor(bottom)`,
					`right: anchor(right)`,
					`margin-top: ${anchorOffset}px`,
					`position-try-fallbacks: flip-block`,
				);
				break;
			case 'top':
				parts.push(
					`bottom: anchor(top)`,
					`justify-self: anchor-center`,
					`margin-bottom: ${anchorOffset}px`,
					`position-try-fallbacks: flip-block`,
				);
				break;
			case 'top-start':
				parts.push(
					`bottom: anchor(top)`,
					`left: anchor(left)`,
					`margin-bottom: ${anchorOffset}px`,
					`position-try-fallbacks: flip-block`,
				);
				break;
			case 'top-end':
				parts.push(
					`bottom: anchor(top)`,
					`right: anchor(right)`,
					`margin-bottom: ${anchorOffset}px`,
					`position-try-fallbacks: flip-block`,
				);
				break;
			case 'left':
				parts.push(
					`right: anchor(left)`,
					`align-self: anchor-center`,
					`margin-right: ${anchorOffset}px`,
					`position-try-fallbacks: flip-inline`,
				);
				break;
			case 'left-start':
				parts.push(
					`right: anchor(left)`,
					`top: anchor(top)`,
					`margin-right: ${anchorOffset}px`,
					`position-try-fallbacks: flip-inline`,
				);
				break;
			case 'left-end':
				parts.push(
					`right: anchor(left)`,
					`bottom: anchor(bottom)`,
					`margin-right: ${anchorOffset}px`,
					`position-try-fallbacks: flip-inline`,
				);
				break;
			case 'right':
				parts.push(
					`left: anchor(right)`,
					`align-self: anchor-center`,
					`margin-left: ${anchorOffset}px`,
					`position-try-fallbacks: flip-inline`,
				);
				break;
			case 'right-start':
				parts.push(
					`left: anchor(right)`,
					`top: anchor(top)`,
					`margin-left: ${anchorOffset}px`,
					`position-try-fallbacks: flip-inline`,
				);
				break;
			case 'right-end':
				parts.push(
					`left: anchor(right)`,
					`bottom: anchor(bottom)`,
					`margin-left: ${anchorOffset}px`,
					`position-try-fallbacks: flip-inline`,
				);
				break;
		}
		return parts.join('; ') + ';';
	});

	// Computed position style (anchor positioning for real elements, left/top for virtual)
	const positionStyle = $derived.by(() => {
		if (ref_element) return anchorPositionStyle;
		return `position: ${strategy}; left: ${left}; top: ${top};`;
	});

	const CORNER_PROPS: Record<Corner, string> = {
		tl: 'border-top-left-radius',
		tr: 'border-top-right-radius',
		br: 'border-bottom-right-radius',
		bl: 'border-bottom-left-radius',
	};

	/**
	 * Reads the popover's rendered corner radius in px (this includes the
	 * squircle doubling when `corner-shape: squircle` is supported). Cached per
	 * open: once a corner is flattened (or mid radius-transition) its computed
	 * value no longer reflects the base radius the clamp math needs.
	 */
	function readCornerRadius(corner: Corner): number {
		const cached = baseRadiusCache[corner];
		if (cached !== undefined) return cached;
		if (!popoverElement) return 0;
		const value = parseFloat(
			getComputedStyle(popoverElement).getPropertyValue(CORNER_PROPS[corner]),
		);
		const radius = Number.isFinite(value) ? value : 0;
		baseRadiusCache[corner] = radius;
		return radius;
	}

	/** The two popover corners on the edge the arrow sits on (start = top/left side first) */
	function edgeCornersFor(p: string): [Corner, Corner] {
		if (p.startsWith('bottom')) return ['tl', 'tr']; // arrow on the popover's top edge
		if (p.startsWith('top')) return ['bl', 'br']; // arrow on the bottom edge
		if (p.startsWith('right')) return ['tl', 'bl']; // arrow on the left edge
		return ['tr', 'br']; // placement 'left*' → arrow on the right edge
	}

	/**
	 * Resolves where the arrow may sit along a popover edge without its base
	 * invading the rounded corners. Preference order:
	 * 1. Leave the arrow at `ideal` (pointing at the target) when it already
	 *    sits on the straight segment of the edge.
	 * 2. Otherwise shift the whole popover along the edge (bounded by the
	 *    viewport) so the arrow clears the corner AND still points at the target.
	 * 3. If the viewport blocks shifting far enough, shave the invaded corner's
	 *    radius down exactly as much as needed so the arrow blends into a
	 *    flatter corner instead of overlapping the curve.
	 *
	 * Returns the arrow center in final (shifted) popover coordinates, the
	 * popover shift, and per-corner radius overrides (undefined = keep base).
	 */
	function resolveArrowAlongEdge(
		ideal: number, // ideal arrow center relative to the unshifted popover start edge
		length: number, // popover size along the edge
		startRadius: number,
		endRadius: number,
		shiftMin: number, // most negative popover shift the viewport allows
		shiftMax: number, // most positive popover shift the viewport allows
	): {
		arrow: number;
		shift: number;
		start_radius: number | undefined;
		end_radius: number | undefined;
	} {
		const minStart = startRadius + ARROW_HALF_BASE;
		const minEnd = length - endRadius - ARROW_HALF_BASE;
		const clamp = (value: number, low: number, high: number) =>
			Math.min(Math.max(value, low), high);
		// The least shift that lets the arrow clear the corners, kept inside
		// the viewport: staying on screen wins over the arrow (a popover wider
		// than the viewport keeps its start edge in view).
		const shift = clamp(
			clamp(0, ideal - minEnd, ideal - minStart),
			shiftMin,
			Math.max(shiftMin, shiftMax),
		);
		let arrow = ideal - shift;
		let start_radius: number | undefined;
		let end_radius: number | undefined;
		// Still too near a corner: flatten that corner under the arrow
		if (arrow < minStart) {
			start_radius = Math.max(0, arrow - ARROW_HALF_BASE);
			arrow = Math.max(ARROW_HALF_BASE, arrow);
		} else if (arrow > minEnd) {
			end_radius = Math.max(0, length - arrow - ARROW_HALF_BASE);
			arrow = Math.min(length - ARROW_HALF_BASE, arrow);
		}
		return { arrow, shift, start_radius, end_radius };
	}

	/**
	 * The least shift that keeps a box starting at `start` (unshifted, px) and
	 * `length` long inside `viewport` with VIEWPORT_MARGIN to spare. A box
	 * longer than the viewport keeps its start edge in view.
	 */
	function fitShift(start: number, length: number, viewport: number) {
		const shift_min = VIEWPORT_MARGIN - start;
		const shift_max = viewport - VIEWPORT_MARGIN - length - start;
		return Math.min(Math.max(0, shift_min), Math.max(shift_min, shift_max));
	}

	/** Builds the per-corner radius override map from a resolveArrowAlongEdge result */
	function cornerOverrides(
		start: Corner,
		end: Corner,
		startRadius: number | undefined,
		endRadius: number | undefined,
	): Partial<Record<Corner, string>> {
		const overrides: Partial<Record<Corner, string>> = {};
		if (startRadius !== undefined) overrides[start] = `${startRadius}px`;
		if (endRadius !== undefined) overrides[end] = `${endRadius}px`;
		return overrides;
	}

	function getTransformOrigin(p: string): string {
		if (p.startsWith('top')) return 'bottom center';
		if (p.startsWith('bottom')) return 'top center';
		if (p.startsWith('left')) return 'center right';
		if (p.startsWith('right')) return 'center left';
		return 'top center';
	}

	/**
	 * The popover's box as laid out (its anchored position plus the shift
	 * translate), with any running transform taken back out. Opening and
	 * closing scale the panel, and a plain getBoundingClientRect() taken
	 * mid-scale measures the shrunken box: the arrow shift computed from it
	 * on open differs from the one computed once the panel reaches full
	 * size, so the panel jumped sideways as it landed. The transform is a
	 * scale about transform-origin (plus any translation in the matrix), so
	 * it inverts exactly.
	 */
	function layoutRect(el: HTMLElement): DOMRect {
		const rect = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		if (!style.transform || style.transform === 'none') return rect;
		const { a, d, e, f } = new DOMMatrixReadOnly(style.transform);
		if (!a || !d) return rect;
		const [ox = 0, oy = 0] = style.transformOrigin.split(' ').map(parseFloat);
		return new DOMRect(
			rect.left - ox * (1 - a) - e,
			rect.top - oy * (1 - d) - f,
			rect.width / a,
			rect.height / d,
		);
	}

	/** Detects actual placement after CSS anchor positioning resolves, then updates arrow/transform-origin/hit-box */
	function detectAndUpdate() {
		if (!popoverElement || !ref_element) return;
		const popRect = layoutRect(popoverElement);
		const refRect = ref_element.getBoundingClientRect();

		// A side placement too wide for either side crosses to below or above (see
		// `crossed`), then measures again once it has moved
		const own_side = placement.split('-')[0];
		if (own_side === 'left' || own_side === 'right') {
			const too_wide =
				popRect.width > refRect.left - anchorOffset &&
				popRect.width > window.innerWidth - refRect.right - anchorOffset;
			const cross = too_wide
				? window.innerHeight - refRect.bottom >= refRect.top
					? 'bottom'
					: 'top'
				: null;
			if (cross !== crossed) {
				crossed = cross;
				flipped = false;
				requestAnimationFrame(() => detectAndUpdate());
				return;
			}
		}
		const base = basePlacement;

		// Flip to the other side when the popover doesn't fit on its own side
		// but does on the other (see `flipped`), then measure again once it
		// has moved
		const side = base.split('-')[0];
		const vertical = side === 'top' || side === 'bottom';
		// Its full height, as if nothing capped it (see `fitHeight`)
		const content = popoverElement.querySelector<HTMLElement>(':scope > .content');
		const size = vertical
			? popRect.height + (content ? content.scrollHeight - content.clientHeight : 0)
			: popRect.width;
		const room_before = (vertical ? refRect.top : refRect.left) - anchorOffset;
		const room_after =
			(vertical
				? window.innerHeight - refRect.bottom
				: window.innerWidth - refRect.right) - anchorOffset;
		const goes_after = side === 'bottom' || side === 'right';
		const own_room = goes_after ? room_after : room_before;
		const other_room = goes_after ? room_before : room_after;
		// Too tall for either side: the roomier one, scrolling inside
		const room = Math.max(own_room, other_room);
		fitHeight =
			vertical && size > room ? `${Math.max(room - VIEWPORT_MARGIN, 0)}px` : undefined;
		const flip = size > own_room && (size <= other_room || other_room > own_room);
		if (flip !== flipped) {
			flipped = flip;
			requestAnimationFrame(() => detectAndUpdate());
			return;
		}

		// Detect primary axis based on which side of the ref the popover ended up
		const suffix = base.includes('-') ? '-' + base.split('-')[1] : '';
		if (base.startsWith('bottom') || base.startsWith('top')) {
			const popMidY = (popRect.top + popRect.bottom) / 2;
			const refMidY = (refRect.top + refRect.bottom) / 2;
			realPlacement = ((popMidY > refMidY ? 'bottom' : 'top') +
				suffix) as PopoverPlacement;
		} else {
			const popMidX = (popRect.left + popRect.right) / 2;
			const refMidX = (refRect.left + refRect.right) / 2;
			realPlacement = ((popMidX > refMidX ? 'right' : 'left') +
				suffix) as PopoverPlacement;
		}

		transformOrigin = getTransformOrigin(realPlacement);

		const [edgeStart, edgeEnd] = edgeCornersFor(realPlacement);

		// Arrow positioning — keep the arrow base on the straight segment of the
		// edge (clear of the rounded corners): point at the target → shift the
		// popover so the arrow can point while clearing the corner → flatten the
		// invaded corner when the viewport blocks shifting.
		if (arrow && !transparent) {
			const startRadius = readCornerRadius(edgeStart);
			const endRadius = readCornerRadius(edgeEnd);
			if (realPlacement.startsWith('top') || realPlacement.startsWith('bottom')) {
				// Subtract the current shift so the math always works from the
				// popover's unshifted (CSS anchor) position and stays stable.
				const baseLeft = popRect.left - shiftX;
				const resolved = resolveArrowAlongEdge(
					refRect.left + refRect.width / 2 - baseLeft,
					popRect.width,
					startRadius,
					endRadius,
					VIEWPORT_MARGIN - baseLeft,
					window.innerWidth - VIEWPORT_MARGIN - popRect.width - baseLeft,
				);
				shiftX = resolved.shift;
				shiftY = 0;
				// The arrow element is ARROW_SIZE / 2 wide; offset so its visual
				// center (the tip) sits at the resolved coordinate.
				arrowX = `${resolved.arrow - ARROW_SIZE / 4}px`;
				arrowY = '';
				cornerRadii = cornerOverrides(
					edgeStart,
					edgeEnd,
					resolved.start_radius,
					resolved.end_radius,
				);
			} else {
				const baseTop = popRect.top - shiftY;
				const resolved = resolveArrowAlongEdge(
					refRect.top + refRect.height / 2 - baseTop,
					popRect.height,
					startRadius,
					endRadius,
					VIEWPORT_MARGIN - baseTop,
					window.innerHeight - VIEWPORT_MARGIN - popRect.height - baseTop,
				);
				shiftY = resolved.shift;
				// Too wide for either side of the target (a phone): over the
				// target rather than off screen
				shiftX = fitShift(popRect.left - shiftX, popRect.width, window.innerWidth);
				arrowY = `${resolved.arrow - ARROW_SIZE / 4}px`;
				arrowX = '';
				cornerRadii = cornerOverrides(
					edgeStart,
					edgeEnd,
					resolved.start_radius,
					resolved.end_radius,
				);
			}
		} else if (realPlacement.startsWith('top') || realPlacement.startsWith('bottom')) {
			// No arrow to keep on the target: only shift along the edge as far as
			// it takes to stay on screen (the browser never shifts an anchored box)
			shiftX = fitShift(popRect.left - shiftX, popRect.width, window.innerWidth);
			shiftY = 0;
		} else {
			shiftY = fitShift(popRect.top - shiftY, popRect.height, window.innerHeight);
			// Too wide for either side of the target (a phone): over the target
			// rather than off screen
			shiftX = fitShift(popRect.left - shiftX, popRect.width, window.innerWidth);
		}

		// Hit box for hover popovers
		if (open_on_hover && !untrack(() => forcedOpened)) {
			const borderRadius = Math.max(
				readCornerRadius(edgeStart),
				readCornerRadius(edgeEnd),
			);
			if (realPlacement.startsWith('top') || realPlacement.startsWith('bottom')) {
				hitBoxLengthZ = Math.min(16, refRect.height / 2) + anchorOffset;
				hitBoxLength = popoverElement.clientWidth;
				hitBoxLengthA = popoverElement.clientWidth - borderRadius * 2;
				hitBoxLengthB = refRect.width;
				hitBoxOffsetA = borderRadius;
				hitBoxOffsetB = refRect.x - popRect.x;
			} else {
				hitBoxLengthZ = Math.min(16, refRect.width / 2) + anchorOffset;
				hitBoxLength = popoverElement.clientHeight;
				hitBoxLengthA = popoverElement.clientHeight - borderRadius * 2;
				hitBoxLengthB = refRect.height;
				hitBoxOffsetA = borderRadius;
				hitBoxOffsetB = refRect.y - popRect.y;
			}
		}

		positioned = true;
	}

	/** Position calculation for virtual reference (context menu) — one-shot, no autoUpdate */
	function calculateVirtualPosition() {
		if (!popoverElement || typeof x !== 'number' || typeof y !== 'number') return;

		const popRect = layoutRect(popoverElement);
		const vw = window.innerWidth;
		const vh = window.innerHeight;

		let calcX = x;
		let calcY = y + anchorOffset;
		let calcPlacement = placement;

		// Flip vertically if overflows bottom
		if (calcY + popRect.height > vh && y - popRect.height - anchorOffset > 0) {
			calcY = y - popRect.height - anchorOffset;
			const suffix = placement.includes('-') ? '-' + placement.split('-')[1] : '';
			calcPlacement = ('top' + suffix) as PopoverPlacement;
		}

		// Clamp to viewport
		calcX = Math.max(
			VIEWPORT_MARGIN,
			Math.min(calcX, vw - popRect.width - VIEWPORT_MARGIN),
		);
		calcY = Math.max(
			VIEWPORT_MARGIN,
			Math.min(calcY, vh - popRect.height - VIEWPORT_MARGIN),
		);

		realPlacement = calcPlacement;
		transformOrigin = getTransformOrigin(calcPlacement);

		// Arrow positioning — same clamp → shift → corner-flatten cascade as the
		// real-element path, except the shift is folded straight into the
		// popover's position (this path is one-shot, no translate needed).
		if (arrow && !transparent) {
			const [edgeStart, edgeEnd] = edgeCornersFor(realPlacement);
			if (realPlacement.startsWith('top') || realPlacement.startsWith('bottom')) {
				const resolved = resolveArrowAlongEdge(
					x - calcX,
					popRect.width,
					readCornerRadius(edgeStart),
					readCornerRadius(edgeEnd),
					VIEWPORT_MARGIN - calcX,
					vw - VIEWPORT_MARGIN - popRect.width - calcX,
				);
				calcX += resolved.shift;
				arrowX = `${resolved.arrow - ARROW_SIZE / 4}px`;
				arrowY = '';
				cornerRadii = cornerOverrides(
					edgeStart,
					edgeEnd,
					resolved.start_radius,
					resolved.end_radius,
				);
			} else {
				const resolved = resolveArrowAlongEdge(
					y - calcY,
					popRect.height,
					readCornerRadius(edgeStart),
					readCornerRadius(edgeEnd),
					VIEWPORT_MARGIN - calcY,
					vh - VIEWPORT_MARGIN - popRect.height - calcY,
				);
				calcY += resolved.shift;
				arrowY = `${resolved.arrow - ARROW_SIZE / 4}px`;
				arrowX = '';
				cornerRadii = cornerOverrides(
					edgeStart,
					edgeEnd,
					resolved.start_radius,
					resolved.end_radius,
				);
			}
		}

		left = `${calcX}px`;
		top = `${calcY}px`;
		positioned = true;
	}

	// Positioning effect — detects actual placement for arrow/transform-origin/hit-box
	$effect(() => {
		if (!shown || !popoverElement) return;
		// oxlint-disable-next-line no-unused-expressions
		placement; // re-run when placement changes (so the arrow location gets update dynamically)

		if (ref_element) {
			// Real element path: CSS anchor positioning handles layout, we just detect the result
			const el = ref_element;
			const popEl = popoverElement;
			const onUpdate = () => untrack(() => detectAndUpdate());
			const rafId = requestAnimationFrame(onUpdate);
			// Re-measure once the intro scale transition settles — rects read while
			// the popover is still scaling are smaller than the final layout box.
			const settleTimeout = setTimeout(onUpdate, TRANSITION_IN_DURATION + 50);

			window.addEventListener('scroll', onUpdate, true);
			window.addEventListener('resize', onUpdate);

			const resizeObserver = new ResizeObserver(onUpdate);
			resizeObserver.observe(popEl);
			resizeObserver.observe(el);

			return () => {
				cancelAnimationFrame(rafId);
				clearTimeout(settleTimeout);
				window.removeEventListener('scroll', onUpdate, true);
				window.removeEventListener('resize', onUpdate);
				resizeObserver.disconnect();
			};
		} else {
			// Virtual reference path (context menu) — one-shot JS positioning
			untrack(() => calculateVirtualPosition());
		}
	});

	// Close the popover when clicked outside. The focus trap closes it too, but only
	// while it is on: it is off for hover- and focus-opened popovers, and leaves
	// click-opened ones to this.
	$effect(() => {
		if (!opened || !close_on_outside_click) return;
		function onDocumentPointerDown(e: PointerEvent) {
			if (!popoverElement || !opened) return;
			let el = e.target as HTMLElement | null | undefined;
			while (el) {
				if (
					el === popoverElement ||
					el === ref_element ||
					(el.classList.contains('portal') && el.id === 'portal_' + id)
				) {
					return;
				}
				el = el.parentElement;
			}
			let highestPopoverIndex = -1;
			document.querySelectorAll('[data-popover-index]').forEach((el) => {
				highestPopoverIndex = Math.max(
					highestPopoverIndex,
					+((el as HTMLElement).dataset.popoverIndex || '0'),
				);
			});
			if (highestPopoverIndex <= popoverIndex) {
				opened = false;
				forcedOpened = false;
			}
		}
		// Delay adding the listener to avoid catching the click that opened the popover
		const timeout = setTimeout(() => {
			document.addEventListener('pointerdown', onDocumentPointerDown);
		}, 0);
		return () => {
			clearTimeout(timeout);
			document.removeEventListener('pointerdown', onDocumentPointerDown);
		};
	});

	/**
	 * With a finger or a pen, the press that closes a click-opened popover only closes it:
	 * nothing under it is clicked, and a page that acts on `pointerdown` (a canvas) never
	 * sees it. A finger covers what it is about to hit, so a dismissing tap used to press
	 * whatever lay there. The trigger still toggles, a press on another open popover (the
	 * menu this one hangs off) still counts there, and one on a dialog opened since is
	 * that dialog's. A peek (opened by hover or focus) and a list under the field being
	 * typed in close along with whatever is pressed, and so does everything with a mouse.
	 */
	$effect(() => {
		if (!opened || !close_on_outside_click) return;
		const mark = overlaysOpenedSoFar();
		function onPress(e: PointerEvent) {
			if (!e.isPrimary || !isTouchPress(e)) return;
			if (!opened || !popoverElement) return;
			if ((open_on_hover || open_on_focus) && !forcedOpened) return;
			if (disable_initial_focus && ref_element && isTyping()) return;
			const path = e.composedPath();
			if (path.includes(popoverElement) || (ref_element && path.includes(ref_element)))
				return;
			let highest = -1;
			const open_ones = document.querySelectorAll<HTMLElement>('[data-popover-index]');
			for (const el of Array.from(open_ones)) {
				if (path.includes(el)) return;
				highest = Math.max(highest, +(el.dataset.popoverIndex || '0'));
			}
			if (highest > popoverIndex || overlayOpenedSince(mark)) return;
			swallowPress(e);
			willOpen = false;
			opened = false;
			forcedOpened = false;
			stopMouseDownListener();
		}
		// Not before the press that opened it is over
		const timeout = setTimeout(() =>
			window.addEventListener('pointerdown', onPress, true),
		);
		return () => {
			clearTimeout(timeout);
			window.removeEventListener('pointerdown', onPress, true);
		};
	});

	// Android's Back closes an open popover instead of leaving the page (see
	// `watchClose`). One that ignores Escape ignores Back too.
	$effect(() => {
		if (!opened || !close_on_escape_key) return;
		return untrack(() =>
			watchClose(() => {
				opened = false;
				forcedOpened = false;
			}),
		);
	});

	// Handle the popover opening and closing when the ref element is hovered over
	let stopMouseDownListener = () => {};
	let stopMouseMoveListener = () => {};
	let refListeners: Array<() => void> = [];
	/** The trigger this popover gave a tabindex to (open_on_focus), if any */
	let tabindex_owner: HTMLElement | undefined;
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;
	function stopRefListeners() {
		refListeners.forEach((destroy) => destroy());
		refListeners = [];
	}
	function stopListeners() {
		stopRefListeners();
		stopMouseDownListener();
		stopMouseMoveListener();
	}
	let willOpen = false;

	/** Handles when a mouse moves (after the popoever has been opened on hover). Used to close popover when moved off */
	function onMouseMove(e: MouseEvent) {
		if (!ref_element) return;
		if (untrack(() => forcedOpened)) return stopMouseMoveListener();
		let el = e.target as HTMLElement | null | undefined;
		let isHoveringOverPopover = false;
		if (el && !el.classList.contains('popover-hit-box')) {
			while (el) {
				if (
					el === popoverElement ||
					el === ref_element ||
					el.classList.contains('popover-hit-shape')
				) {
					isHoveringOverPopover = true;
					break;
				}
				el = el?.parentElement;
			}
		}
		if (isHoveringOverPopover) {
			if (!willOpen) willOpen = true;
			return;
		}
		if (untrack(() => !opened)) portalOpened = false;
		opened = false;
		willOpen = false;
		stopMouseMoveListener();
		clearTimeout(debounceTimer);
	}

	/** Handles when the user clicks outside the popover (and thus is should close) */
	function onPointerDown(e: MouseEvent) {
		let el = e.target as HTMLElement | null | undefined;
		let isOutsideClick = true;
		while (el) {
			if (
				el === popoverElement ||
				el === ref_element ||
				(el.classList.contains('portal') && el.id === 'portal_' + id)
			) {
				isOutsideClick = false;
				break;
			}
			el = el?.parentElement;
		}
		let highestPopoverIndex = -1;
		document.querySelectorAll('[data-popover-index]').forEach((el) => {
			highestPopoverIndex = Math.max(
				highestPopoverIndex,
				+((el as HTMLElement).dataset.popoverIndex || '0'),
			);
		});
		if (isOutsideClick && highestPopoverIndex <= popoverIndex) {
			opened = false;
			willOpen = false;
			forcedOpened = false;
			stopMouseDownListener();
		}
	}

	/** Handles when the mouse enters the popover's target/trigger element. Used to open the popover on hover */
	function onRefElementMouseEnter(e: MouseEvent) {
		willOpen = false;
		clearTimeout(debounceTimer);
		if (untrack(() => forcedOpened)) return stopMouseMoveListener();
		if (!ref_element) {
			opened = false;
			forcedOpened = false;
			return;
		}
		debounceTimer = setTimeout(() => {
			if (untrack(() => forcedOpened)) return;
			if (untrack(() => opened)) return;
			if (!willOpen) return;
			opened = true;
		}, hover_delay);
		portalOpened = true;
		willOpen = true;
		document.addEventListener('mousemove', onMouseMove);
		stopMouseMoveListener = () => {
			document.removeEventListener('mousemove', onMouseMove);
		};
	}

	/**
	 * Prevents the pointer down event from propagating
	 * This prevents other mousedown events like the ripple effect from firing on a parent element
	 */
	function onRefElementPointerUp(e: PointerEvent) {
		e.preventDefault();
		e.stopPropagation();
	}

	/** Handles when the user clicks on the popover's target/trigger element. Used to force open the popover */
	function onRefElementClick(e: MouseEvent) {
		let el = e.target as HTMLElement | null | undefined;

		// Check if the hit box shape was clicked. If so, we need to check if the click would have hit the trigger element
		if (el && el.classList.contains('popover-hit-shape')) {
			el.style.pointerEvents = 'none';
			let triggerEl = document.elementFromPoint(e.clientX, e.clientY);
			let isRefElement = false;
			while (triggerEl) {
				if (triggerEl === ref_element) {
					isRefElement = true;
					break;
				}
				triggerEl = triggerEl.parentElement;
			}
			el.style.removeProperty('pointer-events');
			if (!isRefElement) return;
		}
		e.preventDefault();
		e.stopPropagation();
		e.stopImmediatePropagation();

		if (untrack(() => opened) && untrack(() => forcedOpened)) {
			willOpen = false;
			opened = false;
			forcedOpened = false;
			stopMouseDownListener();
			return;
		}
		forcedOpened = true;
		willOpen = true;
		opened = true;
		document.addEventListener('pointerdown', onPointerDown);
		stopMouseDownListener = () => {
			document.removeEventListener('pointerdown', onPointerDown);
		};
	}

	/**
	 * Escape closes an open popover on keydown and is consumed there, so a dialog or
	 * sheet the popover sits in (which listens for Escape on keydown) stays open.
	 * Pressed while the popover is closed, it is left for whatever is underneath.
	 */
	function onEscapeKeyDown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented || !untrack(() => opened)) return;
		// The panel listens too, so the prop is checked here, not only where the
		// trigger's listener is added
		if (!close_on_escape_key) return;
		opened = false;
		forcedOpened = false;
		e.preventDefault();
		e.stopPropagation();
	}

	/** Handles when the user presses enter/space when the trigger element is focused */
	function onRefElementKeyUp(e: KeyboardEvent) {
		// We should ignore events that are on button like elements
		// because they will trigger the click event (which will toggle the popover)
		// If this also runs, it will toggle the popover twice
		const isButtonLike =
			e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement;
		if (!isButtonLike && (e.key === 'Enter' || e.key === ' ')) {
			if (untrack(() => forcedOpened)) {
				opened = !untrack(() => opened);
				forcedOpened = !untrack(() => opened);
			} else {
				forcedOpened = true;
			}
			e.preventDefault();
			e.stopPropagation();
		}
	}

	/** Handles when the trigger element is no longer in focus and thus should be closed (if open) */
	function onRefElementBlur(e: FocusEvent) {
		const trigger = e.currentTarget as HTMLElement;
		trigger.removeEventListener('blur', onRefElementBlur);
		trigger.removeEventListener('keyup', onRefElementKeyUp);
		trigger.removeEventListener('keydown', onEscapeKeyDown);
		if (untrack(() => forcedOpened)) return;
		if (!untrack(() => opened)) return;
		opened = false;
	}

	/** Handles when the trigger element is focused. If so, the panel will be opened if open_on_focus is true */
	function onRefElementFocus(e: FocusEvent) {
		const trigger = e.currentTarget as HTMLElement;
		trigger.addEventListener('blur', onRefElementBlur);
		if (close_on_escape_key) {
			trigger.addEventListener('keyup', onRefElementKeyUp);
			trigger.addEventListener('keydown', onEscapeKeyDown);
		}
		if (untrack(() => forcedOpened)) return;
		if (untrack(() => opened)) return;
		portalOpened = true;
		tick().then(() => {
			// Delay opening the popover by a frame so the the animation in effect will work.
			// A trigger that lost focus in the meantime has nothing to open for.
			if (document.activeElement === trigger) opened = true;
		});
	}

	// Add event listeners when the ref_element is set
	$effect(() => {
		// The element they are added to, so cleanup takes them off that one even
		// after ref_element has moved on to another trigger
		const trigger = ref_element;
		if (!trigger || (!open_on_hover && !open_on_click && !open_on_focus)) return;
		stopListeners();
		if (open_on_hover) {
			trigger.addEventListener('mouseenter', onRefElementMouseEnter);
		} else {
			trigger.removeEventListener('mouseenter', onRefElementMouseEnter);
		}
		if (open_on_click) {
			trigger.addEventListener('click', onRefElementClick);
			trigger.addEventListener('pointerup', onRefElementPointerUp);
		} else {
			trigger.removeEventListener('click', onRefElementClick);
		}
		if (open_on_focus) {
			trigger.addEventListener('focus', onRefElementFocus);
			// Only a trigger that isn't focusable yet gets a tabindex, and only that
			// one is taken away again: an author's own tabindex stays put
			if (!trigger.hasAttribute('tabindex')) {
				trigger.tabIndex = 0;
				tabindex_owner = trigger;
			}
		} else {
			if (close_on_escape_key) {
				trigger.addEventListener('keyup', onRefElementKeyUp);
				trigger.addEventListener('keydown', onEscapeKeyDown);
			} else {
				trigger.removeEventListener('keyup', onRefElementKeyUp);
				trigger.removeEventListener('keydown', onEscapeKeyDown);
			}
			trigger.removeEventListener('focus', onRefElementFocus);
			if (tabindex_owner === trigger) {
				trigger.removeAttribute('tabindex');
				tabindex_owner = undefined;
			}
		}
		refListeners.push(
			() => trigger.removeEventListener('mouseenter', onRefElementMouseEnter),
			() => trigger.removeEventListener('click', onRefElementClick),
			() => trigger.removeEventListener('pointerup', onRefElementPointerUp),
			() => trigger.removeEventListener('focus', onRefElementFocus),
			() => trigger.removeEventListener('blur', onRefElementBlur),
			() => trigger.removeEventListener('keyup', onRefElementKeyUp),
			() => trigger.removeEventListener('keydown', onEscapeKeyDown),
			() => {
				if (tabindex_owner !== trigger) return;
				trigger.removeAttribute('tabindex');
				tabindex_owner = undefined;
			},
		);
		return () => stopListeners();
	});

	// A click-opened popover is a disclosure: its trigger says whether it is open and
	// which element it opens. Attributes the trigger already had (a Button with a
	// `menu` sets its own aria-expanded) are kept on cleanup.
	$effect(() => {
		const trigger = ref_element;
		if (!trigger || !open_on_click) return;
		const had_expanded = trigger.hasAttribute('aria-expanded');
		const had_controls = trigger.hasAttribute('aria-controls');
		if (!had_controls) trigger.setAttribute('aria-controls', id);
		return () => {
			if (!had_expanded) trigger.removeAttribute('aria-expanded');
			if (!had_controls) trigger.removeAttribute('aria-controls');
		};
	});
	$effect(() => {
		if (ref_element && open_on_click) {
			ref_element.setAttribute('aria-expanded', opened ? 'true' : 'false');
		}
	});

	// Remove any remaining document listeners and pending timers on unmount
	$effect(() => {
		return () => {
			clearTimeout(portalOpenedTimeout);
			clearTimeout(debounceTimer);
			stopListeners();
		};
	});

	$effect.pre(() => {
		if (!portalOpened || !shown) return;
		let highestIndex = -1;
		document.querySelectorAll('[data-popover-index]').forEach((el) => {
			highestIndex = Math.max(
				highestIndex,
				+((el as HTMLElement).dataset.popoverIndex || '0'),
			);
		});
		popoverIndex = highestIndex + 1;
	});

	/**
	 * Where the panel is portaled, picked as it opens. CSS anchor positioning
	 * only takes a trigger inside a fixed or absolute element when that element
	 * comes before the panel in the document: with the trigger in such an
	 * element appended to <body> after `.portals` (a toolbar or a dialog
	 * portaled to <body> once a popover had opened), the panel lost its anchor
	 * and dropped to the bottom of the page. So the panel goes to the end of
	 * <body> when the trigger sits after `.portals`, and into `.portals`
	 * otherwise.
	 */
	function portalMount(): HTMLElement | string {
		const ref = untrack(() => ref_element);
		const portals = document.querySelector('.portals');
		if (!ref || !portals || portals.contains(ref)) return '.portals';
		return portals.compareDocumentPosition(ref) & Node.DOCUMENT_POSITION_FOLLOWING
			? document.body
			: '.portals';
	}
</script>

{#snippet popover()}
	{#if shown}
		<div
			class="popover {class_name}"
			class:positioned
			class:transparent
			class:dense
			class:comfortable
			class:padded={padding !== undefined}
			style:--_padding={padding}
			bind:this={popoverElement}
			style="{style}; {positionStyle}"
			style:--popover-radius={radius}
			style:transform-origin={transformOrigin}
			style:translate={shiftX || shiftY ? `${shiftX}px ${shiftY}px` : undefined}
			style:max-height={fitHeight}
			style:border-top-left-radius={cornerRadii.tl}
			style:border-top-right-radius={cornerRadii.tr}
			style:border-bottom-right-radius={cornerRadii.br}
			style:border-bottom-left-radius={cornerRadii.bl}
			{id}
			data-popover-index={popoverIndex}
			role="presentation"
			{@attach focusTrap({
				// Hover- and focus-opened popovers are peeks, not dialogs: they must
				// never take focus away from where the user is working (a tooltip
				// that grabs the caret mid-typing is the classic bug).
				// Off as soon as it closes, not when its outro ends: a trap left up
				// for the outro pulled focus back from wherever the closing click
				// put it. Reopened mid-outro, the trap comes back once the panel is
				// no longer inert, so it focuses the first item, not the panel.
				enabled: opened && !open_on_focus && !open_on_hover,
				// A menu that marks its current choice (a ListItem's `active`) opens on
				// it, as a native select does; otherwise the trap's default, the first
				// control
				initialFocus: disable_initial_focus
					? false
					: () =>
							popoverElement?.querySelector<HTMLElement>(
								'[aria-current]:not([aria-current="false"])',
							) ?? undefined,
				clickOutsideDeactivates: (e) => {
					if ((e as MouseEvent).button === 2) return false; // Ignore right clicks
					if (!close_on_outside_click) return false;
					if (open_on_click) return false;
					let el = e.target as HTMLElement | null | undefined;
					while (el) {
						if ((ref_element && el === ref_element) || el === popoverElement)
							return false;
						el = el.parentElement;
					}
					return true;
				},
				escapeDeactivates: false,
				returnFocusOnDeactivate: true,
				// Focus goes back to the trigger, unless closing put it on something
				// else outside: the field a click outside landed in, or what a menu
				// item focused
				setReturnFocus: (noted) => {
					const focused = document.activeElement;
					const moved_out =
						!!focused && focused !== document.body && !popoverElement?.contains(focused);
					return moved_out ? false : noted;
				},
				allowOutsideClick: true,
				onDeactivate: () => {
					if (opened) opened = false;
					if (forcedOpened) forcedOpened = false;
					stopMouseDownListener();
				},
			})}
			onkeydown={onEscapeKeyDown}
			onclick={(e) => {
				if (!close_on_inside_click) return;
				let element = e.target as HTMLElement;
				let isButtonLike = false;
				while (element) {
					if (element.tagName === 'BUTTON' || element.tagName === 'A') {
						isButtonLike = true;
						break;
					}
					element = element.parentElement as HTMLElement;
				}
				if (isButtonLike && opened) opened = false;
			}}
			in:scale={{
				start: reducedMotion() ? 1 : 0.7,
				easing: backOut,
				duration: TRANSITION_IN_DURATION,
			}}
			out:scale={{
				start: reducedMotion() ? 1 : 0.7,
				easing: backIn,
				duration: TRANSITION_OUT_DURATION,
			}}
			onoutroend={() => {
				// The anchor must survive the outro (it still positions the leaving
				// panel), but only release it if the popover didn't reopen meanwhile
				// — clearing the live anchor would detach the new panel.
				if (!shown && anchored_el) {
					anchored_el.style.removeProperty('anchor-name');
					anchored_el = null;
				}
			}}>
			<div class="content" {@attach scrollbar()}>
				{#if children}{@render children()}{/if}
			</div>
			{#if arrow}
				<div
					class="arrow"
					class:bottom={realPlacement.startsWith('top')}
					class:top={realPlacement.startsWith('bottom')}
					class:left={realPlacement.startsWith('right')}
					class:right={realPlacement.startsWith('left')}
					bind:this={arrowElement}
					style:--arrow-size={`${ARROW_SIZE}px`}
					style:left={arrowX}
					style:top={arrowY}>
					<!-- One shape, stroked once (CO-14): the fill covers the panel's
					     border under the arrow's mouth, and the stroke is a separate
					     open path that runs only along the outer edge, so no seam is
					     drawn across the mouth or under the tip. -->
					<svg viewBox="0 0 28 10" width="28" height="10" aria-hidden="true">
						<path class="arrow-fill" d={ARROW_FILL} />
						<path class="arrow-edge" d={ARROW_EDGE} />
					</svg>
				</div>
			{/if}
			{#if open_on_hover && !forcedOpened}
				<svg
					xmlns="http://www.w3.org/2000/svg"
					class="popover-hit-box"
					width={realPlacement.startsWith('bottom') || realPlacement.startsWith('top')
						? hitBoxLength
						: hitBoxLengthZ}
					height={realPlacement.startsWith('bottom') || realPlacement.startsWith('top')
						? hitBoxLengthZ
						: hitBoxLength}
					viewBox={realPlacement.startsWith('bottom') || realPlacement.startsWith('top')
						? `0 0 ${hitBoxLength} ${hitBoxLengthZ}`
						: `0 0 ${hitBoxLengthZ} ${hitBoxLength}`}
					style:pointer-events="none"
					style:position="absolute"
					style:top={realPlacement.startsWith('top')
						? '100%'
						: realPlacement.startsWith('bottom')
							? ''
							: '0px'}
					style:bottom={realPlacement.startsWith('bottom') ? '100%' : ''}
					style:left={realPlacement.startsWith('left')
						? '100%'
						: realPlacement.startsWith('right')
							? ''
							: '0px'}
					style:right={realPlacement.startsWith('right') ? '100%' : ''}>
					<path
						class="popover-hit-shape"
						onclick={onRefElementClick}
						role="presentation"
						d={hitBoxShape}
						fill="transparent">
					</path>
				</svg>
			{/if}
		</div>
	{/if}
{/snippet}

{#if strategy === 'fixed'}
	{#if portalOpened}
		<Portal id="portal_{id}" target={portalMount()}>{@render popover()}</Portal>
	{/if}
{:else}
	{@render popover()}
{/if}

<style>
	.popover-hit-box {
		pointer-events: none;
	}
	.popover-hit-shape {
		pointer-events: all;
	}
	.popover {
		--color-bg: var(--color-surface);
		--layer: var(--layer-popover);
		--easing: var(--ease-spring);
		/* Clamp the radius so an over-rounded --popover-radius (or --radius-xl)
		   can't turn the panel into a blob — see --radius-cap. The corner
		   flattening reads the computed corner radius, so it picks this up too. */
		--_radius: min(var(--popover-radius, var(--radius-xl)), var(--radius-cap, 40px));
		/* Under another name, so a list inside can take it (see below) */
		--_popover-radius: var(--_radius);
		z-index: var(--layer);
		background-color: var(--color-surface, var(--color-bg));
		border: 1px solid var(--color-border, transparent);
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		/* Light mode: a real drop shadow lifts the panel off the page. Dark mode:
		 * the --shadow-md token resolves to transparent (dark shadows are
		 * invisible on dark surfaces), so the border above is what separates the
		 * panel from the page. */
		box-shadow: var(--shadow-md);
		max-width: calc(100vw - 1rem);
		max-height: calc(100vh - 1rem);
		/* Smooth the dynamic corner flattening (arrow-near-corner fallback) so a
		 * radius change while open never pops. Everything else stays untransitioned. */
		transition: border-radius 150ms ease;
		overflow: visible;
		.content {
			padding: 1rem 1.25rem;
			overflow: auto;
			overscroll-behavior: contain;
			max-height: inherit;
			max-width: inherit;
			border-radius: inherit;
			@supports (corner-shape: squircle) {
				corner-shape: inherit;
			}
		}
		&.dense .content {
			padding: 0.5rem 0.75rem;
		}
		&.comfortable .content {
			padding: 1.5rem 2rem;
		}
		&.padded .content {
			padding: var(--_padding);
		}
		/* When the popover hosts a top-level list, drop the inner padding so its
		 * items run edge-to-edge (a list reads as the menu, not content inside a
		 * padded card). The list comes from another component → matched with
		 * :global. */
		&:has(> .content > :global(ul.list:only-child)) .content {
			padding: 0;
		}
		/* That list is the panel now, so it takes the panel's radius: its
		 * items' highlights are inset from it and drawn concentric with it. A
		 * dense list otherwise keeps its own smaller radius, and the first and
		 * last highlights come out tighter than the panel's corners. */
		.content > :global(ul.list:only-child),
		.content > :global(ul.list:only-child > li) {
			--_radius: var(--_popover-radius);
		}
		/* A menu's corners follow its rows, not the token. A squircle's radius
		 * is capped at half its box, and the token's radius doubled for the
		 * squircle is more than half a row's highlight — so the highlight in a
		 * corner row comes out tighter than the panel around it, and the panel
		 * reads too round. The panel takes the row's corner plus the gap
		 * between them (outside = inside + gap: half the row's highlight, then
		 * the inset and the 1px border), and the rows take the panel's corner
		 * less that gap, so a taller row stays concentric too. */
		@supports (corner-shape: squircle) {
			&:has(> .content > :global(ul.list:only-child)) {
				--_list-row: var(--list-row, 3rem);
				--_list-inset: 6px;
				--_menu-corner: min(
					calc(var(--_radius) * var(--squircle-ratio, 2)),
					calc((var(--_list-row) - 2px) / 2 + var(--_list-inset) + 1px)
				);
				border-radius: var(--_menu-corner);
			}
			&:has(> .content > :global(ul.list.dense:only-child)) {
				--_list-row: var(--list-row-dense, 2.5rem);
				--_list-inset: 4px;
			}
			&:has(> .content > :global(ul.list.comfortable:only-child)) {
				--_list-row: var(--list-row-comfortable, 3.5rem);
				--_list-inset: 8px;
			}
			.content > :global(ul.list:only-child) {
				--_radius: calc(var(--_menu-corner) / var(--squircle-ratio, 2));
			}
			.content > :global(ul.list:only-child > li) {
				--_radius: calc(
					(var(--_menu-corner) - var(--_list-inset) - 1px) / var(--squircle-ratio, 2) +
						var(--_list-inset)
				);
			}
		}
		/* A list used as a menu reads as one set of choices: no hairline between
		 * every item (the hover highlight already separates the row in play). */
		& > .content > :global(ul.list) {
			--list-separator: transparent;
		}
		/* If that list provides its OWN surface (`filled`/`outline`), also drop
		 * the popover's background + border so the list surface takes over
		 * (otherwise a double surface). A plain (transparent) list instead keeps
		 * the popover's surface as its background. */
		&:has(> .content > :global(ul.list:is(.filled, .outline):only-child)) {
			background-color: transparent;
			border-color: transparent;
		}
		/* Transparent panel: hand the surface entirely to the inner content. */
		&.transparent {
			background-color: transparent;
			border-color: transparent;
			box-shadow: none;
		}
		&.transparent .content {
			padding: 0;
		}
		&.transparent .arrow {
			display: none;
		}
		.arrow {
			position: absolute;
			pointer-events: none;
			width: calc(var(--arrow-size) / 2);
			height: calc(var(--arrow-size) / 2);
			top: calc(var(--arrow-size) / -2);
			&.bottom {
				top: 100%;
				transform: rotate(180deg);
			}
			&.left {
				right: 100%;
				transform: rotate(270deg);
			}
			&.right {
				left: 100%;
				transform: rotate(90deg);
			}
			/* Centred on the element (which the positioning code places by its
			 * 10px box) and sitting on its bottom edge: the shape's last row is
			 * the panel's border, which the fill hides under the mouth. */
			svg {
				position: absolute;
				left: calc(50% - 14px);
				bottom: 0;
				display: block;
				overflow: visible;
			}
			.arrow-fill {
				fill: var(--color-surface, var(--color-bg));
			}
			.arrow-edge {
				fill: none;
				stroke: var(--color-border, transparent);
				stroke-width: 1;
			}
		}
	}
</style>

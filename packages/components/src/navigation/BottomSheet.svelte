<script lang="ts">
	import { type Snippet, tick, untrack } from 'svelte';
	import {
		focusTrap,
		lockBodyScroll,
		type FocusTrapOptions,
	} from '@delightstack/utilities';
	import { portal } from '../actions/Portal.svelte';
	import { scrollbar } from '../actions/scrollbar.js';
	import { watchClose } from '../actions/close-watcher.js';
	import { registerOverlay } from '../actions/overlay-stack.js';

	/**
	 * A snap point expressed either as a fraction of the viewport height (a value
	 * `<= 1`, e.g. `0.5` for half the screen) or as an absolute pixel height (a
	 * value `> 1`, e.g. `120` for a 120px peek). Mixing the two is allowed, so
	 * `[120, 0.6, 1]` means a 120px peek, 60% of the viewport, then full height.
	 */
	type SnapPoint = number;

	const propId = $props.id();
	let {
		/** Whether the bottom sheet is open */
		open = $bindable(false) as boolean,

		/**
		 * Snap heights the sheet settles to. Each value is a fraction of the
		 * viewport height (`<= 1`) or an absolute pixel height (`> 1`). They're
		 * sorted ascending by the height they resolve to, so pixels and fractions
		 * can be mixed in any order, and clamped to the content height so a
		 * short sheet never opens taller than its content.
		 */
		snap_points = [0.5, 1] as SnapPoint[],

		/**
		 * Index of the snap point to open to. Defaults to the largest snap point
		 * so the sheet opens up big, the way the legacy sheets did. Set to `0` to
		 * open at the smallest/peek height instead.
		 */
		default_snap = undefined as undefined | number,

		/** The current snap point index (`$bindable`) */
		snap = $bindable(0) as number,

		/**
		 * Morph progress (0-1) of the sheet between its collapsed and expanded
		 * states. Drives the optional morphing header. By default it interpolates
		 * across the gap between the two smallest snap points; override the range
		 * with {@link morph_range}. Bind to it (`bind:morph_percent`) or read it from
		 * the {@link onmorph} callback / the `--morph-percent` CSS variable.
		 */
		morph_percent = $bindable(0) as number,

		/**
		 * The height range `[from, to]` over which {@link morph_percent} animates
		 * from 0 to 1. Values follow the same fraction-or-pixel rule as
		 * {@link snap_points}. Defaults to `[snap_points[0], snap_points[1]]`.
		 */
		morph_range = undefined as undefined | [number, number],

		/** Whether the sheet can be dismissed by dragging down, the backdrop, Escape, or Android's Back */
		dismissible = true,

		/**
		 * Whether to render the frosted backdrop (blur + tint). When `false` the
		 * backdrop is fully transparent but still catches clicks to dismiss the
		 * sheet — pass `dismissible={false}` too if you want the page behind to
		 * stay interactive.
		 */
		backdrop = true,

		/** Whether to lock body scroll while the sheet is open */
		blocking = true,

		/**
		 * Whether the content scrolls in place at every snap point. By default it scrolls
		 * only while the sheet is fully open, and a drag anywhere on a lower sheet moves
		 * the sheet. With this, the content scrolls inside the part of the sheet that
		 * shows, and only the handle, the header, or pulling down from the content's top
		 * moves the sheet. For content people work in at a low snap (an inspector, a form)
		 * rather than pull up to read.
		 */
		scroll_in_place = false,

		/** Heading at the top of the sheet, which also names it. For anything more, use `header` */
		title = '',

		/** Maximum width of the sheet in pixels (it stays centered when wider) */
		max_width = 500,

		/** The sheet's accessible name. Without it, a sheet with a `header` is named by the header. */
		aria_label = undefined as string | undefined,

		/**
		 * Where focus goes when a blocking sheet opens: an element, a selector, or a
		 * function returning one (the focus trap's `initialFocus`); `false` leaves focus where
		 * it was. By default focus stays on an element inside the sheet that already has
		 * it, moves to one marked `autofocus`, and otherwise lands on the panel.
		 */
		initial_focus = undefined as FocusTrapOptions['initialFocus'],

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Scrollable content. Receives the current morph percent (0-1). */
		children = undefined as undefined | Snippet<[number]>,

		/**
		 * Fixed header rendered above the scrollable content and used as a drag
		 * area. Receives the current morph percent (0-1) so you can build a
		 * morphing header.
		 */
		header = undefined as undefined | Snippet<[number]>,

		/** Called when the sheet opens */
		onopen = undefined as undefined | (() => void),

		/** Called when the sheet finishes closing */
		onclose = undefined as undefined | (() => void),

		/** Called when the sheet settles on a snap point */
		onsnap = undefined as
			| undefined
			| ((detail: { index: number; height: number }) => void),

		/** Called whenever the morph percent (0-1) changes */
		onmorph = undefined as undefined | ((percent: number) => void),
	} = $props();

	// --- Tuning constants ---
	const DRAG_THRESHOLD = 4; // px of movement before a press becomes a drag
	const COAST_MS = 250; // a release carries on at its speed for this long, and settles nearest there
	const INTENT_PX = 60; // a pull this far in one direction means the next snap that way
	const STILL_VELOCITY = 0.05; // px/ms under which a finger isn't moving
	const CLOSING_VELOCITY = 0.15; // px/ms downward that closes a sheet pulled below its lowest snap
	const VELOCITY_WINDOW = 80; // ms of movement the release speed is measured over
	const FLICK_STALE_MS = 100; // a finger still this long before lifting isn't flicking
	const DISMISS_FACTOR = 0.5; // settling below this fraction of the lowest snap dismisses
	const RUBBER = 0.15; // resistance when overscrolling past the top

	// --- Element refs ---
	let panel_el = $state<HTMLElement | undefined>();
	let backdrop_el = $state<HTMLElement | undefined>();
	let content_el = $state<HTMLElement | undefined>();
	/** With `scroll_in_place`, the content's own box inside the scroller */
	let inner_el = $state<HTMLElement | undefined>();

	// --- Position state ---
	/** How many pixels of the sheet are revealed from the bottom (0 = hidden). */
	let offset = $state(0);
	let viewport_h = $state(0);
	let container_h = $state(0);

	// --- Interaction state ---
	let dragging = $state(false);
	let animating = $state(false);
	let current_snap = $state(0);
	let was_open = $state(false);

	// --- Pointer tracking ---
	let active_pointer: number | null = null;
	/** none → idle, pending → press not yet classified, sheet → dragging the sheet, native → let the content scroll. */
	let drag_mode: 'none' | 'pending' | 'sheet' | 'native' = 'none';
	let drag_from_content = false;
	let drag_from_handle = false;
	/** What a press in the content would scroll: the content, or a scroller inside it. */
	let press_scroller: HTMLElement | null = null;
	/** Whether the press is on something that scrolls sideways (a row of pages) */
	let on_sideways = false;
	let start_x = 0;
	let start_y = 0;
	let start_offset = 0;
	let last_t = 0;
	/** The last moves of the finger, for the speed it lets go at */
	let samples: { t: number; y: number }[] = [];

	// --- Easings (mirror svelte/easing without the import) ---
	const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
	const quartOut = (t: number) => 1 - Math.pow(1 - t, 4);
	const expoOut = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
	const quadInOut = (t: number) =>
		t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

	function prefersReducedMotion() {
		return (
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	// --- Derived geometry ---
	/** Resolve a snap value: <= 1 is a viewport fraction, > 1 is absolute pixels. */
	const resolve = (v: number) => (v <= 1 ? v * viewport_h : v);
	/**
	 * Ordered by the height each value resolves to, not by the raw value: a
	 * 359px peek beside a 0.9 fraction sorted the fraction first, so the sheet
	 * opened at 90% and could never be pulled from the peek.
	 */
	const sorted_snaps = $derived([...snap_points].sort((a, b) => resolve(a) - resolve(b)));
	/**
	 * Height of the highest snap. The panel is capped at it (`--top-snap`), so
	 * when the sheet is fully open its scroll area ends at the bottom of the
	 * screen. Without the cap a `[0.6, 0.95]` sheet with tall content stopped
	 * below `max_offset`, never counted as fully open, and its content could not
	 * be scrolled by touch, while its last 5% sat off screen.
	 */
	const top_snap_h = $derived(
		sorted_snaps.length ? resolve(sorted_snaps[sorted_snaps.length - 1]) : viewport_h,
	);
	const max_offset = $derived(Math.min(viewport_h || Infinity, container_h || Infinity));
	const snap_heights = $derived(
		sorted_snaps.map((v) => Math.min(resolve(v), max_offset || Infinity)),
	);
	const default_index = $derived(
		default_snap == null
			? sorted_snaps.length - 1
			: clamp(Math.round(default_snap), 0, sorted_snaps.length - 1),
	);
	const at_max = $derived(max_offset > 0 && offset >= max_offset - 1);
	/** Whether a finger on the content scrolls it, where the sheet stands now */
	const content_scrolls = $derived(scroll_in_place || at_max);
	/**
	 * Lowest offset the sheet may be dragged to. Dismissible sheets can travel
	 * all the way down to 0; non-dismissible sheets are clamped at their lowest
	 * snap point so a downward drag can never pull them below rest.
	 */
	const min_offset = $derived(dismissible ? 0 : (snap_heights[0] ?? 0));
	/** Whether the sheet has somewhere to expand upward beyond its lowest snap. */
	const can_expand = $derived(
		snap_heights.length > 1 &&
			snap_heights[snap_heights.length - 1] - snap_heights[0] > 1,
	);
	/** The drag handle is only an affordance when dragging can do something. */
	const show_handle = $derived(dismissible || can_expand);

	// --- Morph ---
	const morph_range_px = $derived<[number, number]>(
		morph_range
			? [resolve(morph_range[0]), resolve(morph_range[1])]
			: snap_heights.length >= 2
				? [snap_heights[0], snap_heights[1]]
				: [0, snap_heights[0] ?? 0],
	);
	const morph = $derived.by(() => {
		const [from, to] = morph_range_px;
		if (to <= from) return offset > from ? 1 : 0;
		return quadInOut(clamp((offset - from) / (to - from), 0, 1));
	});
	$effect(() => {
		morph_percent = morph;
		onmorph?.(morph);
	});

	// --- Backdrop fade: reaches full tint over the lower ~60% of travel ---
	const fade_distance = $derived(
		Math.min(max_offset || Infinity, (viewport_h || 0) * 0.6) || 1,
	);
	const backdrop_opacity = $derived(quartOut(clamp(offset / fade_distance, 0, 1)));

	// --- Viewport tracking ---
	$effect(() => {
		const update = () => (viewport_h = window.innerHeight);
		update();
		window.addEventListener('resize', update);
		return () => window.removeEventListener('resize', update);
	});

	// --- Keep the content height fresh ---
	$effect(() => {
		if (!panel_el) return;
		const ro = new ResizeObserver(() => (container_h = panel_el!.clientHeight));
		ro.observe(panel_el);
		container_h = panel_el.clientHeight;
		return () => ro.disconnect();
	});

	// --- Scrolling in place ---
	// The panel is as tall as its content at every snap, and its lower part hangs off
	// screen. So the content gets that hidden height as room below it: its last line
	// scrolls up to the edge of the screen, and `scrollIntoView` (through the scroll
	// padding) stops there too. The room changes only as a move starts or ends, never
	// while the sheet follows a finger.
	/** The whole content's height, and how far down the panel it starts */
	let inner_h = $state(0);
	let content_top = $state(0);
	/** The panel's height with all of its content, which the room below must not add to */
	const natural_h = $derived(
		scroll_in_place && inner_h
			? Math.min(content_top + inner_h, top_snap_h, viewport_h || Infinity)
			: undefined,
	);
	/** The height of the panel below the edge of the screen, as room under the content */
	let hidden_h = $state(0);
	$effect(() => {
		if (!scroll_in_place || !inner_el || !content_el) return;
		const inner = inner_el;
		const content = content_el;
		const measure = () => {
			inner_h = inner.offsetHeight;
			content_top = content.offsetTop;
		};
		const ro = new ResizeObserver(measure);
		ro.observe(inner);
		// The header above it, which moves it down as it grows
		const parts = Array.from(panel_el?.children ?? []);
		for (const el of parts) if (el !== content) ro.observe(el);
		measure();
		return () => ro.disconnect();
	});
	/** The room the content needs with the sheet at a height */
	const hiddenAt = (height: number) => Math.max(0, (natural_h ?? 0) - height);
	// At rest the room fits the snap. On the way down it is made at once, so there is
	// never too little; on the way up it goes once the sheet is there.
	$effect(() => {
		if (!scroll_in_place || dragging || animating) return;
		hidden_h = hiddenAt(snap_heights[current_snap] ?? 0);
	});
	/**
	 * Pulled up with the content scrolled to its end, the end would leave the edge of the
	 * screen and the room below it come into view: scroll back as much as the sheet rises.
	 */
	$effect(() => {
		const visible_h = offset - content_top;
		if (!scroll_in_place || !content_el || !(dragging || animating)) return;
		const most = Math.max(0, untrack(() => inner_h) - visible_h);
		if (untrack(() => hidden_h) > 0 && content_el.scrollTop > most)
			content_el.scrollTop = most;
	});

	// --- Body scroll lock ---
	$effect(() => {
		if (!open || !blocking) return;
		return lockBodyScroll();
	});

	// --- Open / close lifecycle ---
	$effect(() => {
		const is_open = open;
		untrack(() => {
			if (is_open && !was_open) {
				was_open = true;
				openSheet();
			} else if (!is_open && was_open) {
				was_open = false;
				closeSheet();
			}
		});
	});

	async function openSheet() {
		viewport_h = window.innerHeight;
		await tick();
		if (panel_el) container_h = panel_el.clientHeight;
		const idx = default_index;
		current_snap = idx;
		snap = idx;
		await animateSheet(snap_heights[idx] ?? max_offset, 550, expoOut);
		onopen?.();
	}

	async function closeSheet() {
		await animateSheet(0, 350, quartOut);
		offset = 0;
		onclose?.();
	}

	// --- React to external snap changes ---
	const isOtherSnap = (s: number) =>
		s !== current_snap && s >= 0 && s < snap_heights.length;
	$effect(() => {
		const s = snap;
		untrack(() => {
			// Mid-move, it waits: `settle()` goes there once the move ends
			if (!open || dragging || animating) return;
			if (isOtherSnap(s)) snapTo(s);
		});
	});

	// --- Follow the snap's height when it changes ---
	// The content grew or shrank (a short sheet is capped at its content), or
	// the snap points moved: a sheet at rest settles at its snap's new height
	// instead of staying where the old one was.
	// A change that lands mid-animation (new content mounting as a snap starts)
	// is caught when the animation ends, which calls `settle()`. Not
	// tracking `animating` here: a press stops the animation, and an effect that
	// woke on that started the move again at once, fighting the drag.
	function followSnap() {
		if (!open || dragging || animating) return;
		const height = snap_heights[current_snap];
		if (height == null) return;
		if (Math.abs(offset - height) > 1) animateSheet(height, 450, expoOut);
	}
	/** At the end of a move: on to a `snap` that was set during it, else to the current snap's height */
	function settle() {
		if (open && !dragging && !animating && isOtherSnap(snap)) snapTo(snap);
		else followSnap();
	}
	$effect(() => {
		void snap_heights[current_snap];
		void open;
		void dragging;
		untrack(followSnap);
	});

	// --- Snapping ---
	function nearestSnapIndex(y: number): number {
		let best = 0;
		let dist = Infinity;
		for (let i = 0; i < snap_heights.length; i++) {
			const d = Math.abs(y - snap_heights[i]);
			if (d < dist) {
				dist = d;
				best = i;
			}
		}
		return best;
	}

	function snapTo(index: number) {
		const idx = clamp(index, 0, snap_heights.length - 1);
		current_snap = idx;
		snap = idx;
		const height = snap_heights[idx] ?? 0;
		animateSheet(height, 450, expoOut).then(() => onsnap?.({ index: idx, height }));
	}

	function toggleSnap() {
		if (current_snap >= snap_heights.length - 1) snapTo(0);
		else snapTo(snap_heights.length - 1);
	}

	function dismiss() {
		if (!dismissible) {
			snapTo(0);
			return;
		}
		open = false; // open/close effect animates the sheet down and fires onclose
	}

	// --- Animation ---
	let raf_id = 0;
	let anim_token = 0;

	function cancelAnimation() {
		cancelAnimationFrame(raf_id);
		anim_token++;
		animating = false;
	}

	function animateSheet(
		target: number,
		duration = 450,
		easing: (t: number) => number = quartOut,
	): Promise<void> {
		return new Promise((resolve) => {
			cancelAnimationFrame(raf_id);
			animating = false;
			const from = untrack(() => offset);
			if (from === target) return resolve();
			if (scroll_in_place && target > 0)
				hidden_h = Math.max(
					untrack(() => hidden_h),
					untrack(() => hiddenAt(target)),
				);
			if (prefersReducedMotion()) {
				offset = target;
				return resolve();
			}
			animating = true;
			const token = ++anim_token;
			const start = performance.now();
			function step(now: number) {
				if (token !== anim_token) return resolve();
				const p = Math.min(1, (now - start) / duration);
				offset = from + (target - from) * easing(p);
				if (p < 1) {
					raf_id = requestAnimationFrame(step);
				} else {
					offset = target;
					animating = false;
					resolve();
					settle();
				}
			}
			raf_id = requestAnimationFrame(step);
		});
	}

	// --- Gesture handling ---
	function isWithinContent(target: EventTarget | null) {
		return !!content_el && target instanceof Node && content_el.contains(target);
	}
	function isWithinHandle(target: EventTarget | null) {
		return target instanceof Element && !!target.closest('.handle');
	}
	/**
	 * The scroller a press inside the content would scroll: the nearest one
	 * between the target and the content that can scroll vertically (a chat
	 * feed in its own box), else the content itself. "At the top" means at
	 * the top of this one, so pulling down a scrolled feed scrolls the feed
	 * instead of dragging the sheet.
	 */
	function scrollerFor(target: EventTarget | null): HTMLElement | null {
		let el = target instanceof Element ? target : null;
		while (el && el !== content_el) {
			if (el instanceof HTMLElement && el.scrollHeight > el.clientHeight + 1) {
				const overflow = getComputedStyle(el).overflowY;
				if (overflow === 'auto' || overflow === 'scroll') return el;
			}
			el = el.parentElement;
		}
		return content_el ?? null;
	}
	/**
	 * Whether a press lands on something with its own drag (a grip, a slider, a
	 * number scrubber): it, or an element between it and the sheet's own handle,
	 * header or content, takes no touch gestures or is marked `data-no-drag`.
	 */
	function hasOwnDrag(target: EventTarget | null) {
		let el = target instanceof Element ? target : null;
		while (el && el !== panel_el && el.parentElement !== panel_el) {
			if (el.hasAttribute('data-no-drag')) return true;
			if (el instanceof HTMLInputElement && el.type === 'range') return true;
			if (getComputedStyle(el).touchAction === 'none') return true;
			el = el.parentElement;
		}
		return false;
	}
	/** Whether something between a press and the content scrolls sideways, or the content itself */
	function scrollsSideways(target: EventTarget | null) {
		let el = target instanceof Element ? target : null;
		while (el && el !== panel_el) {
			if (el.scrollWidth > el.clientWidth + 1) {
				const overflow = getComputedStyle(el).overflowX;
				if (overflow === 'auto' || overflow === 'scroll') return true;
			}
			el = el.parentElement;
		}
		return false;
	}
	const scrolledFromTop = () => (press_scroller?.scrollTop ?? 0) > 0;

	function onPanelPointerDown(e: PointerEvent) {
		// A closing sheet finishes closing: a press stopped the move, and with
		// `open` already false nothing started it again, so the sheet stayed
		// part-way down and `onclose` never came
		if (!open || e.button === 2 || active_pointer !== null) return;
		if (hasOwnDrag(e.target)) return;
		drag_from_content = isWithinContent(e.target);
		drag_from_handle = isWithinHandle(e.target);
		press_scroller = drag_from_content ? scrollerFor(e.target) : null;

		// Already scrolled down inside the content: let the browser scroll it.
		if (drag_from_content && content_scrolls && scrolledFromTop()) {
			drag_mode = 'native';
			return;
		}

		cancelAnimation();
		active_pointer = e.pointerId;
		drag_mode = 'pending';
		on_sideways = e.pointerType !== 'mouse' && scrollsSideways(e.target);
		start_x = e.clientX;
		start_y = e.clientY;
		samples = [{ t: e.timeStamp, y: e.clientY }];
		start_offset = untrack(() => offset);
		last_t = e.timeStamp;

		// Capture phase: an element under the finger may stop the event (a
		// Popover trigger stops its pointerup), and a press whose end the sheet
		// never hears leaves it mid-gesture, following the next move and
		// ignoring every press after.
		window.addEventListener('pointermove', onPointerMove, {
			passive: false,
			capture: true,
		});
		window.addEventListener('pointerup', onPointerUp, true);
		window.addEventListener('pointercancel', onPointerUp, true);
	}

	function onPointerMove(e: PointerEvent) {
		if (e.pointerId !== active_pointer) return;
		// A mouse moving with no button down: the press ended somewhere the
		// sheet didn't hear (a window switch, a dialog); end it here
		if (e.pointerType === 'mouse' && e.buttons === 0) {
			onPointerUp(e);
			return;
		}

		const total = start_y - e.clientY; // positive = moved up
		last_t = e.timeStamp;
		samples.push({ t: e.timeStamp, y: e.clientY });
		while (samples.length > 2 && e.timeStamp - samples[0].t > VELOCITY_WINDOW)
			samples.shift();

		if (drag_mode === 'pending') {
			// A swipe along a row that scrolls sideways is the browser's, however much
			// the finger drifts on the way
			const across = Math.abs(e.clientX - start_x);
			if (on_sideways && across >= DRAG_THRESHOLD && across >= Math.abs(total)) {
				teardownPointer();
				settle();
				return;
			}
			if (Math.abs(total) < DRAG_THRESHOLD) return;
			if (drag_from_content && content_scrolls) {
				const pulling_down = total < 0;
				if (pulling_down && !scrolledFromTop()) {
					drag_mode = 'sheet';
				} else {
					// Hand the gesture back to the browser for native scrolling.
					drag_mode = 'native';
					teardownPointer();
					return;
				}
			} else {
				drag_mode = 'sheet';
			}
			dragging = true;
			document.body.style.userSelect = 'none';
		}

		if (drag_mode !== 'sheet') return;
		e.preventDefault();

		let next = start_offset + total;
		if (next > max_offset) next = max_offset + (next - max_offset) * RUBBER;
		// Hard floor: non-dismissible sheets never travel below their lowest
		// snap point (no drag-then-snap-back); dismissible ones stop at 0.
		if (next < min_offset) next = min_offset;
		offset = next;
	}

	function onPointerUp(e: PointerEvent) {
		if (e.pointerId !== active_pointer) return;
		// The browser took the gesture (it started a scroll or a zoom), or the
		// finger came to rest before lifting: either way it isn't a flick, so
		// settle on the nearest snap.
		const cancelled = e.type === 'pointercancel';
		const velocity =
			cancelled || e.timeStamp - last_t > FLICK_STALE_MS ? 0 : releaseVelocity();
		const mode = drag_mode;
		const tapped_handle =
			drag_from_handle && Math.abs(start_y - e.clientY) < DRAG_THRESHOLD;
		teardownPointer();

		if (mode === 'sheet') {
			dragging = false;
			releaseToSnap(velocity, cancelled ? 0 : offset - start_offset);
		} else if (mode === 'pending' && tapped_handle) {
			toggleSnap();
		} else {
			// A press that never became a drag stopped the sheet where it was; let
			// it finish its move
			settle();
		}
	}

	function teardownPointer() {
		window.removeEventListener('pointermove', onPointerMove, true);
		window.removeEventListener('pointerup', onPointerUp, true);
		window.removeEventListener('pointercancel', onPointerUp, true);
		document.body.style.userSelect = '';
		active_pointer = null;
		drag_mode = 'none';
	}

	/** How fast the finger was going as it let go, in px/ms, positive upward */
	function releaseVelocity() {
		const first = samples[0];
		const last = samples[samples.length - 1];
		if (!first || !last || last.t <= first.t) return 0;
		return (first.y - last.y) / (last.t - first.t);
	}

	/**
	 * Where a let-go sheet settles: the snap nearest to where its speed would carry it
	 * (closed counts as one, for a dismissible sheet). Short of that, a clear pull in one
	 * direction means the next snap that way, unless the finger had turned back. Pulled
	 * below its lowest snap it closes only while still moving down, so a slow tug doesn't
	 * lose what is in it.
	 */
	function releaseToSnap(velocity: number, pulled: number) {
		const from = nearestSnapIndex(start_offset);
		const lowest = snap_heights[0] ?? 0;
		const coasted = offset + velocity * COAST_MS;
		if (dismissible && coasted < lowest * DISMISS_FACTOR) return dismiss();

		const nearest = nearestSnapIndex(coasted);
		const direction = Math.sign(pulled);
		const turned_back = velocity * direction < -STILL_VELOCITY;
		if (nearest !== from || Math.abs(pulled) < INTENT_PX || turned_back)
			return snapTo(nearest);
		if (from + direction >= 0) return snapTo(from + direction);
		if (dismissible && velocity < -CLOSING_VELOCITY) return dismiss();
		snapTo(from);
	}

	/**
	 * Where the content scrolls natively (`touch-action: pan-y`), a
	 * finger pulling down from its top would start a native pan too: the browser
	 * cancels the pointer and the sheet never follows. Cancelling the touch
	 * move keeps the gesture ours, so the sheet tracks the finger like it
	 * does from the handle. Pointer events come before their touch events,
	 * so `drag_mode` is already decided for this move.
	 */
	function onPanelTouchMove(e: TouchEvent) {
		if (!e.cancelable || active_pointer === null || e.touches.length !== 1) return;
		if (drag_mode === 'sheet') {
			e.preventDefault();
			return;
		}
		if (drag_mode !== 'pending' || !drag_from_content || !content_scrolls) return;
		// Not before it is clear which way a swipe on a sideways row goes: a cancelled
		// first move would stop the row from scrolling
		if (on_sideways) return;
		const pulling_down = e.touches[0].clientY > start_y;
		if (pulling_down && !scrolledFromTop()) e.preventDefault();
	}

	function onBackdropPointerDown() {
		dismiss();
	}

	// The open sheet's place in the overlay stack: Escape closes only the top overlay.
	// A sheet that neither blocks the page nor closes on Escape (a persistent peek
	// sheet) stays out of it, so Escape still reaches whatever else is listening.
	let overlay: ReturnType<typeof registerOverlay> | undefined;
	$effect(() => {
		if (!open || !(blocking || dismissible)) return;
		const entry = registerOverlay();
		overlay = entry;
		return () => {
			entry.release();
			if (overlay === entry) overlay = undefined;
		};
	});

	// Android's Back closes the sheet instead of leaving the page (see `watchClose`)
	$effect(() => {
		if (!open || !dismissible) return;
		return untrack(() =>
			watchClose(() => {
				if (!overlay?.isTop()) return false;
				dismiss();
			}, 1),
		);
	});

	function onKeyDown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented || !dismissible) return;
		if (!overlay?.isTop()) return;
		e.preventDefault();
		dismiss();
	}

	// Destroyed mid-drag (a route change, an `{#if}` flipping): the capture-phase
	// window listeners and the page-wide text-selection lock would outlive the sheet
	$effect(() => () => {
		cancelAnimationFrame(raf_id);
		if (active_pointer !== null) teardownPointer();
	});

	// Attach the press handlers manually rather than via Svelte's delegated
	// `onpointerdown`. The sheet portals to <body>, which can sit outside a
	// consuming app's delegation root and silently break drags otherwise.
	$effect(() => {
		const panel = panel_el;
		const back = backdrop_el;
		panel?.addEventListener('pointerdown', onPanelPointerDown);
		panel?.addEventListener('touchmove', onPanelTouchMove, { passive: false });
		back?.addEventListener('pointerdown', onBackdropPointerDown);
		return () => {
			panel?.removeEventListener('pointerdown', onPanelPointerDown);
			panel?.removeEventListener('touchmove', onPanelTouchMove);
			back?.removeEventListener('pointerdown', onBackdropPointerDown);
		};
	});

	/**
	 * Content that asked for focus keeps it: an element inside the sheet that already
	 * has focus, or one marked `autofocus` (Svelte only autofocuses when nothing else is
	 * focused, which isn't the case when a button opened the sheet). Otherwise the
	 * panel itself, which reads the sheet's name without raising a phone keyboard.
	 */
	function defaultInitialFocus() {
		if (!panel_el) return false;
		const active = document.activeElement;
		if (active instanceof HTMLElement && active !== panel_el && panel_el.contains(active))
			return active;
		return panel_el.querySelector<HTMLElement>('[autofocus]') ?? panel_el;
	}

	// --- Visibility: keep mounted through the close animation ---
	const visible = $derived(open || offset > 0);
</script>

<svelte:window onkeydown={open ? onKeyDown : undefined} />

{#if visible}
	<!-- Into the shared .portals layer, not straight into <body>: a popover
	     opened from inside the sheet portals there too, after the sheet.
	     CSS anchor positioning only accepts an anchor (the popover's
	     trigger) whose fixed-position ancestor comes before the popover;
	     with the sheet appended to <body> after .portals, every popover
	     opened from it fell back to the bottom of the page, off screen. -->
	<div
		use:portal={'.portals'}
		{id}
		class={['bottom-sheet', class_name].filter(Boolean).join(' ')}
		class:dragging
		style:--offset="{offset}px"
		style:--max-offset="{max_offset || 0}px"
		style:--top-snap={top_snap_h ? `${top_snap_h}px` : undefined}
		style:--morph-percent={morph}
		style:--max-width="{max_width}px">
		<!-- Backdrop: always catches taps to dismiss; `.frosted` adds the blur + tint. -->
		<div
			bind:this={backdrop_el}
			class="backdrop"
			class:frosted={backdrop}
			style:opacity={backdrop ? backdrop_opacity : 0}
			style:pointer-events={offset > 0 ? 'auto' : 'none'}>
		</div>

		<div
			bind:this={panel_el}
			class="panel"
			style:height={natural_h ? `${natural_h}px` : undefined}
			role="dialog"
			aria-modal={blocking ? 'true' : undefined}
			aria-label={aria_label}
			aria-labelledby={!aria_label && (header || title) ? `${id}-header` : undefined}
			{@attach focusTrap({
				// Only a blocking sheet keeps focus inside
				enabled: open && blocking,
				initialFocus: initial_focus === undefined ? defaultInitialFocus : initial_focus,
				escapeDeactivates: false,
				allowOutsideClick: true,
				returnFocusOnDeactivate: true,
			})}>
			{#if show_handle}
				<div class="handle" aria-hidden="true">
					<div class="bar"></div>
				</div>
			{/if}

			{#if header}
				<div class="header" id="{id}-header">
					{@render header(morph)}
				</div>
			{:else if title}
				<div class="header">
					<h2 id="{id}-header">{title}</h2>
				</div>
			{/if}

			<div
				bind:this={content_el}
				class="content"
				class:in-place={scroll_in_place}
				style:touch-action={content_scrolls ? 'pan-y' : 'pan-x'}
				style:--_hidden={hidden_h ? `${hidden_h}px` : undefined}
				{@attach scrollbar({
					track_insets: () =>
						untrack(() => (scroll_in_place ? { bottom: hidden_h } : {})),
				})}>
				{#if scroll_in_place}
					<div bind:this={inner_el} class="inner">
						{@render children?.(morph)}
					</div>
				{:else}
					{@render children?.(morph)}
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.bottom-sheet {
		position: fixed;
		inset: 0;
		display: flex;
		justify-content: center;
		pointer-events: none;
		z-index: var(--layer-drawer, 300);

		&.dragging {
			.backdrop {
				transition: none;
			}
			.panel {
				cursor: grabbing;
			}
		}
	}

	.backdrop {
		position: absolute;
		inset: 0;
		z-index: 1;
		transition: opacity 150ms ease;

		&.frosted {
			background-color: var(--bottom-sheet-backdrop, rgb(0 0 0 / 0.18));
			@supports (backdrop-filter: blur(1px)) {
				background-color: var(--bottom-sheet-backdrop, rgb(0 0 0 / 0.12));
				backdrop-filter: blur(var(--bottom-sheet-blur, 12px));
			}
		}
	}

	.panel {
		position: absolute;
		top: 100%;
		left: 50%;
		z-index: 2;
		width: 100%;
		max-width: var(--max-width, 500px);
		/* Reveal `--offset` pixels from the bottom; never higher than the panel top. */
		transform: translate3d(-50%, clamp(-100%, calc(-1 * var(--offset)), 0px), 0);
		height: max-content;
		max-height: min(100svh, var(--top-snap, 100svh));
		display: flex;
		flex-direction: column;
		--color-bg: var(--color-surface);
		background-color: var(--color-surface, light-dark(#fff, #1c1c1f));
		/* Clamp so an over-rounded --radius-2xl can't blob this large sheet — see --radius-cap. */
		--_radius: min(var(--radius-2xl, 28px), var(--radius-cap, 40px));
		border-top-left-radius: var(--_radius);
		border-top-right-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-top-left-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
			border-top-right-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		box-shadow:
			var(--shadow-xl, 0 -8px 30px rgb(0 0 0 / 0.18)),
			0 0 0 1px color-mix(in oklch, transparent, var(--color-text, #888) 12%);
		pointer-events: auto;
		cursor: grab;
		touch-action: none;
		/* The content's own backgrounds start under the handle, where the
		   corner is still curving: clip them to it */
		overflow: clip;
		&:not(:has(> .handle)) {
			padding-top: 1.5rem;
		}
		/* Focus lands on the panel itself as it opens; the whole sheet is not a
		   control, so it takes no ring */
		&:focus {
			outline: none;
		}
	}

	.handle {
		position: relative;
		display: flex;
		justify-content: center;
		align-items: center;
		height: 1.5rem;
		flex-shrink: 0;
		touch-action: none;

		/* Big and solid enough to find at a glance in both schemes (28% read as
		   nearly nothing on the dark surface). */
		.bar {
			width: 40px;
			height: 5px;
			border-radius: var(--radius-full, 9999px);
			background-color: color-mix(in oklch, transparent, var(--color-text, #888) 38%);
		}
	}

	.header {
		flex-shrink: 0;
		touch-action: none;
		h2 {
			margin: 0;
			padding: 0.25rem 1.25rem 0.75rem;
			font-size: var(--text-xl, 1.25rem);
			font-weight: var(--font-weight-semibold, 600);
			line-height: 1.25;
			color: var(--color-text);
		}
	}

	.content {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
		overscroll-behavior: contain;
		padding-bottom: env(safe-area-inset-bottom);
		&.in-place {
			/* The part of the sheet below the screen: see `hidden_h` */
			padding-bottom: var(--_hidden, 0px);
			scroll-padding-bottom: var(--_hidden, 0px);
			/* Changing that room must not move what is being read */
			overflow-anchor: none;
			> .inner {
				/* Its children's margins count as its height */
				display: flow-root;
				padding-bottom: env(safe-area-inset-bottom);
			}
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.backdrop {
			transition: none;
		}
	}
</style>

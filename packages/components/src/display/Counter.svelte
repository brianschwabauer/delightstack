<script lang="ts">
	import { intersectionObserver } from '@delightstack/utilities';
	import { untrack } from 'svelte';

	type EasingFunction = (t: number) => number;

	const propId = $props.id();
	let {
		/** The target numeric value to display. May be assigned later (e.g.
		 *  while stats load) — pair with `skeleton` to show a placeholder
		 *  until it arrives. */
		value = undefined as number | undefined,

		/** Animation duration in milliseconds */
		duration = 1500,

		/** Delay before animation starts in milliseconds */
		delay = 0,

		/** Number of decimal places to display. By default as many as `value` has (up to 3) */
		decimals = undefined as number | undefined,

		/** Text to display before the number (rendered smaller, top-aligned) */
		prefix = undefined as string | undefined,

		/** Text to display after the number (rendered smaller, top-aligned) */
		suffix = undefined as string | undefined,

		/** Custom format function — takes precedence over Intl.NumberFormat */
		format = undefined as ((value: number) => string) | undefined,

		/** Whether to show thousands separators */
		separator = true,

		/** BCP 47 locale for number formatting */
		locale = undefined as string | undefined,

		/** Custom easing function (receives t in 0..1, returns 0..1) */
		easing = undefined as EasingFunction | undefined,

		/** Show a number-shaped shimmer placeholder while `value` is not yet
		 *  available. It dismisses itself (and the count-up starts) as soon as
		 *  `value` arrives. Width can be tuned via `--counter-skeleton-width`. */
		skeleton = false,

		/** Callback fired when the animation completes */
		oncomplete = undefined as (() => void) | undefined,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',
	} = $props();

	const easeFn = $derived(
		easing ??
			/** Heavy ease-out: fast start, slow finish. */
			((t: number) => 1 - Math.pow(1 - t, Math.max(5, Math.min(50, duration * 0.006)))),
	);

	let has_animated = $state(false);
	let is_animating = $state(false);
	let has_intersected = $state(false);

	/** Placeholder shows until the value exists; the count-up is deferred so
	 *  it doesn't run invisibly behind the shimmer. */
	const show_skeleton = $derived(skeleton && value == null);
	/** Whether this counter was already on the page, drawn by the server. A
	 *  component's props id is the same on both sides, so its element exists
	 *  before the client component does. */
	// svelte-ignore state_referenced_locally
	const server_rendered =
		typeof document !== 'undefined' && document.getElementById(id) !== null;
	/** Whether the count is still to come. Until it starts the counter shows its real
	 *  number: it is what a crawler, a reader without JavaScript, a printed page and the
	 *  first paint see. The true value is always exposed via `aria-label` for assistive
	 *  tech. */
	let waiting = $state(true);
	/** The number on screen once the count has started */
	let display_value = $state(0);
	/** While counting, the counter keeps the width of its final number, so what is
	 *  beside it stays put, with the shorter numbers where the text's alignment has them */
	let held_box = $state<{ width: string; align: string }>();
	let counter_el = $state<HTMLElement>();
	let raf_id = $state(0);

	let prefers_reduced_motion = $state(false);
	$effect(() => {
		if (typeof window !== 'undefined') {
			const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
			prefers_reduced_motion = mql.matches;
			const handler = (e: MediaQueryListEvent) => {
				prefers_reduced_motion = e.matches;
			};
			mql.addEventListener('change', handler);
			return () => mql.removeEventListener('change', handler);
		}
	});

	/** Fixed while counting, so the number doesn't change width on every frame */
	const fraction_digits = $derived(
		decimals ??
			(value == null ? 0 : (String(+value.toFixed(3)).split('.')[1]?.length ?? 0)),
	);

	function formatNumber(n: number): string {
		if (format) return format(n);
		const options: Intl.NumberFormatOptions = {
			minimumFractionDigits: fraction_digits,
			maximumFractionDigits: fraction_digits,
			useGrouping: separator,
		};
		return new Intl.NumberFormat(locale, options).format(n);
	}

	const formatted_value = $derived(formatNumber(waiting ? (value ?? 0) : display_value));

	const aria_label_text = $derived(
		value == null
			? 'Loading'
			: (prefix ?? '') + formatNumber(value) + (suffix ? ` ${suffix}` : ''),
	);

	/** Swaps the final number for the start of the count, holding its place */
	function startFromZero() {
		if (waiting && counter_el) {
			const { width, textAlign } = getComputedStyle(counter_el);
			held_box = { width, align: textAlign };
		}
		waiting = false;
		display_value = 0;
	}

	function animateCount(from: number, to: number) {
		if (raf_id) cancelAnimationFrame(raf_id);
		is_animating = true;
		const start_time = performance.now() + delay;

		function step(now: number) {
			const elapsed = now - start_time;
			if (elapsed < 0) {
				raf_id = requestAnimationFrame(step);
				return;
			}
			const progress = Math.min(elapsed / duration, 1);
			const eased = easeFn(progress);
			display_value = from + (to - from) * eased;

			if (progress < 1) {
				raf_id = requestAnimationFrame(step);
			} else {
				finish(to);
			}
		}

		raf_id = requestAnimationFrame(step);
	}

	function finish(to: number) {
		waiting = false;
		display_value = to;
		held_box = undefined;
		is_animating = false;
		raf_id = 0;
		oncomplete?.();
	}

	function startAnimation() {
		if (has_animated || value == null) return;
		has_animated = true;

		if (prefers_reduced_motion) {
			finish(value);
			return;
		}

		startFromZero();
		animateCount(0, value);
	}

	/** Paper has no count: a page printed before or during one gets the final number */
	function onBeforePrint() {
		if (value == null) return;
		if (is_animating) {
			cancelAnimationFrame(raf_id);
			finish(value);
		} else if (!has_animated) {
			held_box = undefined;
			waiting = true;
		}
	}

	// A server-drawn number that is on screen stays as it is: people are already
	// reading it, and dropping it to 0 to count up again would take it away. One
	// drawn in the browser on screen goes to 0 before it is painted, since its count is
	// about to start. One further down the page keeps its number until it scrolls into
	// view.
	$effect(() => {
		untrack(() => {
			if (!counter_el || value == null) return;
			const rect = counter_el.getBoundingClientRect();
			if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
			if (server_rendered) {
				has_animated = true;
				waiting = false;
				display_value = value;
			} else if (!prefers_reduced_motion) startFromZero();
		});
	});

	// Kick off the count-up once the counter is both on screen and has a real
	// value (the skeleton may still be covering it when it first intersects).
	// The animation itself is untracked: animateCount reads AND writes raf_id
	// (and display_value), which would otherwise re-trigger this effect
	// forever (effect_update_depth_exceeded).
	$effect(() => {
		if (!has_intersected || value == null) return;
		untrack(() => startAnimation());
	});

	$effect(() => {
		const current_target = value;
		const animated = untrack(() => has_animated);
		const prev = untrack(() => display_value);

		if (!animated || current_target == null) return;

		if (prefers_reduced_motion) {
			display_value = current_target;
			return;
		}

		if (prev === current_target) return;
		untrack(() => animateCount(prev, current_target));
	});

	$effect(() => {
		return () => {
			if (raf_id) cancelAnimationFrame(raf_id);
		};
	});

	export function restart() {
		if (raf_id) cancelAnimationFrame(raf_id);
		waiting = true;
		has_animated = false;
		is_animating = false;
		startAnimation();
	}
</script>

<svelte:window onbeforeprint={onBeforePrint} />

<span
	class={['counter', class_name].filter(Boolean).join(' ')}
	class:skeleton={show_skeleton}
	{id}
	bind:this={counter_el}
	style:min-width={held_box?.width}
	style:justify-content={held_box?.align}
	role="img"
	aria-live="polite"
	aria-busy={show_skeleton || undefined}
	aria-label={aria_label_text}
	{@attach intersectionObserver({ onintersectonce: () => (has_intersected = true) })}>
	{#if prefix}<span class="affix prefix">{prefix}</span>{/if}

	{#if show_skeleton}
		<!-- Known affixes render for real; only the unknown number is a pill. -->
		<span class="skeleton-pill"></span>
	{:else}
		<span class="value">{formatted_value}</span>
	{/if}

	{#if suffix}<span class="affix suffix">{suffix}</span>{/if}
</span>

<style>
	.counter {
		display: inline-flex;
		/* Affixes sit on the number's baseline, a size down — "98.1%", not a
		   superscript "98.1⁰⁄₀" that reads like a pricing table. */
		align-items: baseline;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		line-height: 1;

		&.skeleton {
			user-select: none;
		}

		.affix {
			display: inline-block;
			font-size: 0.6em;
			line-height: 1;
			font-weight: 500;
			color: var(--color-text-muted, currentcolor);
		}
		.prefix {
			margin-right: 0.1em;
		}
		.suffix {
			margin-left: 0.1em;
		}

		.value {
			display: inline;
		}
	}

	/* A digits-sized pill standing in for the unknown number. `ch` units track
	   the counter's own font, so a 3rem stat gets a proportionally large pill. */
	.skeleton-pill {
		display: inline-block;
		width: var(--counter-skeleton-width, 4ch);
		height: 0.8em;
		margin-top: 0.1em;
		border-radius: var(--radius-full, 1e5px);
		position: relative;
		overflow: hidden;
		background: var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1));

		&::after {
			content: '';
			position: absolute;
			inset: 0;
			transform: translateX(-100%);
			background-image: linear-gradient(
				105deg,
				transparent 25%,
				var(--skeleton-sheen, rgb(from var(--color-text, #888) r g b / 0.12)) 50%,
				transparent 75%
			);
			animation: delight-skeleton-shimmer var(--skeleton-duration, 2.4s) ease-in-out
				infinite;
			animation-delay: var(--shimmer-delay, 0s);
		}
	}

	@keyframes -global-delight-skeleton-shimmer {
		0% {
			transform: translateX(-100%);
		}
		55%,
		100% {
			transform: translateX(100%);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.skeleton-pill::after {
			animation: none;
		}
	}
</style>

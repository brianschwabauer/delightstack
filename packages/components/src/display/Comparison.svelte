<script lang="ts">
	const propId = $props.id();
	let {
		/** The URL of the "before" image */
		before,

		/** The URL of the "after" image */
		after,

		/** Alt text for the before image @default 'Before' */
		before_alt = 'Before',

		/** Alt text for the after image @default 'After' */
		after_alt = 'After',

		/** The divider position from 0 to 100 (percentage) */
		position = $bindable(50),

		/** Whether the comparison should be vertical instead of horizontal */
		vertical = false,

		/** Whether to show "Before" and "After" labels */
		show_labels = true,

		/** The text for the before label @default 'Before' */
		label_before = 'Before',

		/** The text for the after label @default 'After' */
		label_after = 'After',

		/** Whether to show a skeleton loading state */
		skeleton = false,

		/** Snap points the divider magnetically locks to (percentage values 0-100) */
		snaps = [] as number[],

		/** The ID of the component @defaults to a random ID */
		id = propId,

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** Called when the position changes */
		onchange = undefined as ((detail: { position: number }) => void) | undefined,
	}: {
		before: string;
		after: string;
		before_alt?: string;
		after_alt?: string;
		position?: number;
		vertical?: boolean;
		show_labels?: boolean;
		label_before?: string;
		label_after?: string;
		skeleton?: boolean;
		snaps?: number[];
		id?: string;
		class?: string;
		onchange?: (detail: { position: number }) => void;
	} = $props();

	let container: HTMLElement | undefined = $state(undefined);
	let dragging = $state(false);
	/** Whether the pointer moved during the current press, to distinguish a drag
	 *  (already positioned live) from a click that should position on release. */
	let pointer_moved = false;
	let overshoot_px = $state(0);
	let last_pointer_coord = 0;
	let handle_el = $state<HTMLElement | undefined>(undefined);
	/** A finger on the image, waiting to see whether it drags or scrolls the page */
	let pending_touch: { id: number; x: number; y: number } | null = null;
	let force_overflow = $state(false);
	let overflow_timer: ReturnType<typeof setTimeout> | undefined;
	let snapped_to: number | null = null;

	/** Capture radius (%) — how close the divider must come before a snap grabs
	 *  it. Small so you can rest near a snap point without being pulled in. */
	const SNAP_RADIUS = 4;
	/** Hold/well radius (%) — once snapped, how far the divider may travel before
	 *  it breaks free. Kept large relative to SNAP_RADIUS so the magnet feels
	 *  strong and sticky with a satisfying release spring (hysteresis). Capped
	 *  per-direction by {@link snapReach} so neighbouring wells never overlap. */
	const SNAP_ESCAPE = 10;

	/** How far the handle may stray from `snap` toward `dir` (+1 / -1) before it
	 *  hands off, and the radius of that snap's gravity well in that direction.
	 *  Capped at the midpoint to the nearest neighbour so adjacent wells meet
	 *  cleanly at the midpoint instead of overlapping — an overlap lets the next
	 *  snap grab the handle partway into its well, teleporting the divider. */
	function snapReach(snap: number, dir: number): number {
		let reach = SNAP_ESCAPE;
		for (const other of snaps) {
			if (Math.sign(other - snap) === dir) {
				reach = Math.min(reach, Math.abs(other - snap) / 2);
			}
		}
		return reach;
	}

	const clampedPosition = $derived(Math.min(100, Math.max(0, position)));

	/** Clip-path for the "after" image based on orientation and position (includes overshoot) */
	const afterClipPath = $derived(
		vertical
			? `inset(calc(${clampedPosition}% + ${overshoot_px}px) 0 0 0)`
			: `inset(0 0 0 calc(${clampedPosition}% + ${overshoot_px}px))`,
	);

	/** CSS for the divider position */
	const dividerStyle = $derived(
		vertical
			? `top: ${clampedPosition}%; left: 0; right: 0;`
			: `left: ${clampedPosition}%; top: 0; bottom: 0;`,
	);

	const needs_visible_overflow = $derived(dragging || force_overflow);

	function snapPosition(raw: number): number {
		if (snaps.length === 0) return raw;

		// Hysteresis: once locked to a snap, stay locked to *that* snap until the
		// pointer moves past its (direction-aware) reach. Using snapReach instead
		// of a flat SNAP_ESCAPE keeps the hold zone from overlapping the next
		// snap's capture zone, so escaping one snap hands off to a free zone (or a
		// clean snap-in) rather than teleporting straight into the neighbour.
		if (snapped_to !== null) {
			if (
				Math.abs(raw - snapped_to) <= snapReach(snapped_to, Math.sign(raw - snapped_to))
			) {
				return snapped_to;
			}
			snapped_to = null;
		}

		// Not locked to anything: capture the nearest snap within SNAP_RADIUS
		// (never reaching past the handoff midpoint for tightly-spaced snaps).
		let nearest_snap = -1;
		let min_dist = Infinity;

		for (const snap of snaps) {
			const dist = Math.abs(raw - snap);
			const capture = Math.min(SNAP_RADIUS, snapReach(snap, Math.sign(raw - snap)));
			if (dist < min_dist && dist <= capture) {
				min_dist = dist;
				nearest_snap = snap;
			}
		}

		if (nearest_snap >= 0) {
			snapped_to = nearest_snap;
			return nearest_snap;
		}
		return raw;
	}

	function updatePosition(clientX: number, clientY: number) {
		if (!container) return;
		const rect = container.getBoundingClientRect();
		let raw: number;
		if (vertical) {
			raw = ((clientY - rect.top) / rect.height) * 100;
		} else {
			raw = ((clientX - rect.left) / rect.width) * 100;
		}

		let newPosition: number;
		if (raw < 0) {
			newPosition = 0;
		} else if (raw > 100) {
			newPosition = 100;
		} else {
			newPosition = Math.round(raw * 100) / 100;
			newPosition = snapPosition(newPosition);
		}

		if (newPosition !== position) {
			position = newPosition;
			onchange?.({ position });
		}
	}

	function updateOvershoot() {
		if (!container) return;
		const rect = container.getBoundingClientRect();
		const dimension = vertical ? rect.height : rect.width;
		const raw_pct = vertical
			? (last_pointer_coord - rect.top) / rect.height
			: (last_pointer_coord - rect.left) / rect.width;

		if (raw_pct < 0 || raw_pct > 1) {
			// Edge rubber band (tanh bounded)
			const overflow_px = (raw_pct < 0 ? raw_pct : raw_pct - 1) * dimension;
			const max_shift = 24;
			overshoot_px = max_shift * Math.tanh(overflow_px / 100);
		} else if (snapped_to !== null) {
			// Magnetic snap gravity — the handle clings to the snap and only
			// reluctantly follows the pointer until the escape boundary, giving
			// an obvious "gravity well" feel before it pops free. The well radius
			// must equal the escape reach (snapReach): at t === 1 the eased curve
			// returns the full radius, so the divider sits exactly under the
			// pointer at the boundary — making the handoff seamless instead of a
			// jump when the snap releases the handle.
			const snapped_pct = snapped_to / 100;
			const pull_px = (raw_pct - snapped_pct) * dimension;
			const well_radius_px =
				(snapReach(snapped_to, Math.sign(raw_pct - snapped_pct)) / 100) * dimension;

			if (well_radius_px < 1) {
				overshoot_px = 0;
			} else {
				const t = Math.min(1, Math.abs(pull_px) / well_radius_px);
				const gravity = 0.16;
				const eased = gravity * t + (1 - gravity) * t * t;
				overshoot_px = Math.sign(pull_px) * eased * well_radius_px;
			}
		} else {
			overshoot_px = 0;
		}
	}

	function handlePointerDown(e: PointerEvent) {
		if (skeleton) return;
		e.preventDefault();
		pointer_moved = false;
		// A finger on the image may be scrolling the page past it: the CSS leaves
		// the cross-axis pan to the browser, which cancels the pointer once the
		// swipe turns out to be a scroll. So the drag waits for a move along the
		// drag axis, and a tap positions through the click. (Positioned on every
		// press, the page could not be scrolled over the image at all.)
		if (e.pointerType === 'touch' && !handle_el?.contains(e.target as Node)) {
			pending_touch = { id: e.pointerId, x: e.clientX, y: e.clientY };
			return;
		}
		startDrag(e);
	}

	function startDrag(e: PointerEvent) {
		dragging = true;
		last_pointer_coord = vertical ? e.clientY : e.clientX;
		container?.setPointerCapture(e.pointerId);
		updatePosition(e.clientX, e.clientY);
		updateOvershoot();
	}

	function handlePointerMove(e: PointerEvent) {
		if (pending_touch?.id === e.pointerId) {
			const along = Math.abs(
				vertical ? e.clientY - pending_touch.y : e.clientX - pending_touch.x,
			);
			const across = Math.abs(
				vertical ? e.clientX - pending_touch.x : e.clientY - pending_touch.y,
			);
			if (along <= across) return;
			pending_touch = null;
			pointer_moved = true;
			startDrag(e);
			return;
		}
		if (!dragging) return;
		e.preventDefault();
		pointer_moved = true;
		updatePosition(e.clientX, e.clientY);
	}

	function handlePointerUp(e: PointerEvent) {
		if (pending_touch?.id === e.pointerId) pending_touch = null;
		if (!dragging) return;
		dragging = false;
		snapped_to = null;
		if (Math.abs(overshoot_px) > 0.5) {
			force_overflow = true;
			clearTimeout(overflow_timer);
			overflow_timer = setTimeout(() => {
				force_overflow = false;
			}, 400);
		}
		overshoot_px = 0;
		(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
	}

	function handleContainerClick(e: MouseEvent) {
		if (skeleton) return;
		// The browser fires a click after every press+release. When that release
		// concluded a drag, the divider is already positioned (and may have just
		// snapped) — re-running updatePosition here would reset position to the
		// drop point with snap state cleared, leaving the release spring to settle
		// somewhere other than the snap it animated toward. Only handle genuine
		// clicks (no drag movement); presses are already positioned in pointerdown.
		if (pointer_moved) {
			pointer_moved = false;
			return;
		}
		updatePosition(e.clientX, e.clientY);
	}

	function handleKeyDown(e: KeyboardEvent) {
		if (skeleton) return;
		const step = e.shiftKey ? 10 : 1;
		let newPosition = position;

		// Up raises a horizontal slider's value, as in every other slider; a
		// vertical divider follows the arrow, since its value grows downward.
		const key =
			e.key === 'ArrowUp' && !vertical
				? 'ArrowRight'
				: e.key === 'ArrowDown' && !vertical
					? 'ArrowLeft'
					: e.key;
		switch (key) {
			case 'ArrowLeft':
			case 'ArrowUp':
				e.preventDefault();
				newPosition = position - step;
				break;
			case 'ArrowRight':
			case 'ArrowDown':
				e.preventDefault();
				newPosition = position + step;
				break;
			case 'Home':
				e.preventDefault();
				newPosition = 0;
				break;
			case 'End':
				e.preventDefault();
				newPosition = 100;
				break;
			default:
				return;
		}

		newPosition = Math.min(100, Math.max(0, newPosition));
		if (newPosition !== position) {
			position = newPosition;
			onchange?.({ position });
		}
	}

	// Window-level pointermove for overshoot (works even when pointer is outside container)
	$effect(() => {
		if (!dragging) return;

		function onMove(e: PointerEvent) {
			last_pointer_coord = vertical ? e.clientY : e.clientX;
			updateOvershoot();
		}

		window.addEventListener('pointermove', onMove);
		return () => window.removeEventListener('pointermove', onMove);
	});
</script>

{#if skeleton}
	<!-- Ghost of the real component: image well + divider/handle + label
	     pills, so the user sees "a comparison slider will appear here". -->
	<div
		class={['comparison', 'skeleton', class_name].filter(Boolean).join(' ')}
		class:vertical
		{id}
		aria-hidden="true">
		<div class="skeleton-inner">
			{#if show_labels}
				<span class="skeleton-label label-before"></span>
				<span class="skeleton-label label-after"></span>
			{/if}
			<div class="skeleton-divider">
				<div class="skeleton-handle"></div>
			</div>
		</div>
	</div>
{:else}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class={['comparison', class_name].filter(Boolean).join(' ')}
		class:vertical
		class:dragging
		class:overflowing={needs_visible_overflow}
		{id}
		bind:this={container}
		onclick={handleContainerClick}
		onpointerdown={handlePointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointercancel={handlePointerUp}>
		<img class="before" src={before} alt={before_alt} draggable="false" />

		<img
			class="after"
			src={after}
			alt={after_alt}
			draggable="false"
			style:clip-path={afterClipPath} />

		{#if show_labels}
			<span class="label label-before">{label_before}</span>
			<span class="label label-after">{label_after}</span>
		{/if}

		<div
			class="divider"
			class:vertical
			style={dividerStyle}
			style:--divider-overshoot="{overshoot_px}px">
			<div
				class="handle"
				role="slider"
				tabindex="0"
				aria-orientation={vertical ? 'vertical' : undefined}
				bind:this={handle_el}
				aria-valuenow={Math.round(clampedPosition)}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-label="Comparison slider"
				onkeydown={handleKeyDown}>
				{#if vertical}
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M7 9l5-5 5 5M7 15l5 5 5-5" />
					</svg>
				{:else}
					<!-- Chevrons pointing both ways: the old 6px solid triangles read as a
					     blank disc. -->
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />
					</svg>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.comparison {
		--handle-size: 40px;
		--handle-color: var(--cmp-handle, #fff);
		--handle-shadow: 0 0 6px rgba(0, 0, 0, 0.3), 0 2px 8px rgba(0, 0, 0, 0.15);
		--divider-color: var(--cmp-divider, #fff);
		--divider-width: var(--width-divider, 2px);
		--label-bg: var(--cmp-label-bg, rgba(0, 0, 0, 0.55));
		--label-color: var(--cmp-label-text, #fff);
		--label-padding: var(--padding-label, 4px 10px);
		--label-radius: var(--radius-md, 4px);
		--label-font-size: var(--text-sm, 0.8125rem);
		/* Rounded media corners — override with --cmp-radius (0 to disable). Clamped
		   so an over-rounded radius can't blob this large surface — see --radius-cap. */
		--_radius: min(var(--cmp-radius, var(--radius-xl, 20px)), var(--radius-cap, 40px));

		position: relative;
		overflow: hidden;
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		/* The browser keeps the cross-axis swipe, so the page still scrolls over
		   the image; the handle itself takes every direction. */
		touch-action: pan-y;
		user-select: none;
		-webkit-user-select: none;
		cursor: ew-resize;

		&.vertical {
			touch-action: pan-x;
			cursor: ns-resize;
		}

		&.dragging {
			cursor: grabbing;
		}

		&.overflowing {
			overflow: visible;
		}

		&.skeleton {
			cursor: default;
			touch-action: auto;
			user-select: auto;
		}
	}

	/* The real component's height comes from the image, which is unknowable
	   while loading — default to a 16/9 media well (override with
	   --cmp-aspect to match the real images and avoid any layout shift). */
	.skeleton-inner {
		width: 100%;
		min-height: 200px;
		aspect-ratio: var(--cmp-aspect, 16 / 9);
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		background-color: var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1));
		position: relative;
		overflow: hidden;
	}

	.skeleton-inner::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 1;
		transform: translateX(-100%);
		background-image: linear-gradient(
			105deg,
			transparent 25%,
			var(--skeleton-sheen, rgb(from var(--color-text, #888) r g b / 0.12)) 50%,
			transparent 75%
		);
		animation: delight-skeleton-shimmer var(--skeleton-duration, 2.4s) ease-in-out
			infinite;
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

	/* Ghost divider + handle at the resting snap position. The handle
	   breathes gently so the placeholder feels alive even between sweeps. */
	.skeleton-divider {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: var(--divider-width);
		transform: translateX(-50%);
		background: var(--divider-color);
		opacity: 0.55;

		.vertical & {
			top: 50%;
			bottom: auto;
			left: 0;
			right: 0;
			width: auto;
			height: var(--divider-width);
			transform: translateY(-50%);
		}
	}

	.skeleton-handle {
		position: absolute;
		top: 50%;
		left: 50%;
		translate: -50% -50%;
		width: var(--handle-size);
		height: var(--handle-size);
		border-radius: var(--radius-full, 9999px);
		background: var(--handle-color);
		box-shadow: var(--handle-shadow);
		opacity: 0.75;
		animation: comparison-handle-breathe 2.4s ease-in-out infinite;
	}

	@keyframes comparison-handle-breathe {
		50% {
			scale: 1.08;
		}
	}

	/* Ghost label pills in the real labels' corners */
	.skeleton-label {
		position: absolute;
		z-index: 2;
		width: 4.5em;
		height: calc(1em + 8px);
		font-size: var(--label-font-size);
		border-radius: var(--label-radius);
		background: var(--label-bg);
		opacity: 0.45;
	}

	@media (prefers-reduced-motion: reduce) {
		.skeleton-inner::after,
		.skeleton-handle {
			animation: none;
		}
	}

	img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		/* The container clips to the rounded corners except while the divider
		   overshoots (overflow: visible) — round the images too so the corners
		   hold up during that drag. */
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}

		&.before {
			position: relative;
		}

		&.after {
			position: absolute;
			inset: 0;
			transition: clip-path 300ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

			.dragging & {
				transition: none;
			}
		}
	}

	.label {
		position: absolute;
		padding: var(--label-padding);
		background: var(--label-bg);
		color: var(--label-color);
		font-size: var(--label-font-size);
		font-weight: 500;
		border-radius: var(--label-radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--label-radius) * var(--squircle-ratio, 2));
		}
		pointer-events: none;
		z-index: 2;
		line-height: 1;
	}

	.label-before {
		top: 12px;
		left: 12px;
	}

	.label-after {
		bottom: 12px;
		right: 12px;
	}

	.divider {
		position: absolute;
		z-index: 3;
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: none;
		transition: transform 300ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

		&::before {
			content: '';
			position: absolute;
			background: var(--divider-color);
		}

		&:not(.vertical) {
			width: 0;
			transform: translateX(var(--divider-overshoot, 0px));
			&::before {
				width: var(--divider-width);
				top: 0;
				bottom: 0;
				left: calc(var(--divider-width) / -2);
			}
		}

		&.vertical {
			height: 0;
			transform: translateY(var(--divider-overshoot, 0px));
			&::before {
				height: var(--divider-width);
				left: 0;
				right: 0;
				top: calc(var(--divider-width) / -2);
			}
		}

		.dragging & {
			transition: none;
		}
	}

	.handle {
		position: relative;
		width: var(--handle-size);
		height: var(--handle-size);
		border-radius: 50%;
		background: color-mix(in oklch, var(--handle-color) 55%, transparent);
		box-shadow: var(--handle-shadow);
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: auto;
		touch-action: none;
		cursor: grab;
		flex-shrink: 0;
		z-index: 1;
		outline: none;
		backdrop-filter: blur(10px) saturate(140%);
		-webkit-backdrop-filter: blur(10px) saturate(140%);
		border: 1px solid rgba(255, 255, 255, 0.5);
		transition:
			box-shadow 150ms ease,
			background 150ms ease;

		@media (hover: hover) {
			&:hover {
				background: color-mix(in oklch, var(--handle-color) 70%, transparent);
				/* Snap the tint in on hover; the base rule eases it back out on leave. */
				transition: box-shadow 150ms ease;
			}
		}

		&:focus-visible {
			box-shadow:
				var(--handle-shadow),
				0 0 0 3px var(--focus-ring-color, var(--color-action, #3b82f6));
		}

		.dragging & {
			cursor: grabbing;
			background: color-mix(in oklch, var(--handle-color) 80%, transparent);
		}

		svg {
			width: 22px;
			height: 22px;
			color: rgba(0, 0, 0, 0.75);
			fill: none;
			stroke: currentColor;
			stroke-width: 2.25;
			stroke-linecap: round;
			stroke-linejoin: round;
			pointer-events: none;
		}
	}
</style>

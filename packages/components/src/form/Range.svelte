<script lang="ts">
	import { tooltip } from '@delightstack/utilities';
	import { flushSync, getContext, untrack } from 'svelte';
	import type { FormContext } from './Form.svelte';
	import { onFormReset } from './form-reset.js';
	import type { FieldsetContext } from './Fieldset.svelte';
	import { roundToStep, snapToStep, stepCount } from './range-step.js';

	const propId = $props.id();
	let {
		/** Current value: number for single, [number, number] for range mode.
		 *  When omitted inside a Form (with a name), the value is driven by the
		 *  form data instead. */
		value = $bindable() as number | [number, number] | undefined,

		/** Minimum value */
		min = 0,

		/** Maximum value */
		max = 100,

		/** Step increment */
		step = 1,

		/** Whether to show two thumbs for range selection */
		range = false,

		/** Whether the slider is disabled */
		disabled = false,

		/** Size preset: 0=small, 1=default, 2=medium, 3=large */
		size = '1' as '0' | '1' | '2' | '3',

		/** Whether to show the current value near the thumb */
		show_value = false,

		/** Whether to display stop indicator dots at each step */
		show_ticks = false,

		/** Custom labels for tick positions */
		tick_labels = undefined as string[] | undefined,

		/** Custom formatter for displayed values */
		format_value = undefined as ((n: number) => string) | undefined,

		/** Label text displayed above the slider */
		label = undefined as string | undefined,

		/** Tooltip message shown on hover */
		tooltip: tooltip_message = undefined as string | undefined,

		/** Whether the slider uses dense spacing */
		dense = false,

		/** Whether the slider uses comfortable spacing */
		comfortable = false,

		/** Whether to display the slider vertically */
		vertical = false,

		/** The id of the slider element */
		id = propId,

		/** Name attribute for hidden input(s) */
		name = undefined as string | undefined,

		/** Error message shown below the slider */
		error = '',

		/** Parses & validates the value (e.g. a database table form field's
		 *  `parse`). Inside a Form it is registered with the form, which runs it
		 *  on the form's validation timing. */
		parse = undefined as ((value: unknown) => unknown) | undefined,

		/** Accessible label for the slider thumb(s) when no visible `label` is
		 *  shown (e.g. an icon-only slider). Takes precedence over `label`. */
		aria_label = undefined as string | undefined,

		/** Custom class name */
		class: class_name = '',

		/** Called when value changes (on pointerup / change) */
		onchange = undefined as
			| ((detail: { value: number | [number, number] }) => void)
			| undefined,

		/** Called during dragging */
		oninput = undefined as
			| ((detail: { value: number | [number, number] }) => void)
			| undefined,
	} = $props();

	let lower_hovering = $state(false);
	let upper_hovering = $state(false);
	let lower_dragging = $state(false);
	let upper_dragging = $state(false);
	let drag_wrapper: HTMLElement | null = null;
	let active_thumb = $state<'lower' | 'upper' | null>(null);
	let overshoot_px = $state(0);

	/* ------------------------------------------------------------------ */
	/*  Form context integration                                           */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');
	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');
	let lower_input = $state<HTMLInputElement | undefined>(undefined);
	let upper_input = $state<HTMLInputElement | undefined>(undefined);

	/**
	 * Context-driven mode: inside a Form, with a name, and no value passed,
	 * the slider value flows through the form data. Decided once at mount so
	 * an explicit binding is never overwritten by the form.
	 */
	const context_driven = untrack(() => !!(form_ctx && name && value === undefined));

	/** Disabled merges the parent form's disabled/submitting state and a Fieldset's */
	const effectively_disabled = $derived(
		disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);

	/** Error from the local prop or the parent form context */
	const resolved_error = $derived.by(() => {
		if (error) return error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return '';
	});

	// Register with a parent Form (focus-on-error target + field validator).
	$effect(() => {
		if (!form_ctx || !name) return;
		if (lower_input) form_ctx.register(name, lower_input, parse);
		return () => form_ctx.unregister(name);
	});

	// Pull the value from the form data. Declared before the push effect so it
	// runs first on mount — the form's value wins over the prop default.
	function pullFormValue() {
		if (!context_driven || !form_ctx || !name) return;
		const ctx_value = form_ctx.getValue(name);
		if (range) {
			if (
				Array.isArray(ctx_value) &&
				(!Array.isArray(value) || ctx_value[0] !== value[0] || ctx_value[1] !== value[1])
			) {
				value = [Number(ctx_value[0]), Number(ctx_value[1])];
			}
		} else if (ctx_value != null) {
			const next = Number(ctx_value);
			if (!Number.isNaN(next) && next !== value) value = next;
		}
	}
	// Read now as well, so the first render (and the server's HTML) already shows
	// the form's value: read in the effect alone, the slider drew at its default
	// first and then glided to it
	untrack(pullFormValue);
	$effect(pullFormValue);

	// Push the current value into the form data. Called synchronously from the
	// value-change handlers (not a $effect) so the form data is fresh before the
	// pull effect above re-runs — otherwise it would read the stale value and
	// clobber the change. Writing does not depend on context_driven: a bound
	// value still has to reach the submitted form data.
	function pushValue() {
		if (form_ctx && name) form_ctx.setValue(name, emitValue());
	}

	const lower_value = $derived(
		range && Array.isArray(value) ? value[0] : ((value as number | undefined) ?? 0),
	);
	const upper_value = $derived(range && Array.isArray(value) ? value[1] : max);

	const lower_pct = $derived(((lower_value - min) / (max - min)) * 100);
	const upper_pct = $derived(((upper_value - min) / (max - min)) * 100);

	// Native range inputs offset the thumb center from raw percentage by
	// handleWidth * (0.5 - ratio). Compute this so track segments align with the thumb.
	const lower_thumb_offset = $derived(0.5 - lower_pct / 100);
	const upper_thumb_offset = $derived(0.5 - upper_pct / 100);

	const is_dragging = $derived(lower_dragging || upper_dragging);

	/**
	 * Both thumbs on one value in the upper half: the lower input goes on top,
	 * so a press there grabs the thumb that can move down alone. (The upper
	 * input lies over the lower, so at the maximum a drag could only move both
	 * together, and they never came apart.)
	 */
	const lower_raised = $derived(range && lower_value >= upper_value && lower_pct > 50);

	// Visual pixel offsets for track segments to follow the handle during magnetic drag
	const lower_visual_offset = $derived(active_thumb === 'lower' ? overshoot_px : 0);
	const upper_visual_offset = $derived(active_thumb === 'upper' ? overshoot_px : 0);

	const tick_count = $derived(stepCount(min, max, step));

	function formatDisplay(n: number): string {
		if (format_value) return format_value(n);
		return String(n);
	}

	/** Spoken value: the formatted text when a formatter is given */
	function valueText(n: number): string | undefined {
		return format_value ? format_value(n) : undefined;
	}

	function emitValue() {
		return range ? ([lower_value, upper_value] as [number, number]) : lower_value;
	}

	function onLowerInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const v = Number(input.value);
		if (range) {
			value = [v, Math.max(v, upper_value)] as [number, number];
		} else {
			value = v;
		}
		pushValue();
		oninput?.({ value: emitValue() });
		// Recompute overshoot now that value has snapped, so the DOM update
		// includes an overshoot consistent with the new thumb position
		if (is_dragging) updateOvershoot();
	}

	function onUpperInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const v = Number(input.value);
		value = [Math.min(v, lower_value), v] as [number, number];
		pushValue();
		oninput?.({ value: emitValue() });
		if (is_dragging) updateOvershoot();
	}

	/** The user finished a change: mark the field touched and report the value. */
	function commitValue() {
		if (form_ctx && name) form_ctx.setTouched(name);
		onchange?.({ value: emitValue() });
	}

	/** The value the slider started with, which a native form reset goes back to. */
	const default_value = untrack(() => value);

	/* A native reset of a plain <form> moves the inputs to their default (the
	   midpoint, as Svelte never writes the attribute) while the slider kept
	   showing the old value. Go back to the starting value, and put the inputs
	   on what the slider shows. */
	$effect(() =>
		onFormReset(lower_input, () => {
			if (!context_driven) value = default_value;
			flushSync();
			if (lower_input) lower_input.value = String(lower_value);
			if (upper_input) upper_input.value = String(upper_value);
		}),
	);

	function rawPctFromPointer(e: PointerEvent): number {
		if (!drag_wrapper) return 0;
		const rect = drag_wrapper.getBoundingClientRect();
		return vertical
			? 1 - (e.clientY - rect.top) / rect.height
			: (e.clientX - rect.left) / rect.width;
	}

	function valueFromPointer(e: PointerEvent): number {
		const pct = Math.max(0, Math.min(1, rawPctFromPointer(e)));
		return snapToStep(min + pct * (max - min), min, max, step);
	}

	function setValueForThumb(v: number) {
		if (range && Array.isArray(value)) {
			if (active_thumb === 'lower') {
				value = [v, Math.max(v, upper_value)] as [number, number];
			} else {
				value = [Math.min(v, lower_value), v] as [number, number];
			}
		} else {
			value = v;
		}
		pushValue();
	}

	// --- Track click-and-drag (custom pointer capture on wrapper) ---

	/**
	 * A touch on the track, waiting for its first move (a drag) or its release
	 * (a tap) before it moves a thumb: a touch that turns into a page scroll
	 * gets a pointercancel and changes nothing. (Moving the thumb on touchstart
	 * set the slider whenever a scroll started on it.)
	 */
	let pending_touch: 'lower' | 'upper' | null = null;
	/** Where that touch went down */
	let touch_start = { x: 0, y: 0 };
	/** Whether the drag under way started on the track (a native thumb drag commits on change) */
	let track_drag = false;
	/**
	 * The thumb input a track-style press began on (a touch on a vertical
	 * slider). That input runs its own press too, and Chrome ends it with a
	 * change event, whose handler commits: committing at pointerup as well
	 * reported the drag twice.
	 */
	let native_press: HTMLInputElement | null = null;

	/** The press ended: commit once, leaving it to the native change when there is one */
	function commitPress() {
		const input = native_press;
		native_press = null;
		if (!input) return commitValue();
		// The change comes in the same task as the pointerup; a browser that
		// sends none still gets its one commit
		let changed = false;
		const mark = () => (changed = true);
		input.addEventListener('change', mark, { once: true });
		setTimeout(() => {
			input.removeEventListener('change', mark);
			if (!changed) commitValue();
		});
	}

	function onTrackPointerDown(e: PointerEvent) {
		if (effectively_disabled) return;
		// A press on a thumb is the native input's drag, except a touch on a
		// vertical one: Chrome only slides a native thumb by touch along the
		// input's own axis, and the rotation is on this wrapper, so it never
		// moved. Those touches drag as the track does.
		const thumb_input = e.target instanceof HTMLInputElement ? e.target : null;
		if (thumb_input && !(vertical && e.pointerType === 'touch')) return;
		e.preventDefault();
		native_press = thumb_input;

		drag_wrapper = e.currentTarget as HTMLElement;
		const v = valueFromPointer(e);

		let thumb: 'lower' | 'upper' = 'lower';
		if (thumb_input) {
			thumb = thumb_input === upper_input ? 'upper' : 'lower';
		} else if (range && Array.isArray(value)) {
			const lower_dist = Math.abs(v - lower_value);
			const upper_dist = Math.abs(v - upper_value);
			// Thumbs on one value: the side of the press picks the one that can move there alone
			thumb =
				lower_dist < upper_dist || (lower_dist === upper_dist && v <= lower_value)
					? 'lower'
					: 'upper';
		}

		drag_wrapper.setPointerCapture(e.pointerId);
		// As a native slider does: the pressed slider takes focus, so the arrow
		// keys move it next (preventDefault above stops the press from focusing
		// anything), and like a pointer press it shows no focus ring (Chrome
		// counts a script focus as a keyboard one)
		(thumb === 'upper' ? upper_input : lower_input)?.focus({
			preventScroll: true,
			focusVisible: false,
		} as FocusOptions);
		if (e.pointerType === 'touch') {
			pending_touch = thumb;
			touch_start = { x: e.clientX, y: e.clientY };
			return;
		}
		startTrackDrag(thumb);
		setValueForThumb(v);
		oninput?.({ value: emitValue() });
	}

	function startTrackDrag(thumb: 'lower' | 'upper') {
		track_drag = true;
		active_thumb = thumb;
		if (thumb === 'lower') lower_dragging = true;
		else upper_dragging = true;
	}

	function onTrackPointerMove(e: PointerEvent) {
		if (pending_touch) {
			// Chrome sends one move before it cancels a touch to scroll: a move
			// across the slider waits for that cancel, one along it starts the drag
			const dx = Math.abs(e.clientX - touch_start.x);
			const dy = Math.abs(e.clientY - touch_start.y);
			if (vertical ? dx > dy : dy > dx) return;
			startTrackDrag(pending_touch);
			pending_touch = null;
		}
		// Only track drags move the value here; a native thumb drag's moves
		// bubble from the input, and its own input handler follows them
		if (!active_thumb || !track_drag) return;
		setValueForThumb(valueFromPointer(e));
		oninput?.({ value: emitValue() });
	}

	function onTrackPointerUp(e: PointerEvent) {
		if (pending_touch) {
			// A tap: the thumb goes where it landed
			active_thumb = pending_touch;
			pending_touch = null;
			setValueForThumb(valueFromPointer(e));
			oninput?.({ value: emitValue() });
			active_thumb = null;
			drag_wrapper = null;
			commitPress();
			return;
		}
		// A native thumb drag bubbles its pointerup here too: it ends on
		// lostpointercapture, and its change event commits (committing here as
		// well reported it twice)
		if (!active_thumb || !track_drag) return;
		endTrackDrag();
		commitPress();
	}

	/** The browser took the pointer (a scroll, a system gesture): end the drag where it is */
	function onTrackPointerCancel() {
		const moved = !!active_thumb && track_drag;
		pending_touch = null;
		if (!moved) {
			native_press = null;
			if (!active_thumb) drag_wrapper = null;
			return;
		}
		endTrackDrag();
		commitPress();
	}

	function endTrackDrag() {
		if (active_thumb === 'lower') lower_dragging = false;
		else if (active_thumb === 'upper') upper_dragging = false;
		track_drag = false;
		active_thumb = null;
		overshoot_px = 0;
		drag_wrapper = null;
	}

	// --- Native thumb drag detection via pointer capture events ---
	// The browser internally sets pointer capture on the input when dragging
	// the thumb. gotpointercapture/lostpointercapture fire regardless of
	// the CSS pointer-events property.

	function onThumbCaptureStart(thumb: 'lower' | 'upper', e: Event) {
		if (active_thumb) return; // Already in a custom track drag
		active_thumb = thumb;
		drag_wrapper = (e.currentTarget as HTMLElement).parentElement as HTMLElement;
		if (thumb === 'lower') lower_dragging = true;
		else upper_dragging = true;
	}

	function onThumbCaptureEnd(thumb: 'lower' | 'upper') {
		if (active_thumb !== thumb) return; // Wasn't our drag
		if (thumb === 'lower') lower_dragging = false;
		else upper_dragging = false;
		active_thumb = null;
		overshoot_px = 0;
		drag_wrapper = null;
	}

	// --- Overshoot computation (shared by pointermove and oninput) ---

	let last_pointer_coord = 0;

	function updateOvershoot() {
		if (!drag_wrapper) return;
		const rect = drag_wrapper.getBoundingClientRect();
		const raw_pct = vertical
			? 1 - (last_pointer_coord - rect.top) / rect.height
			: (last_pointer_coord - rect.left) / rect.width;

		if (raw_pct < 0 || raw_pct > 1) {
			// Edge rubber band
			const overflow_px = (raw_pct < 0 ? raw_pct : raw_pct - 1) * rect.width;
			const max_shift = 24;
			overshoot_px = max_shift * Math.tanh(overflow_px / 100);
		} else {
			// Magnetic tick gravity — uses the ACTUAL current value (not our
			// own snap) so the overshoot is always consistent with the thumb
			// position. Uses a smooth easing that reaches full-follow at the
			// midpoint between ticks, guaranteeing visual continuity at snaps.
			const current_val = active_thumb === 'lower' ? lower_value : upper_value;
			const snapped_pct = (current_val - min) / (max - min);
			const pull_px = (raw_pct - snapped_pct) * rect.width;
			const step_px = (step / (max - min)) * rect.width;
			const half_step_px = step_px / 2;

			if (half_step_px < 1) {
				overshoot_px = 0;
			} else {
				// Smooth ease: starts at gravity rate near tick, reaches
				// full follow at midpoint (continuity across snaps)
				const t = Math.min(1, Math.abs(pull_px) / half_step_px);
				const gravity = 0.15;
				const eased = gravity * t + (1 - gravity) * t * t;
				overshoot_px = Math.sign(pull_px) * eased * half_step_px;
			}
		}
	}

	// --- Window-level pointermove for overshoot (works for both drag sources) ---

	$effect(() => {
		if (!is_dragging) return;

		function onMove(e: PointerEvent) {
			last_pointer_coord = vertical ? e.clientY : e.clientX;
			updateOvershoot();
		}

		window.addEventListener('pointermove', onMove);
		return () => window.removeEventListener('pointermove', onMove);
	});
</script>

<div
	class={['range-container', `size-${size}`, class_name].filter(Boolean).join(' ')}
	class:disabled={effectively_disabled}
	class:dense
	class:comfortable
	class:vertical
	class:has-error={!!resolved_error}
	class:has-tick-labels={show_ticks && !!tick_labels?.length}
	class:dragging={is_dragging}
	{@attach tooltip_message ? tooltip(tooltip_message) : () => {}}>
	{#if label}
		<label for={id}>{label}</label>
	{/if}

	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="range-wrapper"
		data-no-drag
		onpointerdown={onTrackPointerDown}
		onpointermove={onTrackPointerMove}
		onpointerup={onTrackPointerUp}
		onpointercancel={onTrackPointerCancel}>
		{#if show_value}
			<span
				class="value-tooltip"
				class:visible={lower_hovering || lower_dragging}
				style:left="calc({lower_pct}% + var(--handle-width) * {lower_thumb_offset})">
				{formatDisplay(lower_value)}
			</span>
			{#if range}
				<span
					class="value-tooltip"
					class:visible={upper_hovering || upper_dragging}
					style:left="calc({upper_pct}% + var(--handle-width) * {upper_thumb_offset})">
					{formatDisplay(upper_value)}
				</span>
			{/if}
		{/if}

		<!-- Track segments follow the handle's visual position (including magnetic overshoot) -->
		{#if range}
			<div
				class="track-segment inactive"
				style:left="0"
				style:width="calc({lower_pct}% + var(--handle-width) * {lower_thumb_offset} - var(--gap)
				+ {lower_visual_offset}px)">
			</div>
			<div
				class="track-segment active"
				style:left="calc({lower_pct}% + var(--handle-width) * {lower_thumb_offset} + var(--gap)
				+ {lower_visual_offset}px)"
				style:width="calc({upper_pct - lower_pct}% + var(--handle-width) * {upper_thumb_offset -
					lower_thumb_offset} - var(--gap) * 2 + {upper_visual_offset -
					lower_visual_offset}px)">
			</div>
			<div
				class="track-segment inactive"
				style:left="calc({upper_pct}% + var(--handle-width) * {upper_thumb_offset} + var(--gap)
				+ {upper_visual_offset}px)"
				style:right="0">
			</div>
		{:else}
			<div
				class="track-segment active"
				style:left="0"
				style:width="calc({lower_pct}% + var(--handle-width) * {lower_thumb_offset} - var(--gap)
				+ {lower_visual_offset}px)">
			</div>
			<div
				class="track-segment inactive"
				style:left="calc({lower_pct}% + var(--handle-width) * {lower_thumb_offset} + var(--gap)
				+ {lower_visual_offset}px)"
				style:right="0">
			</div>
		{/if}

		<input
			type="range"
			bind:this={lower_input}
			{id}
			{name}
			{min}
			{max}
			{step}
			disabled={effectively_disabled}
			value={lower_value}
			class="lower"
			class:raised={lower_raised}
			aria-valuenow={lower_value}
			aria-valuemin={min}
			aria-valuemax={range ? upper_value : max}
			aria-valuetext={valueText(lower_value)}
			aria-label={aria_label || label || 'Range value'}
			aria-invalid={!!resolved_error || undefined}
			aria-describedby={resolved_error ? `${id}-error` : undefined}
			oninput={onLowerInput}
			onchange={commitValue}
			onpointerenter={() => (lower_hovering = true)}
			onpointerleave={() => (lower_hovering = false)}
			ongotpointercapture={(e) => onThumbCaptureStart('lower', e)}
			onlostpointercapture={() => onThumbCaptureEnd('lower')} />

		{#if range}
			<input
				bind:this={upper_input}
				type="range"
				{name}
				{min}
				{max}
				{step}
				disabled={effectively_disabled}
				value={upper_value}
				class="upper"
				aria-valuenow={upper_value}
				aria-valuemin={lower_value}
				aria-valuemax={max}
				aria-valuetext={valueText(upper_value)}
				aria-invalid={!!resolved_error || undefined}
				aria-describedby={resolved_error ? `${id}-error` : undefined}
				aria-label={aria_label
					? `${aria_label} upper`
					: label
						? `${label} upper`
						: 'Range upper value'}
				oninput={onUpperInput}
				onchange={commitValue}
				onpointerenter={() => (upper_hovering = true)}
				onpointerleave={() => (upper_hovering = false)}
				ongotpointercapture={(e) => onThumbCaptureStart('upper', e)}
				onlostpointercapture={() => onThumbCaptureEnd('upper')} />
		{/if}

		<!-- Visual handle(s). Positioned from the raw value (like the track fill)
		     so they glide smoothly on programmatic value changes and never
		     step-snap the way a native range thumb does. The native input above
		     stays transparent but interactive (drag / keyboard / focus). -->
		<div
			class="handle lower"
			class:hovering={lower_hovering}
			class:dragging={lower_dragging}
			style:left="calc({lower_pct}% + var(--handle-width) * {lower_thumb_offset}
			+ {lower_visual_offset}px)">
		</div>
		{#if range}
			<div
				class="handle upper"
				class:hovering={upper_hovering}
				class:dragging={upper_dragging}
				style:left="calc({upper_pct}% + var(--handle-width) * {upper_thumb_offset}
				+ {upper_visual_offset}px)">
			</div>
		{/if}

		{#if show_ticks && tick_count <= 50}
			<div class="ticks" aria-hidden="true">
				{#each { length: tick_count + 1 } as _, i}
					{@const tick_value = roundToStep(min + i * step, min, step)}
					{@const tick_pct = ((tick_value - min) / (max - min)) * 100}
					{@const tick_offset = 0.5 - tick_pct / 100}
					<span
						class="tick"
						class:active={tick_value >= (range ? lower_value : min) &&
							tick_value <= (range ? upper_value : lower_value)}
						style:left="calc({tick_pct}% + var(--handle-width) * {tick_offset})">
						{#if tick_labels && tick_labels[i] !== undefined}
							<span class="tick-label">{tick_labels[i]}</span>
						{/if}
					</span>
				{/each}
			</div>
		{/if}
	</div>

	{#if show_value && !show_ticks}
		<div class="value-display">
			<span>{formatDisplay(lower_value)}</span>
			{#if range}
				<span>{formatDisplay(upper_value)}</span>
			{/if}
		</div>
	{/if}

	{#if resolved_error}
		<span class="error-text" id="{id}-error">{resolved_error}</span>
	{/if}
</div>

<style>
	.range-container {
		--handle-width: 8px;
		--handle-height: 24px;
		--active-height: 6px;
		--inactive-height: 4px;
		--gap: 7px;
		--fill-color: var(--color-action, hsl(220 70% 55%));
		/* The same color as the fill, until the brand is too pale to see on the page */
		--_edge: inset 0 0 0 1px light-dark(var(--color-action-fg), var(--color-action));
		/* Ink at low alpha rather than a ramp step, so the unfilled track stays
		   visible on any surface in both schemes (bg-muted vanished in dark). */
		--track-bg: color-mix(in oklch, var(--color-text, currentColor) 16%, transparent);

		display: flex;
		flex-direction: column;
		gap: 0.5em;
		width: 100%;
		font-size: var(--control-font-1, 1rem);

		&.dense {
			gap: 0.25em;
		}
		&.comfortable {
			gap: 0.75em;
		}

		.error-text {
			font-size: 0.8em;
			color: var(--color-error-fg, var(--color-error, #d32f2f));
		}

		/* Sizes */
		&.size-0 {
			--handle-width: 6px;
			--handle-height: 20px;
			--active-height: 4px;
			--inactive-height: 4px;
			--gap: 6px;
			font-size: var(--control-font-0, 0.875rem);
		}
		&.size-1 {
			--handle-width: 8px;
			--handle-height: 24px;
			--active-height: 6px;
			--inactive-height: 4px;
			--gap: 7px;
			font-size: var(--control-font-1, 1rem);
		}
		&.size-2 {
			--handle-width: 10px;
			--handle-height: 28px;
			--active-height: 7px;
			--inactive-height: 4px;
			--gap: 9px;
			font-size: var(--control-font-2, 1.125rem);
		}
		&.size-3 {
			--handle-width: 12px;
			--handle-height: 32px;
			--active-height: 8px;
			--inactive-height: 5px;
			--gap: 10px;
			font-size: var(--control-font-3, 1.25rem);
		}
	}

	label {
		color: var(--color-text, inherit);
		font-weight: 500;
		line-height: 1.4;
	}

	.range-wrapper {
		position: relative;
		height: var(--handle-height);
		display: flex;
		align-items: center;
		cursor: pointer;
		/* A touch that moves along the slider drags it; one that moves across
		   scrolls the page. Without it, the page took every touch drag that
		   started on the track (the browser cancels the pointer to scroll), and
		   a vertical slider could not be dragged at all. */
		touch-action: pan-y;
	}

	/* Track segments */
	.track-segment {
		position: absolute;
		top: 50%;
		transform: translateY(-50%);
		border-radius: 999px;
		pointer-events: none;
	}

	.track-segment.active {
		height: var(--active-height);
		background: var(--fill-color);
		box-shadow: var(--_edge);
		transition:
			left 100ms ease,
			width 100ms ease,
			height 200ms ease,
			box-shadow 200ms ease;
	}

	.track-segment.inactive {
		height: var(--inactive-height);
		background: var(--track-bg);
		transition:
			left 100ms ease,
			width 100ms ease,
			right 100ms ease,
			height 200ms ease;
	}

	/* During drag: no position transition (track follows handle via reactive offset) */
	.dragging .track-segment.active {
		transition: height 200ms ease;
	}
	.dragging .track-segment.inactive {
		transition: height 200ms ease;
	}

	/* Track grows on hover (only where there is hover: a touch screen keeps
	   :hover on what was tapped last) */
	@media (hover: hover) {
		.range-container:not(.disabled):hover .track-segment.active {
			height: calc(var(--active-height) + 2px);
		}
		.range-container:not(.disabled):hover .track-segment.inactive {
			height: calc(var(--inactive-height) + 2px);
		}
	}

	/* Native range inputs. Kept transparent and interactive for drag, keyboard
	   and focus — the visible handle is the `.handle` element below, positioned
	   from the raw value so it never step-snaps. */
	input {
		position: absolute;
		width: 100%;
		height: var(--handle-height);
		margin: 0;
		padding: 0;
		background: transparent;
		appearance: none;
		-webkit-appearance: none;
		pointer-events: none;
		/* The focus ring is drawn on the thumb below. Without this the global
		   *:focus-visible ring boxes the whole (invisible) input. */
		outline: none;
		box-shadow: none;
		z-index: 2;
	}

	/* The lower input, on top of the upper where both thumbs sit on one value */
	input.raised {
		z-index: 3;
	}

	input::-webkit-slider-runnable-track {
		height: var(--active-height);
		background: transparent;
		border: none;
	}
	input::-moz-range-track {
		height: var(--active-height);
		background: transparent;
		border: none;
	}

	/* Invisible interaction thumb — the visible bar is `.handle`. Kept sized so
	   the drag/keyboard hit target and the focus ring match the handle. */
	input::-webkit-slider-thumb {
		-webkit-appearance: none;
		appearance: none;
		width: var(--handle-width);
		height: var(--handle-height);
		background: transparent;
		border: none;
		cursor: pointer;
		pointer-events: auto;
		margin-top: calc((var(--active-height) - var(--handle-height)) / 2);
	}
	input::-moz-range-thumb {
		width: var(--handle-width);
		height: var(--handle-height);
		background: transparent;
		border: none;
		cursor: pointer;
		pointer-events: auto;
	}

	/* Focus ring — drawn on the (transparent) thumb so it traces the handle box */
	input:focus-visible::-webkit-slider-thumb {
		outline: 2px solid var(--focus-ring-color, var(--color-action));
		outline-offset: 2px;
		border-radius: calc(var(--handle-width) / 2);
	}
	input:focus-visible::-moz-range-thumb {
		outline: 2px solid var(--focus-ring-color, var(--color-action));
		outline-offset: 2px;
		border-radius: calc(var(--handle-width) / 2);
	}

	input:disabled {
		cursor: not-allowed;
	}
	input:disabled::-webkit-slider-thumb {
		cursor: not-allowed;
	}
	input:disabled::-moz-range-thumb {
		cursor: not-allowed;
	}

	/* M3-style vertical bar handle (the visible thumb). */
	.handle {
		position: absolute;
		top: 50%;
		width: var(--handle-width);
		height: var(--handle-height);
		border-radius: calc(var(--handle-width) / 2);
		background: var(--fill-color);
		box-shadow: var(--_edge);
		transform: translate(-50%, -50%);
		pointer-events: none;
		z-index: 2;
		/* Glide to the new position on programmatic value changes (matches the
		   track segments). The transform/box-shadow ease the hover grow + halo. */
		transition:
			left 100ms ease,
			transform 200ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1)),
			box-shadow 150ms ease;
	}

	/* Handle hover: widen + grow taller + halo */
	.range-container:not(.disabled) .handle.hovering {
		transform: translate(-50%, -50%) scale(1.5, 1.3);
		box-shadow:
			var(--_edge),
			0 0 0 8px rgb(from var(--fill-color) r g b / 0.12);
	}

	/* During drag: bigger scale + larger halo, and instant position tracking
	   (no `left`/`transform` easing) so it stays pinned under the pointer. */
	.range-container:not(.disabled) .handle.dragging {
		transform: translate(-50%, -50%) scale(1.5, 1.15);
		box-shadow:
			var(--_edge),
			0 0 0 12px rgb(from var(--fill-color) r g b / 0.18);
	}
	.handle.dragging {
		transition: box-shadow 150ms ease;
	}

	.disabled .handle {
		background: var(--color-action-disabled, hsl(0 0% 70%));
		box-shadow: none;
	}

	.disabled {
		opacity: 0.5;
	}

	/* Ticks — M3 stop indicator dots on the track */
	.ticks {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		bottom: 0;
		pointer-events: none;
		z-index: 3;
	}

	.tick {
		position: absolute;
		top: 50%;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: var(--fill-color);
		opacity: 0.6;
		transform: translate(-50%, -50%);
	}
	.tick.active {
		background: var(--color-action-text, white);
		opacity: 0.6;
	}

	.tick-label {
		position: absolute;
		top: calc(var(--handle-height) / 2 + 6px);
		left: 50%;
		transform: translateX(-50%);
		font-size: 0.75em;
		color: var(--color-text-muted, inherit);
		white-space: nowrap;
	}

	/* Value tooltip */
	.value-tooltip {
		position: absolute;
		bottom: calc(100% + 8px);
		transform: translateX(-50%) translateY(4px);
		background: var(--color-action-active, hsl(220 70% 50%));
		color: var(--color-action-text, white);
		padding: 2px 8px;
		border-radius: 4px;
		font-size: 0.8em;
		font-weight: 600;
		white-space: nowrap;
		pointer-events: none;
		z-index: 3;
		opacity: 0;
		visibility: hidden;
		transition:
			opacity 150ms ease,
			transform 150ms ease,
			visibility 150ms ease;
	}

	.value-tooltip.visible {
		opacity: 1;
		visibility: visible;
		transform: translateX(-50%) translateY(0);
	}

	/* Tooltip arrow */
	.value-tooltip::after {
		content: '';
		position: absolute;
		top: 100%;
		left: 50%;
		transform: translateX(-50%);
		border: 4px solid transparent;
		border-top-color: var(--color-action-active, hsl(220 70% 50%));
	}

	/* Value display below */
	.value-display {
		display: flex;
		justify-content: space-between;
		color: var(--color-text-muted, inherit);
		font-size: 0.85em;
		font-variant-numeric: tabular-nums;
	}

	.has-tick-labels .range-wrapper {
		margin-bottom: 1.5em;
	}

	/* ========== Vertical mode ========== */
	.range-container.vertical {
		width: fit-content;
		align-items: center;
		overflow: visible;

		.range-wrapper {
			/* Rotate the horizontal slider to render vertically.
			   The wrapper's CSS "width" becomes the visual height. */
			width: var(--range-height, 200px);
			transform-origin: 0 0;
			transform: rotate(-90deg) translateX(-100%);
			/* The rotation doesn't change the box the layout sees, so shape that box to
			   what shows: a handle-wide, range-tall column. Then the label and value
			   center on the slider, and what follows starts below it instead of under
			   a slider that runs out of its container. */
			margin-right: calc(var(--handle-height) - var(--range-height, 200px));
			margin-bottom: calc(var(--range-height, 200px) - var(--handle-height));
			/* Along the slider is up and down on screen now */
			touch-action: pan-x;
		}

		/* Vertical tooltip: reposition to the right of the handle, counter-rotate text */
		.value-tooltip {
			/* In rotated space, "bottom: 100%" places the tooltip to the visual-left.
			   Switch to "top: 100%" so it appears to the visual-right instead. */
			bottom: auto;
			top: calc(100% + 8px);
			transform: translateX(-50%) translateY(-4px) rotate(90deg) translateX(18px);

			&.visible {
				transform: translateX(-50%) translateY(0) rotate(90deg) translateX(10px);
			}

			/* Arrow points left instead of down */
			&::after {
				top: 50%;
				left: auto;
				right: 100%;
				transform: translateY(-50%);
				border-top-color: transparent;
				border-right-color: var(--color-action-active, hsl(220 70% 50%));
			}
		}

		.tick-label {
			transform: translateX(-50%) rotate(90deg);
		}
	}
	/* Forced colours drop background colours, which draw the whole slider
	   (handle, fill and track), so paint them with system colours. */
	@media (forced-colors: active) {
		.track-segment,
		.handle,
		.tick {
			forced-color-adjust: none;
		}
		.track-segment.active,
		.handle {
			background: Highlight;
		}
		.track-segment.inactive {
			background: CanvasText;
		}
		.tick {
			background: CanvasText;
		}
		.tick.active {
			background: HighlightText;
		}
		.disabled {
			.track-segment.active,
			.handle {
				background: GrayText;
			}
		}
	}

	/* Reduced motion: state still changes, but nothing travels — transitions
	   keep only color/opacity, and presses and hover lifts stay put. Loading
	   spinners keep spinning (a frozen ring stops reading as "busy"). */
	@media (prefers-reduced-motion: reduce) {
		.range-container,
		.range-container * {
			transition-property:
				color, background-color, border-color, opacity, fill, stroke, box-shadow !important;
		}
		.range-container:active,
		.range-container *:active,
		.range-container *:hover {
			translate: none !important;
			scale: none !important;
		}
	}
</style>

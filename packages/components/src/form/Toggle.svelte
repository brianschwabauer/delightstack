<script lang="ts" generics="Indeterminate extends boolean = false">
	import { ripple, tooltip } from '@delightstack/utilities';
	import { flushSync, getContext, untrack, type Snippet } from 'svelte';
	import type { FormContext } from './Form.svelte';
	import { onFormReset } from './form-reset.js';
	import type { FieldsetContext } from './Fieldset.svelte';

	/** `boolean` normally; widened to `boolean | null` in indeterminate mode */
	type Checked = Indeterminate extends true ? boolean | null : boolean;

	const propId = $props.id();
	let {
		/**
		 * Whether the toggle is checked. In three-state mode this can also be
		 * `null` — the in-between state, shown as a third stop in the middle of
		 * the track. When omitted inside a Form (with a name), the state is
		 * driven by the form data instead.
		 */
		checked = $bindable() as Checked | undefined,

		/**
		 * Whether the toggle supports a third, in-between state. When true,
		 * `checked` is `boolean | null` and clicking cycles
		 * false → null → true → false; the track also lengthens so all three
		 * thumb stops keep distinct touch targets.
		 */
		indeterminate = false as Indeterminate,

		/** Tri-state mode (set by optional non-defaulted boolean form fields):
		 *  enables the same three-stop track as `indeterminate`, with
		 *  null/undefined meaning "unanswered" (the middle stop). Unlike
		 *  Checkbox, the user can cycle back to the middle state. */
		tristate = false,

		/** The field's default value (set by defaulted boolean form fields):
		 *  shown when the form data has no value yet, so the display matches
		 *  what saving would persist. */
		default_checked = undefined as boolean | undefined,

		/** An error message shown below the toggle */
		error = undefined as string | undefined,

		/** Parses & validates the value (e.g. a database table form field's
		 *  `parse`). Inside a Form it is registered with the form, which runs
		 *  it on the form's validation timing. */
		parse = undefined as ((value: unknown) => unknown) | undefined,

		/** Whether the toggle is disabled */
		disabled = false,

		/** Size preset: 0=32x18, 1=44x24, 2=52x28, 3=68x36 */
		size = '1' as '0' | '1' | '2' | '3',

		/** Label text displayed alongside the toggle */
		label = undefined as string | undefined,

		/** Position of the label relative to the toggle */
		label_position = 'end' as 'start' | 'end',

		/** Label displayed when toggle is on */
		on_label = undefined as string | undefined,

		/** Label displayed when toggle is off */
		off_label = undefined as string | undefined,

		/** Name attribute for the hidden input */
		name = undefined as string | undefined,

		/** Value attribute for the hidden input */
		value = undefined as string | undefined,

		/** Tooltip message shown on hover */
		tooltip: tooltip_message = undefined as string | undefined,

		/** Whether the toggle uses dense spacing */
		dense = false,

		/** Whether the toggle uses comfortable spacing */
		comfortable = false,

		/** The id of the toggle element */
		id = propId,

		/** Custom class name */
		class: class_name = '',

		/** Snippet for a custom icon inside the thumb */
		thumb_icon = undefined as Snippet | undefined,

		/** Called when the toggle value changes */
		onchange = undefined as ((detail: { checked: Checked }) => void) | undefined,
	} = $props();

	let pressed = $state(false);

	/* ------------------------------------------------------------------ */
	/*  Form context integration                                           */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');
	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');
	let input_element = $state<HTMLInputElement | undefined>(undefined);

	/** Disabled by the prop, the Form (which includes while it submits), or a Fieldset */
	const is_disabled = $derived(
		disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);

	$effect(() => {
		if (!form_ctx || !name) return;
		if (input_element) form_ctx.register(name, input_element, parse);
		return () => {
			if (name) form_ctx.unregister(name);
		};
	});

	/** Whether the three-stop track is active (explicit prop or tri-state field) */
	const three_state = $derived(!!indeterminate || tristate);

	/**
	 * Context-driven mode: inside a Form, with a name, and no checked prop,
	 * the toggle mirrors the form data (e.g. an entity's draft) —
	 * `<Toggle {...field.is_public} />` needs no bind:checked.
	 */
	const context_driven = untrack(() => !!(form_ctx && name && checked === undefined));

	function pullFormValue() {
		if (!context_driven || !form_ctx || !name) return;
		const ctx_value = form_ctx.getValue(name);
		let next: Checked;
		if (ctx_value === undefined || ctx_value === null) {
			// Unanswered: three-state shows the middle stop, defaulted fields
			// show their default, plain booleans show off
			next = (three_state ? null : (default_checked ?? false)) as Checked;
		} else {
			next = Boolean(ctx_value) as Checked;
		}
		if (next !== checked) checked = next;
	}
	// Read now as well, so the first render (and the server's HTML) already
	// shows the form's value: read in the effect alone, the thumb slid across on load
	untrack(pullFormValue);
	$effect(pullFormValue);

	/** Error from running `parse` standalone. Inside a Form the form runs
	 *  `parse` instead (it was registered above), so this never sets there. */
	let parse_error = $state<string | undefined>(undefined);

	function runParse() {
		if (!parse || form_ctx) return;
		try {
			parse(checked);
			parse_error = undefined;
		} catch (e) {
			parse_error = e instanceof Error ? e.message : 'Invalid value';
		}
	}

	/** Error from the local prop, standalone parse, or form context */
	const resolved_error = $derived.by(() => {
		if (error !== undefined) return error;
		if (parse_error) return parse_error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return undefined;
	});

	/** The effective state — an omitted checked prop means the middle stop
	 *  (three-state) or off, until the form context supplies a value. */
	const current = $derived(
		(checked === undefined
			? three_state && context_driven
				? null
				: false
			: checked) as Checked,
	);

	/** The state the toggle started in, which a native form reset goes back to. */
	const default_state = untrack(() => checked);

	/* A native reset of a plain <form> puts the checkbox back to its default
	   attribute, which Svelte never writes, while the toggle kept showing the
	   old state. Go back to the starting state, as a native checkbox does, and
	   put the checkbox back in step with it. */
	$effect(() =>
		onFormReset(input_element, () => {
			if (!context_driven) {
				checked = default_state;
				parse_error = undefined;
			}
			flushSync();
			if (input_element) {
				input_element.checked = current === true;
				input_element.indeterminate = current === null;
			}
		}),
	);

	const state_label = $derived(
		current === true ? on_label : current === false ? off_label : undefined,
	);

	function setChecked(next: Checked) {
		if (next === checked) return;
		checked = next;
		if (form_ctx && name) {
			form_ctx.setValue(name, checked);
			form_ctx.setTouched(name);
		} else {
			runParse();
		}
		onchange?.({ checked });
	}

	function toggle() {
		if (is_disabled) return;
		if (three_state) {
			// Cycle off → middle → on → off (matching the legacy three-state toggle)
			setChecked((current === false ? null : current === null ? true : false) as Checked);
		} else {
			setChecked(!current as Checked);
		}
	}

	/* Space is the native checkbox's own click (handled in onchange); Enter and
	   the arrows are added here. */
	function onKeyDown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			toggle();
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			// Arrows step between stops directly (no cycling), so a three-state
			// toggle can go null -> false without passing through true.
			e.preventDefault();
			const order = (three_state ? [false, null, true] : [false, true]) as Checked[];
			const next = order[order.indexOf(current) + (e.key === 'ArrowRight' ? 1 : -1)];
			if (next !== undefined && !is_disabled) setChecked(next);
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Thumb dragging                                                     */
	/*                                                                     */
	/*  The thumb can be dragged straight to any stop (so a three-state    */
	/*  toggle can go null -> false in one gesture). While dragging, the   */
	/*  thumb follows the pointer through a magnetic "stop gravity" curve  */
	/*  (same shape as Range's tick gravity): it lags near a stop and only */
	/*  reaches full pointer-follow at the midpoint between stops, so each */
	/*  stop — including the centre — has a felt basin. Past the track     */
	/*  ends a tanh rubber band resists harder the further you pull. On    */
	/*  release the inline transform is dropped and the thumb springs to   */
	/*  its stop via the CSS spring transition.                            */
	/* ------------------------------------------------------------------ */

	let dragging = $state(false);
	let drag_x = $state(0);
	/** Swallows the click the label synthesizes right after a drag ends */
	let recently_dragged = false;
	let drag_origin = 0; // viewport x where translateX(0) puts the thumb's left edge
	let drag_travel = 0; // max translateX while pressed (thumb is press-widened)
	let drag_half_thumb = 0;
	let drag_start_client_x = 0;

	/** The thumb stops — translateX px paired with the value each represents */
	function dragStops(): { x: number; value: Checked }[] {
		if (three_state) {
			return [
				{ x: 0, value: false as Checked },
				{ x: drag_travel / 2, value: null as Checked },
				{ x: drag_travel, value: true as Checked },
			];
		}
		return [
			{ x: 0, value: false as Checked },
			{ x: drag_travel, value: true as Checked },
		];
	}

	function onTrackPointerDown(e: PointerEvent) {
		if (is_disabled) return;
		pressed = true;
		const track = e.currentTarget as HTMLElement;
		const rect = track.getBoundingClientRect();
		const cs = getComputedStyle(track);
		const thumb_size = parseFloat(cs.getPropertyValue('--thumb-size'));
		const offset = parseFloat(cs.getPropertyValue('--thumb-offset'));
		const grow = parseFloat(cs.getPropertyValue('--thumb-press-grow'));
		/* Measure against the press-widened thumb so the drag stops land exactly
		   on the .pressed CSS stop positions. */
		const thumb_w = thumb_size + grow;
		drag_origin = rect.left + offset;
		drag_travel = rect.width - thumb_w - offset * 2;
		drag_half_thumb = thumb_w / 2;
		drag_start_client_x = e.clientX;
		try {
			track.setPointerCapture(e.pointerId);
		} catch {
			/* pointer already gone */
		}
	}

	function onTrackPointerMove(e: PointerEvent) {
		if (!pressed || is_disabled) return;
		if (!dragging) {
			/* A few px of slop so taps stay clicks (the label's native click
			   handles those) */
			if (Math.abs(e.clientX - drag_start_client_x) < 3) return;
			dragging = true;
		}
		updateDrag(e.clientX);
	}

	function updateDrag(client_x: number) {
		const desired = client_x - drag_origin - drag_half_thumb;
		const stops = dragStops();
		const last = stops[stops.length - 1];

		if (desired < 0 || desired > last.x) {
			/* Rubber band past the ends — tanh saturates, so resistance grows the
			   further you pull and the track feels like it's pulling back. */
			const edge = desired < 0 ? stops[0] : last;
			const overflow = desired - edge.x;
			const max_shift = drag_half_thumb * 0.8;
			drag_x = edge.x + max_shift * Math.tanh(overflow / 40);
			setChecked(edge.value);
			return;
		}

		/* Magnetic stop gravity: ease from a slow near-stop crawl to full
		   pointer-follow exactly at the midpoint between stops — continuous
		   across basins, so the thumb never jumps as the value snaps. */
		let nearest = stops[0];
		for (const s of stops) {
			if (Math.abs(desired - s.x) < Math.abs(desired - nearest.x)) nearest = s;
		}
		const half_step = drag_travel / (stops.length - 1) / 2;
		const pull = desired - nearest.x;
		const t = half_step > 0 ? Math.min(1, Math.abs(pull) / half_step) : 1;
		const gravity = 0.15;
		const eased = gravity * t + (1 - gravity) * t * t;
		drag_x = nearest.x + Math.sign(pull) * eased * half_step;
		setChecked(nearest.value);
	}

	/* Fires after pointerup (capture auto-releases) AND on pointercancel, so
	   one handler ends the gesture for taps, drags and aborted touches alike. */
	function endDrag() {
		pressed = false;
		if (!dragging) return;
		dragging = false;
		recently_dragged = true;
		setTimeout(() => (recently_dragged = false), 300);
	}
</script>

<label
	class={['toggle', `size-${size}`, class_name].filter(Boolean).join(' ')}
	class:checked={current === true}
	class:mixed={current === null}
	class:indeterminate={three_state}
	class:has-error={!!resolved_error}
	class:disabled={is_disabled}
	class:dense
	class:comfortable
	class:pressed
	class:dragging
	class:label-start={label_position === 'start'}
	for={id}
	{@attach tooltip_message ? tooltip(tooltip_message) : () => {}}>
	{#if label && label_position === 'start'}
		<span class="label" id="{id}-label">{label}</span>
	{/if}

	<!-- The native checkbox is the one focusable control (a switch, or a
	     checkbox with a mixed state in three-state mode); the track below is
	     its visual stand-in. -->
	<input
		bind:this={input_element}
		type="checkbox"
		role={three_state ? undefined : 'switch'}
		{name}
		{value}
		{id}
		disabled={is_disabled}
		checked={current === true}
		indeterminate={current === null}
		aria-labelledby={label ? `${id}-label` : undefined}
		aria-invalid={!!resolved_error || undefined}
		aria-describedby={resolved_error ? `${id}-error` : undefined}
		onkeydown={onKeyDown}
		onclick={(e) => {
			/* A drag just set the value directly — swallow the synthesized label
			   click so it can't immediately cycle the value again. */
			if (recently_dragged) {
				e.preventDefault();
				e.stopPropagation();
			}
		}}
		onchange={(e) => {
			toggle();
			/* The native click already flipped the box; pin the DOM back to the
			   component's (possibly three-state) value. The reactive attributes
			   above can't be relied on here — when e.g. false → null, the derived
			   `checked === true` is false both before and after, so Svelte sees
			   no change to flush while the browser has flipped the property. */
			e.currentTarget.checked = current === true;
			e.currentTarget.indeterminate = current === null;
		}} />

	<!-- Pointer drags only; a tap reaches the input through the label -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<span
		class="track"
		aria-hidden="true"
		onpointerdown={onTrackPointerDown}
		onpointermove={onTrackPointerMove}
		onlostpointercapture={endDrag}
		{@attach ripple({ enabled: !is_disabled, opacity: 0.15 })}>
		<span
			class="thumb"
			style:transform={dragging ? `translateX(${drag_x}px)` : undefined}>
			{#if thumb_icon}
				<span class="thumb-icon">{@render thumb_icon()}</span>
			{/if}
		</span>
	</span>

	{#if state_label}
		<span class="state-label">{state_label}</span>
	{/if}

	{#if label && label_position === 'end'}
		<span class="label" id="{id}-label">{label}</span>
	{/if}

	{#if resolved_error}
		<span class="error-text" id="{id}-error">{resolved_error}</span>
	{/if}
</label>

<style>
	/* Visually-hidden native checkbox, kept for form submission + a11y */
	input {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.toggle {
		--track-width: 44px;
		--track-height: 24px;
		--thumb-size: 18px;
		--thumb-offset: 3px;
		/* The rendered track width — indeterminate mode stretches it (below) */
		--_track-width: var(--track-width);
		--thumb-travel: calc(
			var(--_track-width) - var(--thumb-size) - var(--thumb-offset) * 2
		);
		--thumb-press-grow: 4px;

		/* Off-state palette: a mid-tone neutral track (clearly visible against
		   the page bg in BOTH schemes — bg-muted all but vanished in dark mode)
		   under a near-white neutral thumb. High handle/track contrast, and no
		   brand-tinted thumb fighting a gray track; the on state keeps the
		   saturated action-colored pair. */
		--_track-off: var(--color-border-active, light-dark(hsl(0 0% 72%), hsl(0 0% 52%)));
		--_thumb-off: light-dark(#fff, hsl(0 0% 95%));

		/* One row: a long label wraps beside the track, never under it */
		display: inline-flex;
		align-items: center;
		gap: 0.625em;
		cursor: pointer;
		user-select: none;
		-webkit-tap-highlight-color: transparent;
		position: relative;

		/* label_position="start" puts the label first in the markup, so the row
		   isn't reversed (reversing it too sent the label back to the end) */

		/* Sizes */
		&.size-0 {
			--track-width: 32px;
			--track-height: 18px;
			--thumb-size: 12px;
			--thumb-offset: 3px;
			--thumb-press-grow: 2px;
			font-size: var(--control-font-0, 0.875rem);
		}
		&.size-1 {
			--track-width: 44px;
			--track-height: 24px;
			--thumb-size: 18px;
			--thumb-offset: 3px;
			--thumb-press-grow: 4px;
			font-size: var(--control-font-1, 1rem);
		}
		&.size-2 {
			--track-width: 52px;
			--track-height: 28px;
			--thumb-size: 22px;
			--thumb-offset: 3px;
			--thumb-press-grow: 4px;
			font-size: var(--control-font-2, 1.125rem);
		}
		&.size-3 {
			--track-width: 68px;
			--track-height: 36px;
			--thumb-size: 28px;
			--thumb-offset: 4px;
			--thumb-press-grow: 6px;
			font-size: var(--control-font-3, 1.25rem);
		}

		&.dense {
			gap: 0.375em;
		}
		&.comfortable {
			gap: 1em;
		}
		/* The error takes a line of its own under the row. The label starts from no
		   width and grows, so it still wraps beside the track. */
		&.has-error {
			flex-wrap: wrap;
			.label {
				flex: 1 1 0%;
			}
		}

		/* Indeterminate mode adds a third (middle) thumb stop, so the track gets
		   more runway — each stop keeps a distinct, comfortably-sized touch
		   target. --thumb-travel derives from --_track-width, so the stops spread
		   out with it automatically. */
		&.indeterminate {
			--_track-width: calc(var(--track-width) * 1.25);
		}
	}

	/* Track */
	.track {
		position: relative;
		display: inline-flex;
		align-items: center;
		width: var(--_track-width);
		height: var(--track-height);
		border-radius: var(--track-height);
		background-color: var(--_track-off);
		transition:
			background-color 0.2s ease,
			transform 200ms ease;
		flex-shrink: 0;
		outline: none;
		/* Keeps the ripple (z-index -1) above the track's fill and under the thumb */
		isolation: isolate;
		/* Horizontal drags are ours; vertical pans stay with the browser (a
		   vertical scroll mid-gesture fires pointercancel and ends the drag). */
		touch-action: pan-y;

		/* Pressed dip — perspective is baked into the transform so the recede
		   is centred on the track itself, not on the whole labelled control
		   (a parent `perspective` made the track lean toward the label). */
		&:active {
			transform: perspective(100px)
				translate3d(0, 1px, clamp(-10px, calc(0.2em - 12px), -2px));
		}
	}

	.disabled .track:active {
		transform: none;
	}

	input:focus-visible + .track {
		outline: 2px solid var(--focus-ring-color, var(--color-action));
		outline-offset: 2px;
	}

	.checked .track {
		background-color: var(--color-action, hsl(220 70% 55%));
		/* The same color as the fill, until the brand is too pale to see on the page */
		box-shadow: inset 0 0 0 1px light-dark(var(--color-action-fg), var(--color-action));
	}

	/* Hover: the track's tint snaps in and eases back out (the base rule's
	   transition); the press dip keeps its ease */
	@media (hover: hover) {
		.toggle:not(.disabled):hover .track {
			background-color: color-mix(in oklch, var(--_track-off), currentColor 14%);
			transition: transform 200ms ease;
		}
		.toggle.checked:not(.disabled):hover .track {
			background-color: var(
				--color-action-active,
				color-mix(in oklch, var(--color-action, hsl(220 70% 55%)), black 12%)
			);
		}
	}

	/* Thumb */
	.thumb {
		position: absolute;
		left: var(--thumb-offset);
		width: var(--thumb-size);
		height: var(--thumb-size);
		border-radius: 50%;
		background-color: var(--_thumb-off);
		display: flex;
		align-items: center;
		justify-content: center;
		transform: translateX(0);
		cursor: grab;
		transition:
			transform 300ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1)),
			background-color 0.2s ease,
			width 0.15s ease,
			left 0.15s ease;
		box-shadow: 0 1px 3px light-dark(rgb(0 0 0 / 0.2), transparent);
	}

	/* Instant pointer tracking while dragging — the inline transform drives
	   the position; the spring above only plays on release/settle. */
	.dragging .thumb {
		cursor: grabbing;
		transition:
			background-color 0.2s ease,
			width 0.15s ease,
			left 0.15s ease;
	}
	.dragging .track {
		cursor: grabbing;
	}

	/* On: thumb returns to the action-text tint so it pairs with the action
	   track (the off thumb is neutral — see --_thumb-off). */
	.checked .thumb {
		transform: translateX(var(--thumb-travel));
		background-color: var(--color-action-text, white);
	}

	/* Middle stop (indeterminate `null`) — halfway along the track */
	.mixed .thumb {
		transform: translateX(calc(var(--thumb-travel) / 2));
	}

	/* Press state: widen thumb */
	.pressed:not(.disabled) .thumb {
		width: calc(var(--thumb-size) + var(--thumb-press-grow));
	}
	.pressed.checked:not(.disabled) .thumb {
		width: calc(var(--thumb-size) + var(--thumb-press-grow));
		transform: translateX(calc(var(--thumb-travel) - var(--thumb-press-grow)));
	}
	/* A pressed middle thumb grows symmetrically so it stays centred */
	.pressed.mixed:not(.disabled) .thumb {
		width: calc(var(--thumb-size) + var(--thumb-press-grow));
		transform: translateX(calc((var(--thumb-travel) - var(--thumb-press-grow)) / 2));
	}

	.thumb-icon {
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: calc(var(--thumb-size) * 0.6);
		line-height: 1;
		color: var(--color-action, hsl(220 70% 55%));
	}

	/* Disabled */
	.disabled {
		cursor: not-allowed;
		opacity: 0.5;
		pointer-events: none;
	}
	.disabled .track,
	.disabled .thumb {
		pointer-events: auto;
		cursor: not-allowed;
	}

	/* Labels — the pressed dip bakes its own perspective like the track, so
	   each piece recedes toward its own centre */
	.label {
		min-width: 0;
		overflow-wrap: break-word;
		color: var(--color-text, inherit);
		line-height: 1.4;
		transition: transform 200ms ease;
		&:active {
			transform: perspective(100px)
				translate3d(0, 1px, clamp(-10px, calc(0.2em - 12px), -2px));
		}
	}
	.state-label {
		color: var(--color-text, inherit);
		font-size: 0.875em;
		line-height: 1.4;
		transition: transform 200ms ease;
		&:active {
			transform: perspective(100px)
				translate3d(0, 1px, clamp(-10px, calc(0.2em - 12px), -2px));
		}
	}
	.error-text {
		width: 100%;
		font-size: 0.8em;
		color: var(--color-error-fg, var(--color-error, #d32f2f));
	}
	/* Forced colours drop background colours, which carry the whole on/off
	   state here, so paint the track and thumb with system colours. */
	@media (forced-colors: active) {
		.track,
		.thumb {
			forced-color-adjust: none;
		}
		.track {
			background-color: Canvas;
			box-shadow: inset 0 0 0 1px CanvasText;
		}
		.thumb {
			background-color: CanvasText;
		}
		.checked .track {
			background-color: Highlight;
			box-shadow: none;
		}
		.checked .thumb {
			background-color: HighlightText;
		}
		.disabled .track {
			box-shadow: inset 0 0 0 1px GrayText;
		}
		.disabled .thumb,
		.disabled.checked .track {
			background-color: GrayText;
		}
		.disabled.checked .thumb {
			background-color: Canvas;
		}
		input:focus-visible + .track {
			outline-color: Highlight;
		}
	}

	/* Reduced motion: state still changes, but nothing travels — transitions
	   keep only color/opacity, and presses and hover lifts stay put. Loading
	   spinners keep spinning (a frozen ring stops reading as "busy"). */
	@media (prefers-reduced-motion: reduce) {
		.toggle,
		.toggle * {
			transition-property:
				color, background-color, border-color, opacity, fill, stroke, box-shadow !important;
		}
		.toggle:active,
		.toggle *:active,
		.toggle *:hover {
			translate: none !important;
			scale: none !important;
		}
	}
</style>

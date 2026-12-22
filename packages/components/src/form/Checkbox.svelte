<script lang="ts">
	import { ripple, tooltip } from '@delightstack/utilities';
	import { flushSync, getContext, untrack } from 'svelte';
	import type { FormContext } from './Form.svelte';
	import { onFormReset } from './form-reset.js';
	import type { FieldsetContext } from './Fieldset.svelte';

	const propId = $props.id();
	let {
		/** Whether the checkbox is checked. When omitted inside a Form (with a
		 *  name), the checked state is driven by the form data instead. */
		checked = $bindable() as boolean | undefined,

		/** Whether the checkbox is in an indeterminate state */
		indeterminate = false,

		/** The value submitted with form data */
		value = '',

		/** Whether the checkbox is disabled */
		disabled = false,

		/** The size of the checkbox. 0=16px, 1=20px, 2=24px, 3=28px */
		size = '1' as '0' | '1' | '2' | '3',

		/** The label text for the checkbox */
		label = '',

		/** A description shown below the label */
		description = '',

		/** An error message shown below the checkbox */
		error = '',

		/** Parses & validates the value (e.g. a database table form field's
		 *  `parse`). Inside a Form it is registered with the form, which runs it
		 *  on the form's validation timing. */
		parse = undefined as ((value: unknown) => unknown) | undefined,

		/** Tri-state mode (set by optional non-defaulted boolean form fields):
		 *  a null/undefined value means "unanswered" and displays as
		 *  indeterminate. Clicking resolves to checked, matching the browser's
		 *  native indeterminate-checkbox behavior — use Toggle for a control
		 *  the user can cycle back to the middle state. */
		tristate = false,

		/** The field's default value (set by defaulted boolean form fields):
		 *  shown when the form data has no value yet, so the display matches
		 *  what saving would persist. */
		default_checked = undefined as boolean | undefined,

		/** Whether the checkbox is required */
		required = false,

		/** The tooltip message shown on hover */
		tooltip: tooltip_message = '',

		/** Whether the checkbox should display in a condensed view */
		dense = false,

		/** Whether the checkbox should display in an expanded view */
		comfortable = false,

		/** The ID of the checkbox element */
		id = propId,

		/** The name attribute for the hidden input */
		name = '',

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** Called when the checked state changes */
		onchange = undefined as
			| ((detail: { checked: boolean; value: string }) => void)
			| undefined,
	} = $props();

	const sizes: Record<string, number> = { '0': 16, '1': 20, '2': 24, '3': 28 };
	const px = $derived(sizes[size] ?? 20);

	let animation = $state<'none' | 'check' | 'uncheck'>('none');
	let indicator_element = $state<HTMLElement | undefined>(undefined);
	let input_element = $state<HTMLInputElement | undefined>(undefined);

	/* ------------------------------------------------------------------ */
	/*  Form context integration                                           */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');
	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');

	/** Disabled by the prop, the Form (which includes while it submits), or a Fieldset */
	const is_disabled = $derived(
		disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);

	$effect(() => {
		if (!form_ctx || !name) return;
		if (indicator_element) form_ctx.register(name, indicator_element, parse);
		return () => {
			if (name) form_ctx.unregister(name);
		};
	});

	/**
	 * Context-driven mode: inside a Form, with a name, and no checked prop,
	 * the checkbox mirrors the form data (e.g. an entity's draft) —
	 * `<Checkbox {...field.is_public} />` needs no bind:checked.
	 */
	const context_driven = untrack(() => !!(form_ctx && name && checked === undefined));

	function pullFormValue() {
		if (!context_driven || !form_ctx || !name) return;
		const ctx_value = form_ctx.getValue(name);
		let next: boolean | undefined;
		if (ctx_value === undefined || ctx_value === null) {
			// Unanswered: tri-state fields stay undefined (indeterminate display),
			// defaulted fields show their default, plain booleans show unchecked
			next = tristate ? undefined : (default_checked ?? false);
		} else {
			next = Boolean(ctx_value);
		}
		if (next !== checked) checked = next;
	}
	// Read now as well, so the first render (and the server's HTML) already
	// shows the form's value: read in the effect alone, the checkmark drew in on load
	untrack(pullFormValue);
	$effect(pullFormValue);

	/** The state the checkbox started in, which a native form reset goes back to. */
	const default_state = untrack(() => checked);

	/* A native reset of a plain <form> puts the hidden input back to its default
	   attribute, which Svelte never writes, while the checkbox kept showing the
	   old state. Go back to the starting state, as a native checkbox does, and put
	   the input back in step with it. */
	$effect(() =>
		onFormReset(input_element, () => {
			if (!context_driven) checked = default_state;
			flushSync();
			if (input_element) {
				input_element.checked = is_checked;
				input_element.indeterminate = show_indeterminate;
			}
		}),
	);

	/** The effective checked state (an omitted checked prop means unchecked) */
	const is_checked = $derived(checked ?? false);

	/** Indeterminate display: the explicit prop, or an unanswered tri-state value */
	const show_indeterminate = $derived(
		indeterminate || (tristate && (checked === undefined || checked === null)),
	);

	/** Error from the local prop or the form context */
	const resolved_error = $derived.by(() => {
		if (error) return error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return '';
	});

	/* Animate every change of the checked state, not just clicks on this
	   control: a parent driving `checked` (List's checkbox mode, a "select
	   all", a form reset) gets the same spring draw + pulse. `$effect.pre`
	   so the animating class lands in the same DOM update as `.checked` —
	   otherwise the plain transition would start a frame early. */
	let animated_checked = untrack(() => is_checked);
	let animation_timer: ReturnType<typeof setTimeout> | undefined;
	// Values that settle during mount (a Form context filling in the initial
	// state from an effect) aren't changes the user should see animate.
	let mounted = false;
	$effect(() => {
		const t = setTimeout(() => (mounted = true));
		return () => clearTimeout(t);
	});
	$effect.pre(() => {
		const now = is_checked;
		if (now === animated_checked) return;
		animated_checked = now;
		if (!mounted) return;
		animation = now ? 'check' : 'uncheck';
		clearTimeout(animation_timer);
		animation_timer = setTimeout(() => (animation = 'none'), now ? 350 : 50);
	});
	$effect(() => () => clearTimeout(animation_timer));

	function toggle() {
		if (is_disabled) return;
		checked = !is_checked;
		if (form_ctx && name) {
			form_ctx.setValue(name, checked);
			form_ctx.setTouched(name);
		}
		onchange?.({ checked, value });
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === ' ') {
			e.preventDefault();
			toggle();
		}
	}
</script>

<!-- The whole container is the click target so the hit area matches the
     hover/press feedback (which keys off `.checkbox`). Keyboard activation
     stays on the focusable role="checkbox" indicator below. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class={['checkbox', class_name].filter(Boolean).join(' ')}
	class:dense
	class:comfortable
	class:disabled={is_disabled}
	class:has-error={!!resolved_error}
	{@attach tooltip(tooltip_message)}
	style:--size="{px}px"
	style:font-size={`var(--control-font-${size})`}
	onclick={toggle}>
	<!-- Hidden native input for form submission -->
	<input
		bind:this={input_element}
		type="checkbox"
		{id}
		{name}
		{value}
		{required}
		disabled={is_disabled}
		checked={is_checked}
		indeterminate={show_indeterminate}
		tabindex={-1}
		aria-hidden="true" />

	<div
		bind:this={indicator_element}
		class="indicator-wrapper"
		class:checked={is_checked}
		class:indeterminate={show_indeterminate}
		role="checkbox"
		tabindex={is_disabled ? -1 : 0}
		aria-checked={show_indeterminate ? 'mixed' : is_checked}
		aria-disabled={is_disabled}
		aria-labelledby={label ? `${id}-label` : undefined}
		aria-invalid={!!resolved_error || undefined}
		aria-describedby={resolved_error ? `${id}-error` : undefined}
		{@attach ripple({ enabled: !is_disabled, centered: true, opacity: 0.15 })}
		onkeydown={onKeyDown}>
		<svg
			class="indicator"
			class:checked={is_checked}
			class:indeterminate={show_indeterminate}
			class:animating-check={animation === 'check'}
			class:animating-uncheck={animation === 'uncheck'}
			viewBox="0 0 24 24"
			width={px}
			height={px}
			fill="none">
			<rect class="box" x="2" y="2" width="20" height="20" rx="3" stroke-width="2" />
			{#if show_indeterminate}
				<line
					class="dash"
					x1="7"
					y1="12"
					x2="17"
					y2="12"
					stroke-width="2.5"
					stroke-linecap="round" />
			{:else}
				<path
					class="check"
					d="M6 12.5 L10 16.5 L18 8"
					stroke-width="2.5"
					stroke-linecap="round"
					stroke-linejoin="round" />
			{/if}
		</svg>
	</div>

	{#if label || description}
		<div class="content">
			{#if label}
				<span id="{id}-label" class="label">{label}</span>
			{/if}
			{#if description}
				<span class="description">{description}</span>
			{/if}
		</div>
	{/if}

	{#if resolved_error}
		<span class="error-text" id="{id}-error">{resolved_error}</span>
	{/if}
</div>

<style>
	.checkbox {
		/* The same color as the fill, until the brand is too pale to see on the page */
		--_edge: light-dark(var(--color-action-fg), var(--color-action));
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 0.5em;
		/* The whole container is clickable, so the pointer cursor and the
		   hover/press feedback now line up with the actual hit area. Bound it
		   to its content (indicator + label + description) so a block-level
		   parent can't stretch the hit area across the whole row. */
		width: fit-content;
		cursor: pointer;
		user-select: none;
		-webkit-tap-highlight-color: transparent;
		position: relative;
		perspective: 100px;
		transition: translate 200ms ease;

		&:not(.disabled):active {
			translate: 0px 3px clamp(-10px, calc(0.2em - 12px), -2px);
		}

		&.dense {
			gap: 0.25em;
		}
		&.comfortable {
			gap: 0.75em;
		}
		&.disabled {
			opacity: 0.5;
			pointer-events: none;
		}
		&.has-error {
			.indicator .box {
				stroke: var(--color-error, #d32f2f);
			}
			.error-text {
				display: block;
			}
		}

		/* Hover: circular background tint on indicator (triggers from label hover too) */
		@media (hover: hover) {
			&:not(.disabled):hover > .indicator-wrapper {
				background: var(--hover-tint);
				transition: none;
			}
		}

		/* Active: press scale on indicator (triggers from label click too) */
		&:not(.disabled):active > .indicator-wrapper {
			transform: scale(0.9);
			transition:
				transform 80ms ease,
				background 200ms ease;
		}
	}

	/* Hidden native checkbox, kept for form submission */
	input {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
		padding: 0;
		margin: -1px;
	}

	/* With a label, pull the indicator's 10px hover halo back over the left
	   edge so the visible box lines up with the legend, sibling inputs and the
	   error text (the halo used to push it ~10px in). Label-less checkboxes —
	   centered in a table cell, say — keep their symmetric box. */
	.checkbox:has(> .content) > .indicator-wrapper {
		margin-inline-start: -10px;
	}

	.indicator-wrapper {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: calc(var(--size) + 20px);
		height: calc(var(--size) + 20px);
		border-radius: 50%;
		cursor: pointer;
		flex-shrink: 0;
		overflow: hidden;
		outline: none;
		-webkit-tap-highlight-color: transparent;
		--hover-tint: color-mix(in srgb, var(--color-text, currentColor) 12%, transparent);
		transition:
			background 200ms ease,
			transform 150ms ease;

		/* Accent-tinted hover when checked or indeterminate */
		&.checked,
		&.indeterminate {
			--hover-tint: color-mix(in srgb, var(--color-action, #1976d2) 16%, transparent);
		}

		&:focus-visible {
			box-shadow: 0 0 0 2px var(--focus-ring-color, var(--color-action));
			border-radius: 50%;
		}
	}

	.indicator {
		flex-shrink: 0;

		.box {
			stroke: var(--color-text-disabled, #999);
			fill: transparent;
			transition:
				stroke 150ms ease,
				fill 150ms ease;
		}

		.check {
			stroke: transparent;
			fill: none;
			stroke-dasharray: 28;
			stroke-dashoffset: 28;
			transition:
				stroke-dashoffset 250ms ease,
				stroke 150ms ease;
		}

		.dash {
			stroke: transparent;
			transition: stroke 150ms ease;
		}

		&.checked {
			.box {
				stroke: var(--_edge);
				fill: var(--color-action, #1976d2);
			}
			.check {
				stroke: var(--color-action-text, #fff);
				stroke-dashoffset: 0;
			}
		}

		&.indeterminate {
			.box {
				stroke: var(--_edge);
				fill: var(--color-action, #1976d2);
			}
			.dash {
				stroke: var(--color-action-text, #fff);
			}
		}

		/* Check-in: elastic checkmark draw with overshoot + scale pulse */
		&.animating-check {
			animation: box-pulse 350ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

			.check {
				stroke-dashoffset: 0;
				transition: stroke-dashoffset 300ms
					var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));
			}
		}

		/* Uncheck: visible stroke retraction, box holds fill then fades */
		&.animating-uncheck {
			.check {
				stroke: var(--color-action-text, #fff);
				stroke-dashoffset: 28;
				transition: stroke-dashoffset 50ms cubic-bezier(0.4, 0, 0.2, 1);
			}
			.box {
				stroke: var(--_edge);
				fill: var(--color-action, #1976d2);
			}
		}
	}

	@keyframes box-pulse {
		0% {
			transform: scale(1);
		}
		40% {
			transform: scale(1.1);
		}
		100% {
			transform: scale(1);
		}
	}

	.content {
		display: flex;
		flex-direction: column;
		/* Shrink beside the box instead of wrapping under it: sized to its
		   text's max-content in a wrapping row, a long description pushed the
		   whole block onto its own line in narrow containers. */
		flex: 1 1 0;
		min-width: 0;
		gap: 0.1em;
		padding-top: calc((var(--size) + 20px) / 2 - 0.7em);
		margin-left: -8px;
	}

	.label {
		cursor: pointer;
		user-select: none;
		line-height: 1.4;
		color: var(--color-text, inherit);
	}

	.description {
		font-size: 0.85em;
		color: var(--color-text-disabled, #888);
		line-height: 1.3;
	}

	.error-text {
		display: none;
		width: 100%;
		font-size: 0.8em;
		color: var(--color-error-fg, var(--color-error, #d32f2f));
		margin-top: -0.25em;
	}
	/* Forced colours: the checked state is a filled box, so paint it with
	   system colours rather than let the fill drop out. */
	@media (forced-colors: active) {
		.indicator {
			forced-color-adjust: none;

			.box {
				stroke: CanvasText;
			}
			&:is(.checked, .indeterminate, .animating-uncheck) .box {
				stroke: Highlight;
				fill: Highlight;
			}
			&.checked .check,
			&.indeterminate .dash,
			&.animating-uncheck .check {
				stroke: HighlightText;
			}
		}
		.disabled .indicator {
			.box {
				stroke: GrayText;
			}
			&:is(.checked, .indeterminate) .box {
				stroke: GrayText;
				fill: GrayText;
			}
			&.checked .check,
			&.indeterminate .dash {
				stroke: Canvas;
			}
		}
		.indicator-wrapper:focus-visible {
			outline: 2px solid Highlight;
		}
	}

	/* Reduced motion: state still changes, but nothing travels — transitions
	   keep only color/opacity, and presses and hover lifts stay put. Loading
	   spinners keep spinning (a frozen ring stops reading as "busy"). */
	@media (prefers-reduced-motion: reduce) {
		.checkbox,
		.checkbox * {
			transition-property:
				color, background-color, border-color, opacity, fill, stroke, box-shadow !important;
		}
		.checkbox:active,
		.checkbox *:active,
		.checkbox *:hover {
			translate: none !important;
			scale: none !important;
		}
		.indicator {
			animation: none !important;
		}
	}
</style>

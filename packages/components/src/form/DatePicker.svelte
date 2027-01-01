<script lang="ts">
	import { getContext, tick, untrack } from 'svelte';
	import { ripple } from '@delightstack/utilities';
	import Calendar from '../display/Calendar.svelte';
	import type { FormContext } from './Form.svelte';
	import type { FieldsetContext } from './Fieldset.svelte';
	import { onFormReset } from './form-reset.js';
	import { isTouchPress, swallowPress } from '../actions/swallow-press.js';

	type DateValue = Date | [Date, Date] | undefined;

	const propId = $props.id();
	let {
		/** The picked date, or `[start, end]` with `range` */
		value = $bindable() as DateValue,

		/** Pick a start and an end date instead of one date */
		range = false,

		/** The label text, floating above the value once one is picked */
		label = undefined as string | undefined,

		/** Text shown when nothing is picked (while the label is floated, or without a label) */
		placeholder = undefined as string | undefined,

		/**
		 * The name for the hidden form input(s), which submit `YYYY-MM-DD`. A range
		 * submits two values under this name, start then end (`formData.getAll(name)`).
		 */
		name = undefined as string | undefined,

		/** Whether a date is required */
		required = false,

		/** Whether the picker is disabled */
		disabled = false,

		/** An error message shown below the field */
		error = undefined as string | undefined,

		/** Text shown below the field (hidden while an error shows) */
		description = undefined as string | undefined,

		/** The earliest date that can be picked */
		min = undefined as Date | undefined,

		/** The latest date that can be picked */
		max = undefined as Date | undefined,

		/** Dates that can't be picked, or a function that says whether one can't */
		disabled_dates = [] as Date[] | ((date: Date) => boolean),

		/** First day of the week (0 = Sunday, 1 = Monday, ...) */
		week_starts_on = 1 as 0 | 1 | 2 | 3 | 4 | 5 | 6,

		/** BCP 47 locale for the shown date and the calendar */
		locale = undefined as string | undefined,

		/** Show a button that clears the date */
		clearable = false,

		/** Size preset */
		size = '1' as '0' | '1' | '2' | '3',

		/** Compact spacing */
		dense = false,

		/** Relaxed spacing */
		comfortable = false,

		/** Paint a filled surface behind the field */
		filled = false,

		/** The id of the trigger button */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** The css width (@example '16rem') of the field, which otherwise fills its container.
		 * In a flex row it still shrinks when there is less room */
		width = undefined as string | undefined,

		/** Called when a date (or a whole range) is picked, or the date is cleared */
		onchange = undefined as ((detail: { value: DateValue }) => void) | undefined,
	} = $props();

	let root_element = $state<HTMLElement>();
	let trigger_element = $state<HTMLButtonElement>();
	let panel_element = $state<HTMLElement>();
	let open = $state(false);
	/** The calendar mounts on first open and stays: no grid for a picker never opened */
	let calendar_mounted = $state(false);
	/** The calendar's selection while picking; a range's start waits here for its end */
	let draft = $state<Date | Date[] | [Date, Date] | undefined>(undefined);
	let month = $state(new Date());

	const anchor_name = `--date-picker-${propId}`;
	const error_id = `${propId}-error`;

	/* ------------------------------------------------------------------ */
	/*  Form context                                                       */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');
	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');

	const is_disabled = $derived(
		disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);

	$effect(() => {
		if (!form_ctx || !name || !trigger_element) return;
		// The hidden inputs carry no constraint, so `required` validates here
		form_ctx.register(
			name,
			trigger_element,
			required ? (date) => requireDate(date) : undefined,
		);
		return () => {
			if (name) form_ctx.unregister(name);
		};
	});

	function requireDate(date: unknown) {
		const complete = range
			? Array.isArray(date) && date[0] instanceof Date && date[1] instanceof Date
			: date instanceof Date;
		if (!complete)
			throw new Error(range ? 'Choose a start and end date' : 'Choose a date');
		return date;
	}

	/** Inside a Form, with a name and no value passed, the picker shows the form's data */
	const context_driven = untrack(() => !!(form_ctx && name && value === undefined));

	function pullFormValue() {
		if (!context_driven || !form_ctx || !name) return;
		const ctx_value = form_ctx.getValue(name) as DateValue;
		if (ctx_value !== value) value = ctx_value;
	}
	untrack(pullFormValue);
	$effect(pullFormValue);

	const default_value = untrack(() => value);
	$effect(() =>
		onFormReset(root_element, () => {
			if (context_driven) return;
			value = default_value;
		}),
	);

	const resolved_error = $derived.by(() => {
		if (error !== undefined) return error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return undefined;
	});

	/* ------------------------------------------------------------------ */
	/*  Value                                                              */
	/* ------------------------------------------------------------------ */

	/** A complete value: a date, or a range with both ends */
	const picked = $derived.by((): DateValue => {
		if (range) {
			return Array.isArray(value) && value[0] instanceof Date && value[1] instanceof Date
				? value
				: undefined;
		}
		return value instanceof Date ? value : undefined;
	});

	const formatter = $derived(new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }));

	const display = $derived.by(() => {
		if (!picked) return '';
		if (Array.isArray(picked)) return formatter.formatRange(picked[0], picked[1]);
		return formatter.format(picked);
	});

	const label_floated = $derived(!!picked || open || (!!placeholder && !!label));
	const show_placeholder = $derived(
		!picked && !!placeholder && (!label || label_floated),
	);

	/** The local calendar date as `YYYY-MM-DD` (not `toISOString`, which shifts to UTC) */
	function toDateString(date: Date): string {
		const y = date.getFullYear();
		const m = String(date.getMonth() + 1).padStart(2, '0');
		const d = String(date.getDate()).padStart(2, '0');
		return `${y}-${m}-${d}`;
	}

	const submitted = $derived(
		!picked
			? []
			: Array.isArray(picked)
				? picked.map(toDateString)
				: [toDateString(picked)],
	);

	function commit(next: DateValue) {
		value = next;
		if (form_ctx && name) form_ctx.setValue(name, next);
		onchange?.({ value: next });
	}

	function clear() {
		commit(undefined);
		trigger_element?.focus();
	}

	/* ------------------------------------------------------------------ */
	/*  Panel                                                              */
	/* ------------------------------------------------------------------ */

	function onBeforeToggle(event: ToggleEvent) {
		if (event.newState === 'open') {
			calendar_mounted = true;
			draft = picked;
			const shown = Array.isArray(picked) ? picked[0] : (picked ?? new Date());
			month = new Date(shown.getFullYear(), shown.getMonth(), 1);
			open = true;
		} else {
			open = false;
		}
	}

	async function onToggle(event: ToggleEvent) {
		if (event.newState === 'open') {
			await tick();
			// The calendar's one tab stop: the picked day, today, or the 1st
			panel_element?.querySelector<HTMLElement>('[data-date][tabindex="0"]')?.focus();
		} else {
			// A range left half-picked keeps the value it had
			draft = picked;
			if (form_ctx && name) form_ctx.setTouched(name);
		}
	}

	/* A press outside closes the panel (the browser's light dismiss). With a finger or
	   pen it does nothing else, as with a menu. */
	$effect(() => {
		if (!open) return;
		function onPointerDown(e: PointerEvent) {
			if (!e.isPrimary || !isTouchPress(e)) return;
			const target = e.target as Element;
			if (root_element?.contains(target) || target.closest('[data-popover-index]'))
				return;
			swallowPress(e);
			panel_element?.hidePopover();
		}
		window.addEventListener('pointerdown', onPointerDown, true);
		return () => window.removeEventListener('pointerdown', onPointerDown, true);
	});

	function onSelect({ value: selected }: { value: Date | Date[] | [Date, Date] }) {
		if (!range) {
			if (selected instanceof Date) commit(selected);
			panel_element?.hidePopover();
			return;
		}
		if (Array.isArray(selected) && selected.length === 2) {
			commit([selected[0], selected[1]]);
			panel_element?.hidePopover();
		}
	}

	function onTriggerKeyDown(event: KeyboardEvent) {
		if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
			event.preventDefault();
			panel_element?.showPopover();
		}
	}

	/* Per-size font from the shared --control-font-* tokens, so the picker lines
	   up with Input, Select and Button at each size */
	const SIZE_FONTS: Record<string, string> = {
		'0': 'var(--control-font-0, 0.875rem)',
		'1': 'var(--control-font-1, 1rem)',
		'2': 'var(--control-font-2, 1.125rem)',
		'3': 'var(--control-font-3, 1.25rem)',
	};
</script>

<div
	bind:this={root_element}
	class={['date-picker', class_name].filter(Boolean).join(' ')}
	style:width
	class:dense
	class:comfortable
	class:filled
	class:disabled={is_disabled}
	class:has-label={!!label}
	class:has-error={!!resolved_error}
	style:--_font={SIZE_FONTS[size]}>
	<div class="field" class:open style:anchor-name={anchor_name}>
		<!-- The trigger covers the whole field; the value and label sit over it
		     without catching the pointer, and name it through aria-labelledby. -->
		<button
			bind:this={trigger_element}
			{id}
			type="button"
			class="trigger"
			popovertarget="{propId}-panel"
			role="combobox"
			aria-haspopup="dialog"
			aria-controls="{propId}-panel"
			aria-expanded={open}
			aria-labelledby={[label ? `${propId}-label` : '', `${propId}-value`]
				.filter(Boolean)
				.join(' ')}
			aria-invalid={!!resolved_error || undefined}
			aria-required={required || undefined}
			aria-describedby={resolved_error ? error_id : undefined}
			disabled={is_disabled}
			onkeydown={onTriggerKeyDown}
			{@attach ripple({ enabled: !is_disabled })}>
		</button>

		<span class="value" id="{propId}-value">
			{#if picked}
				{display}
			{:else if show_placeholder}
				<span class="placeholder">{placeholder}</span>
			{:else if !label}
				<span class="visually-hidden">{range ? 'Choose dates' : 'Choose a date'}</span>
			{/if}
		</span>

		{#if label}
			<span class="label" id="{propId}-label" class:floated={label_floated}>
				<span class="label-text">
					{label}{#if required}<span class="required-mark" aria-hidden="true">
							*
						</span>{/if}
				</span>
			</span>
		{/if}

		{#if clearable && picked && !is_disabled}
			<button
				type="button"
				class="clear"
				aria-label={range ? 'Clear dates' : 'Clear date'}
				onclick={clear}
				{@attach ripple({ centered: true })}>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path
						d="M18 6L6 18M6 6l12 12"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						fill="none" />
				</svg>
			</button>
		{/if}

		<span class="icon" aria-hidden="true">
			<svg viewBox="0 0 24 24">
				<rect
					x="3.5"
					y="5"
					width="17"
					height="15.5"
					rx="3"
					stroke="currentColor"
					stroke-width="1.8"
					fill="none" />
				<path
					d="M3.5 10h17M8 3v4M16 3v4"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
					fill="none" />
			</svg>
		</span>
	</div>

	<div
		bind:this={panel_element}
		id="{propId}-panel"
		class="panel"
		popover="auto"
		role="dialog"
		aria-label={label ?? (range ? 'Choose dates' : 'Choose a date')}
		style:position-anchor={anchor_name}
		onbeforetoggle={onBeforeToggle}
		ontoggle={onToggle}>
		{#if calendar_mounted}
			<Calendar
				bind:value={draft}
				bind:month
				mode={range ? 'range' : 'single'}
				{min}
				{max}
				disabled={disabled_dates}
				{week_starts_on}
				{locale}
				dense={dense || size === '0'}
				onselect={onSelect} />
		{/if}
	</div>

	{#if name}
		{#each submitted as date, i (i)}
			<input type="hidden" {name} value={date} />
		{/each}
	{/if}

	{#if resolved_error}
		<span class="error-text" id={error_id} role="alert">{resolved_error}</span>
	{:else if description}
		<span class="description-text">{description}</span>
	{/if}
</div>

<style>
	/* A real length, worked out once on the root: the ratio can hold an `em` (the touch
	   floor in tokens.css), which would come out different on the smaller label.
	   Registering is document-wide, so no other component may use this name. */
	@property --_field-height {
		syntax: '<length>';
		inherits: true;
		initial-value: 0px;
	}

	.date-picker {
		--_font: var(--control-font-1, 1rem);
		--_field-height: calc(var(--_font) * var(--control-height-ratio, 3));
		--_radius: var(--radius-lg, 10px);
		--_border: var(
			--color-border-control,
			var(--color-border, light-dark(hsl(0 0% 60%), hsl(0 0% 40%)))
		);
		--_border-hover: var(--color-border-active, light-dark(hsl(0 0% 60%), hsl(0 0% 48%)));
		--_border-focus: var(--color-action-fg, var(--color-action, hsl(217 75% 52%)));
		--_border-error: var(--color-error, light-dark(#ef6262, #b04343));
		--_bg: var(--color-surface, light-dark(#fff, hsl(0 0% 9%)));
		--_panel: var(--color-surface, light-dark(#fff, hsl(0 0% 13%)));
		--_panel-hover: var(--color-bg-active, light-dark(hsl(0 0% 95%), hsl(0 0% 18%)));
		--_text: var(--color-text, inherit);
		--_text-muted: var(--color-text-muted, light-dark(hsl(0 0% 46%), hsl(0 0% 62%)));
		--_duration: 150ms;
		--_ease: var(--ease-in-out, cubic-bezier(0.76, 0, 0.24, 1));
		--_ease-label: cubic-bezier(0, 0.54, 0.47, 1);
		--_ease-expand: var(--ease-out-strong, cubic-bezier(0.16, 1, 0.3, 1));
		position: relative;
		width: 100%;
		font-size: var(--_font);
		text-align: left;

		&.dense {
			--_field-height: calc(var(--_font) * var(--control-height-ratio-dense, 2.5));
		}
		&.comfortable {
			--_field-height: calc(var(--_font) * var(--control-height-ratio-comfortable, 3.5));
		}
		&.disabled {
			opacity: 0.55;
			pointer-events: none;
		}
	}

	/* ========== Field ========== */
	.field {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.5em;
		box-sizing: border-box;
		min-height: var(--_field-height);
		padding: 0.5em var(--control-pad-x, 1em);
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			--_cr: min(calc(var(--_radius) * var(--squircle-ratio, 2)), 1em);
			corner-shape: squircle;
			border-radius: var(--_cr);
		}
		color: var(--_text);

		.filled & {
			background: var(--_bg);
		}
		.dense & {
			padding: 0.4em var(--control-pad-x-dense, 0.75em);
		}
		.comfortable & {
			padding: 0.6em var(--control-pad-x-comfortable, 1.25em);
		}

		/* The outline; its top edge belongs to the label when there is one */
		&::before {
			content: '';
			position: absolute;
			inset: 0;
			border: 1px solid var(--_border);
			border-radius: inherit;
			@supports (corner-shape: squircle) {
				corner-shape: inherit;
			}
			pointer-events: none;
			transition: border-color var(--_duration) var(--_ease);
		}
		.has-label &::before {
			border-top-color: transparent;
		}
		@media (hover: hover) {
			&:hover::before {
				border-color: var(--_border-hover);
				transition: none;
			}
			.has-label &:hover::before {
				border-top-color: transparent;
			}
		}
		&.open::before,
		&:focus-within::before {
			border-color: var(--_border-focus);
			border-width: 2px;
			transition: none;
		}
		.has-label &.open::before,
		.has-label &:focus-within::before {
			border-top-color: transparent;
		}
		.has-error &::before,
		.has-error &.open::before,
		.has-error &:focus-within::before {
			border-color: var(--_border-error);
		}
		.has-error.has-label &::before {
			border-top-color: transparent;
		}
	}

	.trigger {
		position: absolute;
		inset: 0;
		margin: 0;
		padding: 0;
		border: none;
		border-radius: inherit;
		@supports (corner-shape: squircle) {
			corner-shape: inherit;
		}
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
		outline: none;
		overflow: hidden;
		-webkit-tap-highlight-color: transparent;
	}

	.value {
		position: relative;
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		pointer-events: none;
	}
	.placeholder {
		color: var(--_text-muted);
		opacity: 0.85;
	}
	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* ========== Notched floating label (as in Input and Select) ========== */
	.label {
		position: absolute;
		inset: 0 0 auto 0;
		display: flex;
		align-items: center;
		height: var(--_field-height);
		box-sizing: border-box;
		border-top: 1px solid var(--_border);
		border-bottom: 1px solid transparent;
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: var(--_cr);
		}
		color: var(--_text-muted);
		pointer-events: none;
		transition:
			border-color var(--_duration) var(--_ease),
			color var(--_duration) var(--_ease);

		&::before,
		&::after {
			content: '';
			display: block;
			box-sizing: border-box;
			flex: 0 0 auto;
			align-self: flex-start;
			width: 0;
			min-width: 1em;
			height: var(--_radius);
			@supports (corner-shape: squircle) {
				height: var(--_cr);
			}
			border-top: 1px solid transparent;
			transition:
				border-color var(--_duration) var(--_ease),
				min-width 200ms var(--_ease-label);
		}
		&::before {
			min-width: 0.7em;
			border-top-left-radius: var(--_radius);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-top-left-radius: var(--_cr);
			}
		}
		&::after {
			flex: 1 1 auto;
			min-width: 0.5em;
			margin-left: 0.3em;
			border-top-right-radius: var(--_radius);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-top-right-radius: var(--_cr);
				min-width: 1em;
			}
		}

		&.floated {
			border-top-color: transparent;
			&::before,
			&::after {
				border-top-color: var(--_border);
			}
			.label-text {
				font-size: calc(var(--_font) * 0.8);
				transform: translateY(calc(var(--_field-height) / -2));
				@supports (corner-shape: squircle) {
					margin-left: 0;
				}
			}
			@supports (corner-shape: squircle) {
				&::before {
					min-width: 1em;
					mask-image: linear-gradient(to right, #000 calc(100% - 0.3em), #0000 0);
				}
			}
		}
	}
	.label-text {
		display: flex;
		align-items: center;
		max-width: 100%;
		margin-left: 0.3em;
		font-size: var(--_font);
		line-height: 1.4;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition:
			font-size 200ms var(--_ease-label),
			transform 200ms var(--_ease-label),
			margin-left 200ms var(--_ease-label);
	}
	@media (hover: hover) {
		.field:hover .label {
			border-top-color: var(--_border-hover);
			transition: color var(--_duration) var(--_ease);
			&.floated {
				border-top-color: transparent;
				&::before,
				&::after {
					border-top-color: var(--_border-hover);
					transition: min-width 200ms var(--_ease-label);
				}
			}
		}
	}
	.field:is(.open, :focus-within) .label {
		border-top-color: var(--_border-focus);
		color: var(--_border-focus);
		transition: color var(--_duration) var(--_ease);
		&::before,
		&::after {
			border-top-width: 2px;
		}
		&.floated {
			border-top-color: transparent;
			&::before,
			&::after {
				border-top-color: var(--_border-focus);
				transition: min-width 200ms var(--_ease-label);
			}
		}
	}
	.has-error .field .label {
		border-top-color: var(--_border-error);
		color: var(--_border-error);
		&.floated {
			border-top-color: transparent;
			&::before,
			&::after {
				border-top-color: var(--_border-error);
			}
		}
	}
	.required-mark {
		color: var(--_border-error);
		margin-left: 0.15em;
	}

	/* ========== Clear button and icon ========== */
	.clear {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		margin: 0;
		padding: 0.35em;
		border: none;
		background: none;
		font: inherit;
		border-radius: var(--radius-full, 999px);
		color: var(--_text-muted);
		cursor: pointer;
		opacity: 0.7;
		isolation: isolate;
		transition:
			opacity var(--_duration) var(--_ease),
			background var(--_duration) var(--_ease),
			scale var(--_duration) var(--_ease);

		@media (hover: hover) {
			&:hover {
				opacity: 1;
				background: var(--_panel-hover);
				transition:
					opacity var(--_duration) var(--_ease),
					scale var(--_duration) var(--_ease);
			}
		}
		&:active {
			scale: 0.88;
		}
		&:focus-visible {
			opacity: 1;
			outline: 2px solid var(--focus-ring-color, var(--color-action));
			outline-offset: -2px;
		}
		svg {
			width: 1.35em;
			height: 1.35em;
		}
	}
	.icon {
		position: relative;
		display: flex;
		flex-shrink: 0;
		margin-inline-end: -0.2em;
		color: var(--_text-muted);
		pointer-events: none;
		transition: color var(--_duration) var(--_ease);

		.field:is(.open, :focus-within) & {
			color: var(--_border-focus);
		}
		svg {
			width: 1.3em;
			height: 1.3em;
		}
	}

	/* ========== Panel ========== */
	.panel {
		--_panel-radius: min(var(--radius-xl, 20px), var(--radius-cap, 40px));
		position: fixed;
		inset: auto;
		top: anchor(bottom);
		left: anchor(left);
		margin: 0.4em 0 0;
		padding: 0;
		max-width: calc(100vw - 1rem);
		box-sizing: border-box;
		overflow: auto;
		border: 1px solid var(--_border);
		background: var(--_panel);
		color: var(--_text);
		/* The calendar fills the panel, so they share one radius */
		border-radius: var(--_panel-radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_panel-radius) * var(--squircle-ratio, 2));
		}
		overscroll-behavior: contain;
		box-shadow: var(--shadow-md, 0 8px 28px -8px rgb(0 0 0 / 0.3));
		position-try-fallbacks:
			flip-block,
			flip-inline,
			flip-block flip-inline;
		transform-origin: left top;
		opacity: 1;
		transform: scale(1);
		transition:
			opacity 200ms var(--_ease-expand),
			transform 200ms var(--_ease-expand),
			display 200ms allow-discrete,
			overlay 200ms allow-discrete;

		&:not(:popover-open) {
			opacity: 0;
			transform: scale(0.94);
		}
		@starting-style {
			&:popover-open {
				opacity: 0;
				transform: scale(0.94);
			}
		}
		@media (prefers-reduced-motion: reduce) {
			transition: none;
		}
	}

	.error-text,
	.description-text {
		display: block;
		font-size: 0.78em;
		margin-top: 0.35em;
		padding: 0 0.5em;
	}
	.error-text {
		color: var(--color-error-fg, var(--_border-error));
	}
	.description-text {
		color: var(--_text-muted);
	}
</style>

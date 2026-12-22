<script lang="ts" module>
	export { default as RadioGroup } from './Radio.svelte';

	export interface RadioGroupContext {
		/** The shared `name` attribute for all radios in the group */
		name: string;
		/** The currently selected value */
		value: string;
		/** Whether the whole group is disabled */
		disabled: boolean;
		/** The size applied to all radios in the group */
		size: '0' | '1' | '2' | '3';
		/** Selects the radio with the given value */
		select: (value: string) => void;
		/** The value of the one radio that takes Tab focus (roving tabindex):
		 *  the checked radio, or the first enabled one when none is checked */
		readonly tab_stop?: string;
		/** Adds a radio to the group's roving tabindex; returns its removal */
		register?: (radio: RadioGroupMember) => () => void;
	}

	export interface RadioGroupMember {
		readonly value: string;
		readonly disabled: boolean;
		readonly element: HTMLElement | undefined;
	}
</script>

<script lang="ts">
	import { ripple, tooltip } from '@delightstack/utilities';
	import { flushSync, getContext, setContext, untrack, type Snippet } from 'svelte';
	import type { FormContext } from './Form.svelte';
	import { onFormReset } from './form-reset.js';
	import type { FieldsetContext } from './Fieldset.svelte';

	const propId = $props.id();

	/* ------------------------------------------------------------------ */
	/*  Determine whether this instance is a RadioGroup or a Radio        */
	/* ------------------------------------------------------------------ */
	let {
		/* --- Radio props --- */
		/** The value of this radio option (required for Radio). On a RadioGroup,
		 *  the selected value; when omitted inside a Form (with a name), the
		 *  selection is driven by the form data instead. */
		value = $bindable() as string | undefined,

		/** Whether this individual radio is checked (bindable, for standalone use) */
		checked = $bindable(false),

		/** Whether the radio is disabled */
		disabled = false,

		/** The size of the radio. 0=16px, 1=20px, 2=24px, 3=28px */
		size = '1' as '0' | '1' | '2' | '3',

		/** The label text for the radio */
		label = '',

		/** A description shown below the label */
		description = '',

		/** The tooltip message shown on hover */
		tooltip: tooltip_message = '',

		/** Whether to display in a condensed view */
		dense = false,

		/** Whether to display in an expanded view */
		comfortable = false,

		/** The ID of the radio element */
		id = propId,

		/** The name attribute for the radio group / hidden input */
		name = '',

		/** Specifies a custom class name */
		class: class_name = '',

		/* --- RadioGroup-only props --- */
		/** Whether the radios should lay out horizontally */
		horizontal = false,

		/** An error message (RadioGroup only) */
		error = '',

		/** Whether the field is required (RadioGroup only) */
		required = false,

		/** Parses & validates the value (e.g. a database table form field's
		 *  `parse`). Inside a Form it is registered with the form, which runs it
		 *  on the form's validation timing. RadioGroup only. */
		parse = undefined as ((value: unknown) => unknown) | undefined,

		/** Child snippet (RadioGroup renders children; Radio does not) */
		children = undefined as undefined | Snippet,

		/** Called when the selected value changes */
		onchange = undefined as ((detail: { value: string }) => void) | undefined,
	} = $props();

	/* ------------------------------------------------------------------ */
	/*  RadioGroup behaviour (when children are provided)                 */
	/* ------------------------------------------------------------------ */
	// svelte-ignore state_referenced_locally
	const isGroup = !!children;

	const sizes: Record<string, number> = { '0': 16, '1': 20, '2': 24, '3': 28 };

	/* ------------------------------------------------------------------ */
	/*  Form context integration (RadioGroup only)                         */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');
	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');
	let group_element = $state<HTMLElement | undefined>(undefined);

	/** Disabled merges the parent form's disabled/submitting state and a Fieldset's */
	const effectively_disabled = $derived(
		disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);

	/** The value as a string: a group with nothing selected, or a radio
	 *  missing its value, reads as '' */
	const own_value = $derived(value ?? '');

	/**
	 * Context-driven mode (RadioGroup): inside a Form, with a name, and no
	 * value passed, the selection mirrors the form data. Decided once at
	 * mount so an explicit binding is never overwritten by the form.
	 */
	const context_driven = untrack(
		() => isGroup && !!(form_ctx && name && value === undefined),
	);

	/** The group's radios, for the roving tabindex */
	let members = $state.raw<RadioGroupMember[]>([]);

	/** The value of the radio Tab lands on: the checked one, else the first enabled */
	const tab_stop = $derived.by(() => {
		const enabled = members.filter((m) => !m.disabled);
		if (enabled.some((m) => m.value === own_value)) return own_value;
		const placed = enabled.filter((m) => m.element);
		placed.sort((a, b) =>
			a.element!.compareDocumentPosition(b.element!) & Node.DOCUMENT_POSITION_FOLLOWING
				? -1
				: 1,
		);
		return (placed[0] ?? enabled[0])?.value;
	});

	/** The element that takes focus for the group (Form focus-on-error) */
	const focus_target = $derived(
		members.find((m) => !m.disabled && m.value === tab_stop)?.element,
	);

	/** Group error from the local prop or the parent form context */
	const resolved_error = $derived.by(() => {
		if (error) return error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return '';
	});

	// Group context
	if (isGroup) {
		// Getters keep the context live — radios re-read the current prop values
		// whenever the group updates them (no snapshot + sync effect needed).
		const ctx: RadioGroupContext = {
			get name() {
				return name || id;
			},
			get value() {
				return own_value;
			},
			get disabled() {
				return effectively_disabled;
			},
			get size() {
				return size;
			},
			select(val: string) {
				value = val;
				if (form_ctx && name) {
					form_ctx.setValue(name, val);
					form_ctx.setTouched(name);
				}
				onchange?.({ value: val });
			},
			get tab_stop() {
				return tab_stop;
			},
			register(member: RadioGroupMember) {
				members = [...members, member];
				return () => {
					members = members.filter((m) => m !== member);
				};
			},
		};
		setContext<RadioGroupContext>('radio-group', ctx);

		// Register the group with a parent Form (focus-on-error + field
		// validator). The registered element is the radio Tab would land on, so
		// the Form's focus() reaches a focusable control; re-registering as the
		// selection moves just updates the entry, so the unregister (which also
		// clears the field's error) only runs on unmount or a name change.
		$effect(() => {
			if (!form_ctx || !name) return;
			const registered_name = name;
			return () => form_ctx.unregister(registered_name);
		});
		$effect(() => {
			if (!form_ctx || !name) return;
			const element = focus_target ?? group_element;
			if (element) form_ctx.register(name, element, parse);
		});

		// Context-driven: drive the selected value from the form data when the
		// group lives inside a Form and has a name — no bind:value needed.
		const pullFormValue = () => {
			if (!context_driven || !form_ctx || !name) return;
			const ctx_value = form_ctx.getValue(name);
			const next = ctx_value == null ? '' : String(ctx_value);
			if (next !== value) value = next;
		};
		// Read now as well, so the first render (and the server's HTML) already
		// shows the form's choice: read in the effect alone, the checked radio's
		// dot and ring transitioned in on load
		untrack(pullFormValue);
		$effect(pullFormValue);

		/* A native reset of a plain <form>: back to the value the group started
		   with, as native radios go back to their default. The radios put their
		   inputs back in step. */
		const default_value = untrack(() => value);
		$effect(() =>
			onFormReset(group_element, () => {
				if (context_driven) return;
				value = default_value;
				flushSync();
			}),
		);
	}

	/* ------------------------------------------------------------------ */
	/*  Radio (leaf) behaviour                                            */
	/* ------------------------------------------------------------------ */
	const group = getContext<RadioGroupContext | undefined>('radio-group');

	const isSelected = $derived(group ? group.value === own_value : checked);
	const isDisabled = $derived(
		group
			? group.disabled || disabled
			: disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);
	let indicator_element = $state<HTMLElement | undefined>(undefined);
	let input_element = $state<HTMLInputElement | undefined>(undefined);

	/* A native reset of a plain <form> puts the hidden input back to its default
	   attribute, which Svelte never writes, while the radio kept showing the old
	   state. A radio on its own goes back to the state it started in (a group
	   resets its own value); then the input follows what shows. */
	const default_checked = untrack(() => checked);
	$effect(() => {
		if (isGroup) return;
		return onFormReset(input_element, () => {
			if (!group) checked = default_checked;
			flushSync();
			if (input_element) input_element.checked = isSelected;
		});
	});

	/* Join the group's roving tabindex. Getters keep the entry live; untrack
	   because registering reads and writes the group's member list. */
	$effect(() => {
		if (isGroup || !group?.register) return;
		const register = group.register;
		return untrack(() =>
			register({
				get value() {
					return own_value;
				},
				get disabled() {
					return isDisabled;
				},
				get element() {
					return indicator_element;
				},
			}),
		);
	});

	/** Only one radio in a group is a Tab stop; arrows move between them */
	const tab_index = $derived.by(() => {
		if (isDisabled) return -1;
		if (!group || group.tab_stop === undefined) return 0;
		return group.tab_stop === own_value ? 0 : -1;
	});
	const effectiveSize = $derived(group ? group.size : size);
	const effectiveName = $derived(group ? group.name : name);
	const px = $derived(sizes[effectiveSize] ?? 20);

	let animating = $state(false);

	/* Animate every time this radio becomes selected — not only when it is
	   clicked: a group value set from outside, or a parent driving `checked`
	   (List's radio mode), gets the same spring dot + ring pulse. `$effect.pre`
	   so the class lands in the same DOM update as `.selected`. */
	let animated_selected = untrack(() => isSelected);
	let animation_timer: ReturnType<typeof setTimeout> | undefined;
	// Values that settle during mount (a Form context filling in the initial
	// state from an effect) aren't changes the user should see animate.
	let mounted = false;
	$effect(() => {
		const t = setTimeout(() => (mounted = true));
		return () => clearTimeout(t);
	});
	$effect.pre(() => {
		const now = isSelected;
		if (now === animated_selected) return;
		animated_selected = now;
		if (!mounted) return;
		if (!now) return;
		animating = true;
		clearTimeout(animation_timer);
		animation_timer = setTimeout(() => (animating = false), 350);
	});
	$effect(() => () => clearTimeout(animation_timer));

	function select() {
		if (isDisabled) return;
		if (group) {
			group.select(own_value);
		} else {
			checked = true;
			onchange?.({ value: own_value });
		}
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === ' ') {
			e.preventDefault();
			select();
			return;
		}
		// Arrow key navigation within a group
		if (group && (e.key === 'ArrowDown' || e.key === 'ArrowRight')) {
			e.preventDefault();
			focusSibling(e.currentTarget as HTMLElement, 1);
		}
		if (group && (e.key === 'ArrowUp' || e.key === 'ArrowLeft')) {
			e.preventDefault();
			focusSibling(e.currentTarget as HTMLElement, -1);
		}
	}

	function focusSibling(current: HTMLElement, direction: number) {
		const groupEl = current.closest('.radio-group');
		if (!groupEl) return;
		const radios = Array.from(
			groupEl.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])'),
		);
		const idx = radios.indexOf(current);
		if (idx === -1) return;
		const next = radios[(idx + direction + radios.length) % radios.length];
		if (next) {
			next.focus();
			next.click();
		}
	}
</script>

{#if isGroup}
	<!-- RadioGroup wrapper -->
	<div
		bind:this={group_element}
		class={['radio-group', class_name].filter(Boolean).join(' ')}
		class:horizontal
		class:dense
		class:comfortable
		class:disabled={effectively_disabled}
		class:has-error={!!resolved_error}
		role="radiogroup"
		aria-labelledby={label ? `${id}-group-label` : undefined}
		aria-required={required || undefined}
		aria-invalid={!!resolved_error || undefined}
		aria-describedby={resolved_error ? `${id}-error` : undefined}
		{id}>
		{#if label}
			<span id="{id}-group-label" class="group-label">{label}</span>
		{/if}
		<div class="group-items" class:horizontal>
			{@render children?.()}
		</div>
		{#if resolved_error}
			<span class="error-text" id="{id}-error">{resolved_error}</span>
		{/if}
	</div>
{:else}
	<!-- Individual Radio -->
	<!-- The whole container is the click target so the hit area matches the
	     hover/press feedback (which keys off `.radio`). Keyboard activation and
	     arrow-key navigation stay on the focusable role="radio" indicator. -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class={['radio', class_name].filter(Boolean).join(' ')}
		class:dense
		class:comfortable
		class:disabled={isDisabled}
		{@attach tooltip(tooltip_message)}
		style:--size="{px}px"
		style:font-size={`var(--control-font-${effectiveSize})`}
		onclick={select}>
		<!-- Hidden native input for form submission -->
		<input
			bind:this={input_element}
			type="radio"
			id="{id}-input"
			name={effectiveName}
			value={own_value}
			checked={isSelected}
			disabled={isDisabled}
			{required}
			tabindex={-1}
			aria-hidden="true" />

		<div
			bind:this={indicator_element}
			class="indicator-wrapper"
			class:selected={isSelected}
			role="radio"
			tabindex={tab_index}
			aria-checked={isSelected}
			aria-disabled={isDisabled}
			aria-labelledby={label ? `${id}-label` : undefined}
			{@attach ripple({ enabled: !isDisabled, centered: true, opacity: 0.15 })}
			onkeydown={onKeyDown}>
			<svg
				class="indicator"
				class:selected={isSelected}
				class:animating
				viewBox="0 0 24 24"
				width={px}
				height={px}
				fill="none">
				<circle class="ring" cx="12" cy="12" r="10" stroke-width="2" />
				<circle class="dot" cx="12" cy="12" r="5" />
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
	</div>
{/if}

<style>
	/* ========== RadioGroup ========== */
	.radio-group {
		display: flex;
		flex-direction: column;
		gap: 0.25em;

		&.disabled {
			opacity: 0.5;
			pointer-events: none;
		}
		&.has-error {
			.error-text {
				display: block;
			}
		}
	}

	/* The group label is the question being asked — it needs more presence
	   than its answers, not less (it was 0.85em in the disabled color). */
	.group-label {
		font-size: 0.9375em;
		font-weight: 600;
		color: var(--color-text, inherit);
		margin-bottom: 0.25em;
	}

	.group-items {
		display: flex;
		flex-direction: column;
		gap: 0.25em;

		&.horizontal {
			flex-direction: row;
			flex-wrap: wrap;
			gap: 1em;
		}
	}

	.error-text {
		display: none;
		font-size: 0.8em;
		color: var(--color-error-fg, var(--color-error, #d32f2f));
		margin-top: 0.25em;
	}

	/* ========== Radio ========== */
	.radio {
		display: flex;
		align-items: flex-start;
		gap: 0.5em;
		/* The whole container is clickable, so the pointer cursor and the
		   hover/press feedback now line up with the actual hit area. Bound it
		   to its content so it can't stretch the hit area across the full group
		   width (align-items: stretch in .group-items would otherwise do so). */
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

	/* Hidden native radio, kept for form submission */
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
	.radio:has(> .content) > .indicator-wrapper {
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

		/* Accent-tinted hover when selected */
		&.selected {
			--hover-tint: color-mix(in srgb, var(--color-action, #1976d2) 16%, transparent);
		}

		&:focus-visible {
			box-shadow: 0 0 0 2px var(--focus-ring-color, var(--color-action));
		}
	}

	.indicator {
		flex-shrink: 0;

		.ring {
			stroke: var(--color-text-disabled, #999);
			fill: transparent;
			transition: stroke 150ms ease;
		}

		.dot {
			fill: transparent;
			transform-origin: center;
			transform: scale(0);
			transition:
				fill 150ms ease,
				transform 200ms cubic-bezier(0.4, 0, 0.2, 1);
		}

		&.selected {
			.ring {
				stroke: light-dark(var(--color-action-fg), var(--color-action));
			}
			.dot {
				fill: light-dark(var(--color-action-fg), var(--color-action));
				transform: scale(1);
			}
		}

		/* Select animation: elastic dot scale + ring pulse */
		&.animating {
			animation: ring-pulse 350ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

			.dot {
				transition:
					fill 150ms ease,
					transform 300ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));
			}
		}
	}

	@keyframes ring-pulse {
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
	/* Forced colours: the selected dot is a fill, so paint it with system
	   colours rather than let it drop out. */
	@media (forced-colors: active) {
		.indicator {
			forced-color-adjust: none;

			.ring {
				stroke: CanvasText;
			}
			&.selected {
				.ring {
					stroke: Highlight;
				}
				.dot {
					fill: Highlight;
				}
			}
		}
		.disabled .indicator {
			.ring {
				stroke: GrayText;
			}
			&.selected .dot {
				fill: GrayText;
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
		.radio-group,
		.radio-group *,
		.radio,
		.radio * {
			transition-property:
				color, background-color, border-color, opacity, fill, stroke, box-shadow !important;
		}
		.radio-group:active,
		.radio-group *:active,
		.radio-group *:hover,
		.radio:active,
		.radio *:active,
		.radio *:hover {
			translate: none !important;
			scale: none !important;
		}
		.indicator {
			animation: none !important;
		}
	}
</style>

<script module lang="ts">
	export interface ButtonGroupContext {
		/** The font size applied to all buttons in the group */
		size: undefined | '0000' | '000' | '00' | '0' | '1' | '2' | '3' | '4' | '5' | '6';
		/** Whether all buttons in the group use the outline style */
		outline: boolean;
		/** Whether all buttons in the group have a transparent background */
		transparent: boolean;
		/** Whether all buttons in the group have a semi-transparent background */
		translucent: boolean;
		/** Whether all buttons in the group use the accent/primary color */
		accent: boolean;
		/** Whether all buttons in the group are styled as an error (danger) */
		error: boolean;
		/** Whether all buttons in the group are styled as success */
		success: boolean;
		/** Whether all buttons in the group are disabled */
		disabled: boolean;
		/** The layout direction of the group */
		orientation: 'horizontal' | 'vertical';
		/** Whether the buttons are visually attached (merged borders, no gap) */
		attached: boolean;
		/** True when the group owns a selection (`selectable`, `bind:value` or
		 *  `onchange`): child Buttons with a `value` become pressed/unpressed toggles. */
		selectable: boolean;
		/** The selected child's value (selection mode only) */
		value: string | number | undefined;
		/** Select a child's value (selection mode only) */
		select: (value: string | number) => void;
	}
</script>

<script lang="ts">
	import { setContext, type Snippet } from 'svelte';

	const propId = $props.id();
	let {
		/** The size applied to all child buttons */
		size = undefined as ButtonGroupContext['size'],

		/** Whether all child buttons should have an outline style */
		outline = false,

		/** Whether all child buttons should have a transparent background */
		transparent = false,

		/** Whether all child buttons should have a translucent background. In a
		 *  segmented group (`bind:value`), the selected option becomes a neutral
		 *  translucent chip instead of the solid brand fill. */
		translucent = false,

		/** Whether all child buttons should use the accent color */
		accent = false,

		/** Whether all child buttons should use the error color */
		error = false,

		/** Whether all child buttons should use the success color */
		success = false,

		/** The orientation of the button group */
		orientation = 'horizontal' as 'horizontal' | 'vertical',

		/** Whether all child buttons should be disabled */
		disabled = false,

		/** Whether child buttons should have merged borders (no gap between them) */
		attached = true,

		/** Fill the width of the parent, the buttons sharing it equally */
		stretch = false,
		/**
		 * The selected value. Binding it turns the group into a segmented control
		 * for 2–5 mutually exclusive options: each child Button with a matching
		 * `value` is a toggle (`aria-pressed`), the selected one is filled and the
		 * rest stay quiet inside one shared frame.
		 */
		value = $bindable(undefined) as string | number | undefined,
		/**
		 * Makes the group a segmented control even while `value` is still undefined
		 * (nothing picked yet). A defined `value` or an `onchange` handler does the same.
		 */
		selectable = false,
		/** Called with the new value when the user picks an option */
		onchange = undefined as undefined | ((detail: { value: string | number }) => void),

		/** The ID of the element. @defaults to a random ID */
		id = propId,

		/** What the group is for, read by screen readers ("Text alignment") */
		'aria-label': aria_label = undefined as string | undefined,

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** The child elements to display inside the group */
		children = undefined as undefined | Snippet,
	} = $props();

	const is_selectable = $derived(selectable || value !== undefined || !!onchange);

	// Getters keep the context live — children re-read the current prop values
	// whenever the parent updates them (no snapshot + sync effect needed).
	const context: ButtonGroupContext = {
		get size() {
			return size;
		},
		get outline() {
			return outline;
		},
		get transparent() {
			return transparent;
		},
		get translucent() {
			return translucent;
		},
		get accent() {
			return accent;
		},
		get error() {
			return error;
		},
		get success() {
			return success;
		},
		get disabled() {
			return disabled;
		},
		get orientation() {
			return orientation;
		},
		get attached() {
			return attached && !is_selectable;
		},
		get selectable() {
			return is_selectable;
		},
		get value() {
			return value;
		},
		select(next) {
			if (next === value) return;
			value = next;
			onchange?.({ value: next });
		},
	};
	setContext<ButtonGroupContext>('button-group', context);
</script>

<div
	{id}
	class={['button-group', class_name].filter(Boolean).join(' ')}
	class:vertical={orientation === 'vertical'}
	class:horizontal={orientation === 'horizontal'}
	class:attached={attached && !is_selectable}
	class:selectable={is_selectable}
	class:stretch
	role="group"
	aria-label={aria_label}
	style:display="inline-flex"
	style:align-items="stretch"
	style:flex-direction={orientation === 'vertical' ? 'column' : 'row'}
	style:gap={attached && !is_selectable ? null : '0.25em'}>
	{#if children}{@render children()}{/if}
</div>

<style>
	/* Segmented mode: one framed track, options inset inside it. The track
	   radius is concentric with the buttons' (button radius + inset). */
	.selectable {
		/* Hug the options even when a flex/grid parent would stretch it. */
		width: fit-content;
		align-self: flex-start;
		--_inset: 3px;
		padding: var(--_inset);
		gap: 2px !important;
		border: 1px solid var(--color-border-control, var(--color-border));
		/* The frame is one control tall, like the Input or Select beside it, so
		   the options inside give up its inset and border. Their ratio is worked
		   out on each of them (`1em` is theirs) from the ratio the group got. */
		--_ratio: var(--control-height-ratio, 3);
		--_frame: calc(2 * var(--_inset) + 2px);
		& > :global(.button) {
			--control-height-ratio: calc(var(--_ratio) - tan(atan2(var(--_frame), 1em)));
			/* Room for two lines of a wrapped label, without holding a compact one open */
			--_pad-y: 0.25em;
		}
		border-radius: calc(var(--action-radius, var(--radius-lg, 10px)) + var(--_inset));
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(
				(var(--action-radius, var(--radius-lg, 10px)) + var(--_inset)) *
					var(--squircle-ratio, 2)
			);
		}
	}

	/* Full width, the buttons sharing it equally. Each Button is a wrapper
	   around its <button> or <a>, and both have to grow. After .selectable,
	   which hugs its options otherwise. */
	.stretch {
		width: 100%;
		/* Its container's width, not its buttons' natural one, in a grid or flex parent */
		min-width: 0;
		align-self: stretch;
		&.horizontal > :global(*) {
			flex: 1 1 0;
			min-width: 0;
		}
		&.vertical > :global(*) {
			width: 100%;
		}
		/* Centered in a share of the width: less side padding fits a narrow screen */
		& > :global(* > :is(button, a)) {
			flex-grow: 1;
			padding-inline: 0.75em;
		}
	}
</style>

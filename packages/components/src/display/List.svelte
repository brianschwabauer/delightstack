<script module lang="ts">
	export interface ListContext {
		/** How items in the list behave (plain text, buttons, or selection controls) */
		type: 'button' | 'text' | 'radio' | 'checkbox' | 'toggle';
		/** The `value` of each selected item (its index, for an item without one) */
		value: (string | number)[];
		/** Whether the list uses dense (compact) spacing */
		dense: boolean;
		/** Whether the list uses comfortable (roomy) spacing */
		comfortable: boolean;
		/** Whether the whole list is disabled */
		disabled: boolean;
		/** Tells the list which `value` a row's element stands for */
		register: (row: HTMLElement, value: string | number) => () => void;
		/** The nesting depth of this list (drives indentation of nested lists) */
		level: number;
		/** Unique ID of the list element */
		id: string;
	}
</script>

<script lang="ts">
	import { onFocusWithin } from '@delightstack/utilities';
	import { getContext, setContext, type Snippet } from 'svelte';

	const propId = $props.id();
	let {
		/** Whether the list should display in a condensed view (less padding) */
		dense = false,

		/** Whether the form should display in an expanded view (more padding) */
		comfortable = false,

		/** Whether the list sits on a subtle filled surface (the iOS "inset
		 * grouped" look). Off by default — the list is transparent so it
		 * composes onto any surface. Combine with `outline` for a defined card. */
		filled = false,

		/** Whether the list has a 1px outline + rounded corners (transparent
		 * fill). Gives visible rounded corners without imposing a surface fill. */
		outline = false,

		/** Whether the buttons/checkboxes/radios should be disabled */
		disabled = false,

		/** Whether the field has been touched (and blurred) */
		touched = $bindable(false) as boolean,

		/**
		 * The type of items in the list.
		 * @default 'button'
		 * `button` - A list of buttons that can be clicked
		 * `text` - A list of non-interactive text
		 * `radio` - A list of radio buttons (only one can be selected)
		 * `checkbox` - A list of checkboxes (multiple can be selected)
		 * `toggle` - A list of toggle switches (multiple can be selected)
		 */
		type = 'button' as 'button' | 'text' | 'radio' | 'checkbox' | 'toggle',

		/**
		 * The `value` of each selected ListItem (several for checkbox and toggle, one for radio).
		 * An item without a `value` goes by its index, which only holds while the rows stay put:
		 * give items a `value` when they can be sorted, filtered or reordered.
		 */
		value = $bindable([]) as (string | number)[],

		/** The css amount (@example '16px') to pad the list items in the X direction */
		padding_x = undefined as string | undefined,

		/** The css amount (@example '16px') to pad the list items in the Y direction */
		padding_y = undefined as string | undefined,

		/** Whether to show a skeleton loading placeholder instead of the items */
		skeleton = false,

		/** Number of skeleton rows to render when `skeleton` is true */
		skeleton_count = 5,

		/** The css style string added to the component from the parent */
		style = '',

		/**
		 * ARIA role for the `<ul>`. Pass `'none'` when the list sits inside a
		 * listbox (with `item_role="option"` on its items) so the options belong
		 * to that listbox rather than to a list.
		 */
		role = undefined as string | undefined,

		/** The ID of the select element. @defaults to a random ID */
		id = propId,

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** The child elements to display inside the element */
		children = undefined as undefined | Snippet,

		/** Called when the field is touched */
		ontouch = undefined as (() => void) | undefined,

		/** Called when the value changes */
		onchange = undefined as
			| ((detail: { value: (string | number)[] }) => void)
			| undefined,
	} = $props();

	let element = $state<HTMLElement | undefined>(undefined);
	const parentContext = getContext<ListContext | undefined>('list');

	// Emit the necessary events when the field is touched or dirty or value changes
	$effect(() => {
		if (touched) ontouch?.();
	});

	/** The rows that carry a `value` of their own, by element (see ListItem) */
	const item_values = new Map<Element, string | number>();

	// Getters keep the context live — a parent list's context (when nested)
	// wins, otherwise the current prop values flow through reactively.
	const context: ListContext = {
		get type() {
			return parentContext?.type ?? type;
		},
		get value() {
			return parentContext?.value ?? value;
		},
		get dense() {
			return parentContext?.dense ?? dense;
		},
		get comfortable() {
			return parentContext?.comfortable ?? comfortable;
		},
		get disabled() {
			return parentContext?.disabled ?? disabled;
		},
		get id() {
			return parentContext?.id ?? id;
		},
		get level() {
			return (parentContext?.level || 0) + 1;
		},
		register(row, item_value) {
			if (parentContext) return parentContext.register(row, item_value);
			item_values.set(row, item_value);
			return () => item_values.delete(row);
		},
	};
	setContext<ListContext>('list', context);

	function handleChangeEvent(e: Event) {
		const target = e.target as HTMLInputElement;
		if (!target || (target.type !== 'checkbox' && target.type !== 'radio')) return;
		let hostChild: HTMLElement | null = target;
		while (hostChild && hostChild.parentElement !== element) {
			hostChild = hostChild.parentElement;
		}
		if (!hostChild || !element) return;
		const item =
			item_values.get(hostChild) ?? Array.from(element.children).indexOf(hostChild);
		let selected = type === 'radio' ? [item] : value.filter((v) => v !== item);
		if (type !== 'radio' && target.checked) selected = [...selected, item];
		if (JSON.stringify(selected) === JSON.stringify(value)) return;
		value = selected;
		onchange?.({ value });
	}

	/** Each row's own control: its button, link, or checkbox/toggle input. */
	const ROW_CONTROL = 'li.list-item > :is(button, a[href]), li.list-item > label > input';

	/**
	 * Up/Down (and Home/End) move focus between the rows' controls, so a List
	 * used as a menu or picker works from the keyboard. Only when a row's control
	 * has focus, so a field or an action button inside a row keeps its own keys.
	 * Tab order is unchanged. Radio rows are left alone: the browser's own arrow
	 * keys already move between them and check the one they land on.
	 */
	function handleKeyDown(e: KeyboardEvent) {
		if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
		if (!element || context.type === 'text' || context.type === 'radio') return;
		const controls = Array.from(
			element.querySelectorAll<HTMLElement>(ROW_CONTROL),
		).filter(
			(control) =>
				control.closest('ul') === element &&
				!control.matches(':disabled, [aria-disabled="true"]'),
		);
		const current = controls.indexOf(e.target as HTMLElement);
		if (current === -1) return;
		const last = controls.length - 1;
		const next =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? last
					: e.key === 'ArrowDown'
						? current === last
							? 0
							: current + 1
						: current === 0
							? last
							: current - 1;
		e.preventDefault();
		controls[next].focus();
	}
</script>

{#if skeleton && !parentContext?.level}
	<ul
		class={['list', 'skeleton', class_name].filter(Boolean).join(' ')}
		class:dense
		class:comfortable
		class:filled
		class:outline
		style:--list-pad-x={padding_x}
		style:--list-pad-y={padding_y}
		{style}
		aria-hidden="true">
		{#each { length: skeleton_count } as _, i}
			<li class="skeleton-item" style:--shimmer-delay="{i * 120}ms">
				<span class="skeleton-bar" style:width={`${55 + ((i * 37) % 35)}%`}></span>
			</li>
		{/each}
	</ul>
{:else if !parentContext?.level}
	<ul
		class={['list', class_name].filter(Boolean).join(' ')}
		class:dense
		class:comfortable
		class:filled
		class:outline
		class:disabled
		style:--list-pad-x={padding_x}
		style:--list-pad-y={padding_y}
		{id}
		{@attach onFocusWithin({
			onfocuswithin: () => touched || (touched = true),
		})}
		{style}
		{role}
		bind:this={element}
		onkeydown={handleKeyDown}
		onchange={handleChangeEvent}>
		{#if children}{@render children()}{/if}
	</ul>
{:else if children}{@render children()}{/if}

<style>
	ul {
		--_radius: calc(var(--radius-lg) * 1.5);
		--border-inset: 6px;
		border-radius: var(--_radius);
		@supports (corner-shape: superellipse(var(--squircle-ratio, 2))) {
			corner-shape: superellipse(var(--squircle-ratio, 2));
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		padding: 0;
		margin: 0;
		/* Transparent by default so the list composes onto any surface; the
		   rounded corners only become visible with `filled` or `outline`. The
		   item hover/active highlights stay rounded regardless. */
		background-color: transparent;
		&.filled {
			background-color: var(--color-bg-active);
		}
		&.outline {
			border: 1px solid var(--color-border);
		}
		&.disabled {
			color: var(--color-text-disabled);
			cursor: not-allowed;
		}
		&.dense {
			--border-inset: 4px;
			--_radius: var(--radius-lg);

			.skeleton-item {
				--_row: var(--list-row-dense, 2.5rem);
				padding: 0 1rem;
			}
		}
		&.comfortable {
			--border-inset: 8px;
			--_radius: var(--radius-xl);

			.skeleton-item {
				--_row: var(--list-row-comfortable, 3.5rem);
				padding: 0 calc(2rem + var(--list-pad-x, 0px));
			}
		}
		&.skeleton {
			/* Lists fill their container. In a definite-width parent this spans the
		 * full width (so skeleton %-width bars and rows lay out correctly); in a
		 * shrink-to-fit parent (e.g. a popover) it collapses to content width. */
			width: 100%;
		}

		:global(> li:first-child) {
			border-top-left-radius: var(--_radius);
			border-top-right-radius: var(--_radius);
			@supports (corner-shape: superellipse(var(--squircle-ratio, 2))) {
				corner-shape: superellipse(var(--squircle-ratio, 2));
				border-top-left-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
				border-top-right-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
			}
		}
		:global(> li:last-child) {
			border-bottom-left-radius: var(--_radius);
			border-bottom-right-radius: var(--_radius);
			@supports (corner-shape: superellipse(var(--squircle-ratio, 2))) {
				corner-shape: superellipse(var(--squircle-ratio, 2));
				border-bottom-left-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
				border-bottom-right-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
			}
		}
	}

	/* Mirrors the real ListItem row metrics (min-height + inline padding,
	   incl. dense/comfortable) so the swap to loaded items doesn't shift. */
	.skeleton-item {
		list-style: none;
		display: flex;
		align-items: center;
		--_row: var(--list-row, 3rem);
		--_row-edge: calc(var(--border-inset, 1px) - 1px);
		min-height: var(--_row);
		padding: 0 calc(1.5rem + var(--list-pad-x, 0px));
		&:is(:first-child, :last-child) {
			min-height: calc(var(--_row) + var(--_row-edge));
		}
		&:only-child {
			min-height: calc(var(--_row) + 2 * var(--_row-edge));
		}
	}
	.skeleton-bar {
		height: 0.7em;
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
		.skeleton-bar::after {
			animation: none;
		}
	}
</style>

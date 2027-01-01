<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ripple } from '@delightstack/utilities';
	import Popover, { type PopoverPlacement } from './Popover.svelte';

	const propId = $props.id();
	let {
		/** What the explanation is about, for screen readers ("About billing emails") */
		label,

		/** The explanation, when it is only text */
		text = undefined as string | undefined,

		/** Where the explanation opens */
		placement = 'bottom-start' as PopoverPlacement,

		/** The ID of the button. @defaults to a random ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** The explanation, when it needs markup */
		children = undefined as undefined | Snippet,
	}: {
		label: string;
		text?: string;
		placement?: PopoverPlacement;
		id?: string;
		class?: string;
		children?: Snippet;
	} = $props();

	let button_element = $state<HTMLButtonElement>();
</script>

<button
	type="button"
	{id}
	class={['help-tip', class_name].filter(Boolean).join(' ')}
	aria-label={label}
	aria-describedby="{id}-text"
	bind:this={button_element}>
	<span aria-hidden="true" {@attach ripple()}>?</span>
</button>
<!-- The popover is portaled to the end of the page and focus never moves into
     it, so a screen reader on the button hears this copy instead. Hidden, so its
     links add no tab stops and browse mode does not read the text twice:
     aria-describedby still reads hidden content. -->
<span id="{id}-text" hidden>
	{#if children}{@render children()}{:else}{text}{/if}
</span>
<Popover
	ref_element={button_element}
	open_on_hover
	open_on_click
	{placement}
	dense
	arrow={false}
	disable_initial_focus
	hover_delay={250}>
	<div class="tip">
		{#if children}{@render children()}{:else}{text}{/if}
	</div>
</Popover>

<style>
	button {
		/* 18px to look at, 26px to hit, and only the 18px takes up room */
		display: inline-grid;
		place-items: center;
		width: 26px;
		height: 26px;
		margin: -4px;
		padding: 0;
		border: none;
		background: none;
		font: inherit;
		vertical-align: middle;
		cursor: help;
		outline: none;
	}
	button span {
		position: relative;
		overflow: hidden;
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		box-shadow: inset 0 0 0 1px var(--color-border-control, var(--color-border));
		font-size: 0.75rem;
		font-weight: var(--font-weight-semibold, 600);
		line-height: 1;
		color: var(--color-text-muted);
		transition:
			background-color 300ms,
			color 300ms,
			scale 200ms ease;
	}
	@media (hover: hover) {
		button:hover span {
			background-color: var(--color-bg-muted);
			color: var(--color-text);
			transition: scale 200ms ease;
		}
	}
	button:active span {
		scale: 0.9;
	}
	button:focus-visible span {
		outline: 2px solid var(--focus-ring-color, var(--color-action));
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		button {
			width: 44px;
			height: 44px;
			margin: -13px;
		}
	}
	.tip {
		/* its own width, not what is left of the screen past its button: the popover shifts to fit */
		width: max-content;
		max-width: min(34ch, calc(100vw - 4rem));
		font-size: 0.875rem;
		line-height: 1.45;
		color: var(--color-text);
		:global(p) {
			margin: 0;
		}
		:global(p + p) {
			margin-top: 0.5rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		button:active span {
			scale: none;
		}
	}
</style>

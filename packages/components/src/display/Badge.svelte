<script lang="ts">
	import { ripple } from '@delightstack/utilities';
	import type { Component, Snippet } from 'svelte';

	const propId = $props.id();
	let {
		/** Text size. Match the text beside it: '00' next to small print, '1' next to body text */
		size = '0' as '00' | '0' | '1',

		/** Brand color, for what is current or new */
		action = false,

		/** Good news: paid, active, passed */
		success = false,

		/** Needs a look: due soon, pending */
		warning = false,

		/** Bad news: failed, overdue */
		error = false,

		/** Neither good nor bad, but worth telling apart */
		info = false,

		/** Solid fill instead of a tint, for the one badge that has to be seen first */
		filled = false,

		/** Border with no fill, for tags and categories */
		outline = false,

		/** Icon component shown before the text */
		icon: Icon = undefined as Component<Record<string, never>> | undefined,

		/** Shows a remove button and is called when it is pressed */
		onremove = undefined as undefined | (() => void),

		/** The remove button's accessible name */
		remove_label = 'Remove',

		/** The ID of the element. @defaults to a random ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** The text */
		children = undefined as undefined | Snippet,
	} = $props();
</script>

<span
	{id}
	class={['badge', `size-${size}`, class_name].filter(Boolean).join(' ')}
	class:action
	class:success
	class:warning
	class:error
	class:info
	class:filled
	class:outline
	class:removable={!!onremove}>
	{#if Icon}<span class="icon"><Icon /></span>{/if}
	<span class="text">{@render children?.()}</span>
	{#if onremove}
		<button
			type="button"
			aria-label={remove_label}
			onclick={onremove}
			{@attach ripple({ zIndex: 0 })}>
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
				<path d="M7 7l10 10M17 7L7 17" stroke-width="2.5" stroke-linecap="round" />
			</svg>
		</button>
	{/if}
</span>

<style>
	.badge {
		--_bg: var(--color-bg-muted);
		--_fg: var(--color-text);
		--_solid: var(--color-accent);
		--_solid-text: var(--color-accent-text);
		display: inline-flex;
		align-items: center;
		gap: 0.35em;
		max-width: 100%;
		width: fit-content;
		height: 1.7em;
		padding-inline: 0.65em;
		border-radius: var(--radius-full, 1e5px);
		font-size: var(--text-sm, 0.8125rem);
		font-weight: var(--font-weight-medium, 500);
		font-variant-numeric: tabular-nums;
		line-height: 1;
		vertical-align: middle;
		white-space: nowrap;
		color: var(--_fg);
		background-color: var(--_bg);

		&.size-00 {
			font-size: var(--text-xs, 0.75rem);
		}
		&.size-1 {
			font-size: var(--text-base, 1rem);
		}

		&.action {
			--_bg: var(--color-action-bg);
			--_fg: var(--color-action-fg);
			--_solid: var(--color-action);
			--_solid-text: var(--color-action-text);
		}
		&.success {
			--_bg: var(--color-success-bg);
			--_fg: var(--color-success-fg);
			--_solid: var(--color-success);
			--_solid-text: var(--color-success-text);
		}
		&.warning {
			--_bg: var(--color-warning-bg);
			--_fg: var(--color-warning-fg);
			--_solid: var(--color-warning);
			--_solid-text: var(--color-warning-text);
		}
		&.error {
			--_bg: var(--color-error-bg);
			--_fg: var(--color-error-fg);
			--_solid: var(--color-error);
			--_solid-text: var(--color-error-text);
		}
		&.info {
			--_bg: var(--color-info-bg);
			--_fg: var(--color-info-fg);
			--_solid: var(--color-info);
			--_solid-text: var(--color-info-text);
		}

		&.outline {
			background-color: transparent;
			box-shadow: inset 0 0 0 1px oklch(from var(--_fg) l c h / 0.35);
		}
		&.filled {
			background-color: var(--_solid);
			color: var(--_solid-text);
		}
		&.removable {
			padding-inline-end: 0.25em;
		}
	}
	.icon {
		display: inline-flex;
		flex-shrink: 0;
		margin-inline-start: -0.1em;
		:global(svg) {
			width: 1.1em;
			height: 1.1em;
		}
	}
	.text {
		overflow: hidden;
		text-overflow: ellipsis;
		/* The clip would cut descenders off at a line-height of 1 */
		line-height: 1.7;
	}
	button {
		position: relative;
		display: inline-grid;
		place-items: center;
		flex-shrink: 0;
		width: 1.3em;
		height: 1.3em;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: none;
		color: inherit;
		opacity: 0.7;
		cursor: pointer;
		transition:
			background-color 300ms,
			opacity 300ms,
			scale 200ms ease;
		/* 24px and up to press, whatever the text size */
		&::before {
			content: '';
			position: absolute;
			inset: -0.35em;
		}
		@media (hover: hover) {
			&:hover {
				background-color: oklch(from currentColor l c h / 0.16);
				opacity: 1;
				transition: scale 200ms ease;
			}
		}
		&:active {
			scale: 0.88;
		}
		&:focus-visible {
			outline: 2px solid currentColor;
			opacity: 1;
		}
		svg {
			width: 0.9em;
			height: 0.9em;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		button:active {
			scale: none;
		}
	}
</style>

<script lang="ts">
	/**
	 * A side panel over the page: at the window's right edge on wider screens, a
	 * BottomSheet on phones. It doesn't block the page, so the list behind it stays usable:
	 * click another row and swap the drawer's content. It closes on its ✕, on Escape, and
	 * by dragging the sheet down.
	 */
	import type { Snippet } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import Button from '../actions/Button.svelte';
	import { registerOverlay } from '../actions/overlay-stack.js';
	import { scrollbar } from '../actions/scrollbar.js';
	import BottomSheet from './BottomSheet.svelte';

	const propId = $props.id();
	let {
		/** Whether the drawer is open */
		open = $bindable(false),

		/** Heading text, when there is no `header` snippet */
		title = undefined as string | undefined,

		/** Accessible name, when neither `title` nor `header` gives it one */
		aria_label = undefined as string | undefined,

		/** The css width of the panel on wider screens. Set `--drawer-inset-top` to
		 * keep it clear of a sticky top bar */
		width = '28rem',

		/** Below this window width (px) the drawer is a BottomSheet */
		sheet_below = 768,

		/** The BottomSheet's snap points on phones */
		snap_points = [0.6, 0.95],

		/** Replaces the title. Receives the id to give its heading, which names the drawer */
		header = undefined as Snippet<[string]> | undefined,

		/** Actions at the end of the header, before the close button */
		header_end = undefined as Snippet | undefined,

		/** Called when the user closes the drawer (✕, Escape, the sheet dragged down) */
		onclose = undefined as (() => void) | undefined,

		/** The ID of the element. @defaults to a random ID */
		id = propId,

		/** Additional CSS classes on the panel (or sheet) */
		class: class_name = '',

		/** The content */
		children = undefined as Snippet | undefined,
	} = $props();

	const title_id = $derived(`${id}-title`);
	const labelled = $derived(!!(header || title));

	// Server-rendered as the side panel; a phone swaps to the sheet on hydration
	const phone = $derived(new MediaQuery(`(max-width: ${sheet_below - 0.02}px)`, false));
	const reduced_motion = new MediaQuery('(prefers-reduced-motion: reduce)', false);

	let panel_el = $state<HTMLElement | undefined>();
	/** What had focus when the drawer opened, to hand it back on close */
	let opener: HTMLElement | null = null;

	function requestClose() {
		if (!open) return;
		open = false;
		onclose?.();
		if (opener?.isConnected) opener.focus({ preventScroll: true });
		opener = null;
	}

	/** Focus moves in as the panel mounts, so Tab and screen readers land in it */
	function takeFocus(node: HTMLElement) {
		const active = document.activeElement;
		if (active instanceof HTMLElement && active !== document.body) opener = active;
		node.focus({ preventScroll: true });
	}

	// Its place in the overlay stack: with a dialog or a menu on top, Escape is theirs
	let overlay: ReturnType<typeof registerOverlay> | undefined;
	$effect(() => {
		if (!open || phone.current) return;
		const entry = registerOverlay();
		overlay = entry;
		return () => {
			entry.release();
			if (overlay === entry) overlay = undefined;
		};
	});

	function handleKeyDown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
		if (!open || phone.current || !overlay?.isTop()) return;
		// The page behind is still in use: a field out there clearing itself, or another
		// panel closing, owns its own Escape
		const target = e.target instanceof HTMLElement ? e.target : null;
		if (target && !panel_el?.contains(target)) {
			const owner =
				'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]';
			if (target.closest(owner)) return;
		}
		e.preventDefault();
		requestClose();
	}

	/** Slides over from the edge: quart out coming in, quad in and quicker leaving */
	function slide(_node: Element, { leaving }: { leaving: boolean }) {
		const still = reduced_motion.current;
		return {
			duration: leaving ? (still ? 100 : 160) : still ? 120 : 260,
			easing: leaving ? (t: number) => t * t : (t: number) => 1 - (1 - t) ** 4,
			css: (t: number) =>
				still ? `opacity: ${t}` : `opacity: ${t}; translate: ${(1 - t) * 24}px 0`,
		};
	}
</script>

<svelte:window onkeydown={handleKeyDown} />

{#snippet head()}
	<div class="title">
		{#if header}
			{@render header(title_id)}
		{:else if title}
			<h2 id={title_id}>{title}</h2>
		{/if}
	</div>
	{#if header_end}{@render header_end()}{/if}
	<!-- Dragging the sheet down closes it too, but not everyone knows that, and a
	     screen reader can't drag -->
	<Button transparent accent icon dense aria-label="Close" onclick={requestClose}>
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
			<path d="M6 6l12 12M18 6L6 18" stroke-width="2" stroke-linecap="round" />
		</svg>
	</Button>
{/snippet}

{#if phone.current}
	<BottomSheet
		bind:open={() => open, (value) => (value ? (open = true) : requestClose())}
		{id}
		{snap_points}
		aria_label={labelled ? undefined : aria_label}
		class={['drawer-sheet', class_name].filter(Boolean).join(' ')}>
		{#snippet header()}
			<div class="sheet-head">{@render head()}</div>
		{/snippet}
		<div class="sheet-body">{@render children?.()}</div>
	</BottomSheet>
{:else if open}
	<div
		bind:this={panel_el}
		{id}
		class={['drawer', class_name].filter(Boolean).join(' ')}
		style:--drawer-width={width}
		role="dialog"
		aria-modal="false"
		aria-labelledby={labelled ? title_id : undefined}
		aria-label={labelled ? undefined : aria_label}
		tabindex="-1"
		in:slide={{ leaving: false }}
		out:slide={{ leaving: true }}
		{@attach takeFocus}>
		<header>{@render head()}</header>
		<div class="body" {@attach scrollbar()}>{@render children?.()}</div>
	</div>
{/if}

<style>
	.drawer {
		/* The close button sits --_inset from the panel's edges on both sides, and the
		   panel's corner is concentric with the button's */
		--_inset: 0.75rem;
		--_gap: 0.75rem;
		--_radius: min(calc(var(--radius-lg, 10px) + var(--_inset)), var(--radius-cap, 40px));
		--color-bg: var(--color-surface);
		position: fixed;
		z-index: var(--layer-drawer, 300);
		top: calc(var(--drawer-inset-top, 0px) + var(--_gap));
		right: calc(var(--_gap) + env(safe-area-inset-right, 0px));
		bottom: calc(var(--_gap) + env(safe-area-inset-bottom, 0px));
		box-sizing: border-box;
		width: min(var(--drawer-width), calc(100vw - 2 * var(--_gap)));
		margin: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		outline: none;
		background-color: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		box-shadow: var(--shadow-lg);

		header {
			display: flex;
			align-items: center;
			gap: 0.25rem;
			padding: var(--_inset);
			padding-inline-start: 1.25rem;
			border-bottom: 1px solid oklch(from var(--color-text) l c h / 0.1);
		}
	}
	.title {
		flex: 1;
		min-width: 0;
		h2 {
			margin: 0;
			font-size: var(--text-lg, 1.125rem);
			font-weight: var(--font-weight-semibold, 600);
			line-height: 1.3;
		}
	}
	.body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 1.25rem;
	}
	.sheet-head {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0 1rem 0.75rem 1.25rem;
	}
	.sheet-body {
		padding: 0.75rem 1.25rem 1.5rem;
	}
</style>

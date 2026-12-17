<script lang="ts">
	import { flushSync } from 'svelte';
	import { ripple } from '@delightstack/utilities';
	import Button from '../actions/Button.svelte';
	import List from '../display/List.svelte';
	import ListItem from '../display/ListItem.svelte';

	const propId = $props.id();
	let {
		/** Current page number (1-based) */
		page = $bindable(1),

		/** Total number of pages */
		total_pages,

		/** Total number of items (used for info display) */
		total_items = undefined as number | undefined,

		/** Number of items per page */
		page_size = $bindable(10),

		/** Options for the page size selector */
		page_size_options = [10, 25, 50, 100],

		/** Simple mode: prev/next with "Page X of Y" */
		simple = false,

		/** Compact mode: minimal prev/next with "X / Y" */
		compact = false,

		/** Show a page size selector */
		show_page_size = false,

		/** Show item range info ("Showing X-Y of Z") */
		show_info = false,

		/** Number of sibling pages to show around the current page, room allowing */
		sibling_count = 1,

		/** Number of pages to show at the start and end, room allowing */
		boundary_count = 1,

		/** Size of the pagination buttons */
		size = '1' as '0' | '1' | '2' | '3',

		/** Show skeleton placeholder */
		skeleton = false,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Callback when the page changes */
		onchange = undefined as ((detail: { page: number }) => void) | undefined,

		/** Callback when the page size changes */
		onpagesizechange = undefined as ((detail: { page_size: number }) => void) | undefined,
	}: {
		page?: number;
		total_pages: number;
		total_items?: number;
		page_size?: number;
		page_size_options?: number[];
		simple?: boolean;
		compact?: boolean;
		show_page_size?: boolean;
		show_info?: boolean;
		sibling_count?: number;
		boundary_count?: number;
		size?: '0' | '1' | '2' | '3';
		skeleton?: boolean;
		id?: string;
		class?: string;
		onchange?: (detail: { page: number }) => void;
		onpagesizechange?: (detail: { page_size: number }) => void;
	} = $props();

	const SIZE_MAP: Record<
		string,
		{ min_width: string; height: string; font_size: string }
	> = {
		'0': {
			min_width: '1.5rem',
			height: '1.5rem',
			font_size: 'var(--text-sm, 0.75rem)',
		},
		'1': { min_width: '2rem', height: '2rem', font_size: 'var(--text-base, 0.875rem)' },
		'2': { min_width: '2.5rem', height: '2.5rem', font_size: 'var(--text-lg, 1rem)' },
		'3': { min_width: '3rem', height: '3rem', font_size: 'var(--text-xl, 1.125rem)' },
	};

	const sizeConfig = $derived(SIZE_MAP[size] || SIZE_MAP['1']);

	const isFirstPage = $derived(page <= 1);
	const isLastPage = $derived(page >= total_pages);

	/**
	 * Ellipsis algorithm: compute the list of page numbers and ellipsis markers.
	 * Returns an array of numbers (page numbers) and strings ('...') for gaps.
	 */
	/*
	 * Fitting: a row too wide for its container drops page buttons, siblings first, then
	 * the boundary pages, down to the current page alone. Each step is a (siblings,
	 * boundaries) pair; `fit_level` is how many steps the container needs. Measured, so a
	 * server render shows the full run until the client fits it.
	 */
	const fit_steps = $derived.by(() => {
		const steps: [number, number][] = [];
		for (let s = sibling_count; s >= 0; s--) steps.push([s, boundary_count]);
		for (let b = boundary_count - 1; b >= 0; b--) steps.push([0, b]);
		return steps;
	});
	let fit_level = $state(0);
	/** While measuring, Prev and Next are down to their arrows: pages come before the
	 * labels, which show again only in room the pages leave */
	let fitting = $state(false);

	let controls_el = $state<HTMLDivElement>();
	let fit_queued = false;
	/** Steps down from the full run until the controls fit, before the browser paints */
	function fit() {
		fit_queued = false;
		const el = controls_el;
		if (!el?.isConnected) return;
		const last = fit_steps.length - 1;
		let level = 0;
		fitting = true;
		fit_level = 0;
		flushSync();
		while (level < last && el.scrollWidth > el.clientWidth + 1) {
			fit_level = ++level;
			flushSync();
		}
		fitting = false;
	}
	function queueFit() {
		if (fit_queued) return;
		fit_queued = true;
		queueMicrotask(fit);
	}
	// Again whenever the run or its buttons change, and whenever the container resizes
	$effect(() => {
		const numbered = !skeleton && !simple && !compact;
		void [page, total_pages, fit_steps, size];
		const el = controls_el;
		if (!numbered || !el) return;
		queueFit();
		const ro = new ResizeObserver(queueFit);
		ro.observe(el.parentElement ?? el);
		return () => ro.disconnect();
	});

	const pageRange = $derived.by(() => {
		if (total_pages <= 0) return [];
		const [siblings, boundaries] = fit_steps[Math.min(fit_level, fit_steps.length - 1)];

		const range: (number | '...')[] = [];

		// Compute boundary sets
		const startBoundary = Math.min(boundaries, total_pages);
		const endBoundaryStart = Math.max(total_pages - boundaries + 1, startBoundary + 1);

		// Compute sibling range around current page
		const siblingStart = Math.max(page - siblings, 1);
		const siblingEnd = Math.min(page + siblings, total_pages);

		// Collect all page numbers that should appear
		const pages = new Set<number>();

		// Add start boundary pages
		for (let i = 1; i <= startBoundary; i++) {
			pages.add(i);
		}

		// Add end boundary pages
		for (let i = endBoundaryStart; i <= total_pages; i++) {
			pages.add(i);
		}

		// Add sibling pages (and current page)
		for (let i = siblingStart; i <= siblingEnd; i++) {
			pages.add(i);
		}

		// Convert to sorted array and insert ellipses for gaps
		const sorted = [...pages].sort((a, b) => a - b);

		for (let i = 0; i < sorted.length; i++) {
			if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
				range.push('...');
			}
			range.push(sorted[i]);
		}

		return range;
	});

	/**
	 * The page run keyed by page, so a page's button stays the same element when
	 * the run shifts: focus and the click ripple stay on the page the user chose.
	 * (Unkeyed, the clicked button was reused for whichever page took its slot.)
	 */
	const page_entries = $derived.by(() => {
		let gaps = 0;
		return pageRange.map((item) => (item === '...' ? `gap-${gaps++}` : item));
	});

	const infoText = $derived.by(() => {
		if (!show_info || total_items === undefined) return '';
		// Never past the last item: no items read "0–0 of 0", not "1–0 of 0"
		const start = Math.min((page - 1) * page_size + 1, total_items);
		const end = Math.min(page * page_size, total_items);
		return `Showing ${start}\u2013${end} of ${total_items}`;
	});

	function goToPage(newPage: number) {
		if (newPage < 1 || newPage > total_pages || newPage === page) return;
		page = newPage;
		onchange?.({ page: newPage });
	}

	function handlePrev() {
		goToPage(page - 1);
	}

	function handleNext() {
		goToPage(page + 1);
	}

	function handlePageSizeChange(newSize: number) {
		if (newSize === page_size) return;
		page_size = newSize;
		page = 1;
		onpagesizechange?.({ page_size: newSize });
		onchange?.({ page: 1 });
	}

	// Skeleton page placeholders mirror the real pageRange when total_pages is
	// already known, so skeleton ↔ loaded swaps without layout shift; otherwise
	// fall back to a typical "1 … 5 [6] 7 … 11" run (7 cells).
	const skeletonPageCount = $derived(total_pages > 0 ? pageRange.length : 7);
</script>

<nav
	{id}
	class={['pagination', class_name].filter(Boolean).join(' ')}
	class:skeleton
	aria-label="Pagination"
	aria-hidden={skeleton || undefined}
	style:--pg-min-width={sizeConfig.min_width}
	style:--pg-height={sizeConfig.height}
	style:--pg-font-size={sizeConfig.font_size}>
	{#if skeleton}
		<!-- Placeholders mirror the real layout per mode (and the optional
		     page-size / info slots) so the swap to live controls never shifts. -->
		{@const delay_base = (show_page_size ? 1 : 0) + (show_info ? 1 : 0)}
		{#if show_page_size}
			<span class="page-size">
				<span class="skeleton-bar" style:width="2em" style:--shimmer-delay="0ms"></span>
				<span class="skeleton-select" style:--shimmer-delay="0ms"></span>
			</span>
		{/if}
		{#if show_info}
			<span class="info">
				<span
					class="skeleton-bar"
					style:width="9em"
					style:--shimmer-delay="{(show_page_size ? 1 : 0) * 120}ms">
				</span>
			</span>
		{/if}
		<div class="pagination-controls">
			{#if compact}
				<span class="skeleton-page" style:--shimmer-delay="{delay_base * 120}ms"></span>
				<span class="compact-info">
					<span
						class="skeleton-bar"
						style:width="2.5em"
						style:--shimmer-delay="{(delay_base + 1) * 120}ms">
					</span>
				</span>
				<span class="skeleton-page" style:--shimmer-delay="{(delay_base + 2) * 120}ms">
				</span>
			{:else if simple}
				<span class="skeleton-nav" style:--shimmer-delay="{delay_base * 120}ms"></span>
				<span class="simple-info">
					<span
						class="skeleton-bar"
						style:width="5.5em"
						style:--shimmer-delay="{(delay_base + 1) * 120}ms">
					</span>
				</span>
				<span class="skeleton-nav" style:--shimmer-delay="{(delay_base + 2) * 120}ms">
				</span>
			{:else}
				<span class="skeleton-nav" style:--shimmer-delay="{delay_base * 120}ms"></span>
				{#each { length: skeletonPageCount } as _, i}
					<span
						class="skeleton-page"
						style:--shimmer-delay="{(delay_base + 1 + i) * 120}ms">
					</span>
				{/each}
				<span
					class="skeleton-nav"
					style:--shimmer-delay="{(delay_base + 1 + skeletonPageCount) * 120}ms">
				</span>
			{/if}
		</div>
	{:else}
		{#if show_page_size}
			<!-- A themed menu button rather than a native <select>: the native control
			     brought browser chrome, its own height and radius into the bar. -->
			<div class="page-size">
				<span aria-hidden="true">Rows</span>
				<Button
					outline
					dense
					show_chevron
					style="font-size: inherit"
					aria-label="Rows per page: {page_size}">
					{page_size}
					{#snippet menu({ close })}
						<List>
							{#each page_size_options as opt (opt)}
								<ListItem
									active={opt === page_size}
									onclick={() => {
										handlePageSizeChange(opt);
										close();
									}}>
									{opt}
								</ListItem>
							{/each}
						</List>
					{/snippet}
				</Button>
			</div>
		{/if}

		{#if show_info && infoText}
			<span class="info">{infoText}</span>
		{/if}

		<div class="pagination-controls" class:fitting bind:this={controls_el}>
			{#if compact}
				<!-- Compact mode: < 6 / 11 > -->
				<button
					type="button"
					aria-disabled={isFirstPage}
					aria-label="Go to previous page"
					{@attach ripple({ zIndex: 1, enabled: !isFirstPage })}
					onclick={handlePrev}>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M15 18l-6-6 6-6"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							fill="none" />
					</svg>
				</button>
				<span class="compact-info">{page} / {total_pages}</span>
				<button
					type="button"
					aria-disabled={isLastPage}
					aria-label="Go to next page"
					{@attach ripple({ zIndex: 1, enabled: !isLastPage })}
					onclick={handleNext}>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M9 18l6-6-6-6"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							fill="none" />
					</svg>
				</button>
			{:else if simple}
				<!-- Simple mode: < Prev   Page 6 of 11   Next > -->
				<button
					type="button"
					aria-disabled={isFirstPage}
					aria-label="Go to previous page"
					{@attach ripple({ zIndex: 1, enabled: !isFirstPage })}
					onclick={handlePrev}>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M15 18l-6-6 6-6"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							fill="none" />
					</svg>
					<span>Prev</span>
				</button>
				<span class="simple-info">Page {page} of {total_pages}</span>
				<button
					type="button"
					aria-disabled={isLastPage}
					aria-label="Go to next page"
					{@attach ripple({ zIndex: 1, enabled: !isLastPage })}
					onclick={handleNext}>
					<span>Next</span>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M9 18l6-6-6-6"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							fill="none" />
					</svg>
				</button>
			{:else}
				<!-- Default mode: < Prev  1  2  ...  5  [6]  7  ...  10  11  Next > -->
				<button
					type="button"
					aria-disabled={isFirstPage}
					aria-label="Go to previous page"
					{@attach ripple({ zIndex: 1, enabled: !isFirstPage })}
					onclick={handlePrev}>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M15 18l-6-6 6-6"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							fill="none" />
					</svg>
					<span>Prev</span>
				</button>

				{#each page_entries as item (item)}
					{#if typeof item === 'string'}
						<span class="ellipsis" aria-hidden="true">&hellip;</span>
					{:else}
						<button
							type="button"
							class:current={item === page}
							aria-current={item === page ? 'page' : undefined}
							aria-label="Go to page {item}"
							{@attach ripple({ zIndex: 1 })}
							onclick={() => goToPage(item)}>
							{item}
						</button>
					{/if}
				{/each}

				<button
					type="button"
					aria-disabled={isLastPage}
					aria-label="Go to next page"
					{@attach ripple({ zIndex: 1, enabled: !isLastPage })}
					onclick={handleNext}>
					<span>Next</span>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M9 18l6-6-6-6"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							fill="none" />
					</svg>
				</button>
			{/if}
		</div>
	{/if}
</nav>

<style>
	.pagination {
		display: flex;
		/* On a narrow screen the page size and info move onto lines of their own */
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
		font-size: var(--pg-font-size);
		perspective: 100px;
	}

	/* ========== Skeleton ========== */
	.pagination.skeleton {
		pointer-events: none;
	}

	/* Every placeholder shape shares the token-driven shimmer surface. */
	.skeleton-nav,
	.skeleton-page,
	.skeleton-select,
	.skeleton-bar {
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

	/* Mirrors the real button's box: --pg-min-width × --pg-height for page
	   numbers (and compact icon-only prev/next); the wider prev/next variant
	   approximates icon + label + padding. Same radius (+ squircle) as the
	   real buttons. */
	.skeleton-nav,
	.skeleton-page,
	.skeleton-select {
		flex-shrink: 0;
		height: var(--pg-height);
		border-radius: var(--radius-md, 0.375rem);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 0.375rem) * var(--squircle-ratio, 2));
		}
	}

	.skeleton-page {
		width: var(--pg-min-width);
	}

	.skeleton-nav {
		width: 4.25em;
	}

	.skeleton-select {
		width: 3.25em;
	}

	/* Text placeholder: a text-height pill standing in for the info strings. */
	.skeleton-bar {
		display: inline-block;
		vertical-align: middle;
		height: 0.7em;
		border-radius: var(--radius-full, 1e5px);
	}

	.pagination-controls {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		/* Narrower than its buttons, it shrinks Prev and Next (see below), never the pages */
		min-width: 0;
	}

	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: var(--pg-min-width);
		height: var(--pg-height);
		border-radius: var(--radius-md, 0.375rem);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 0.375rem) * var(--squircle-ratio, 2));
		}
		border: none;
		background: transparent;
		color: inherit;
		cursor: pointer;
		margin: 0;
		padding: 0 0.375em;
		font: inherit;
		font-size: inherit;
		line-height: 1;
		gap: 0.25em;
		/* Positioned + clipped so the click ripple anchors to (and rounds with) the
		   button, matching Button.svelte. */
		position: relative;
		overflow: hidden;
		/* Base governs the OUT transition — the hover background eases away on leave.
		   `:hover` below re-declares `transition` without `background`, so the tint
		   snaps in instantly (see packages/components/CLAUDE.md). */
		transition:
			background 300ms,
			transform 200ms ease;
		white-space: nowrap;
		/* Pages keep their size; only Prev and Next give way (see :has(> svg) below) */
		flex-shrink: 0;

		/* Hover tint matches the Table's row-hover wash so it reads clearly on any
		   surface. Excludes `.current`: the active page button does nothing on click,
		   so it gets no hover affordance. Snaps in (transition drops `background`),
		   eases out via the base rule. */
		@media (hover: hover) {
			&:hover:not(:disabled):not([aria-disabled='true']):not(.current) {
				background: light-dark(
					rgb(from var(--color-text, #000) r g b / 0.06),
					rgb(from var(--color-text, #fff) r g b / 0.08)
				);
				transition: transform 200ms ease;
			}
		}
		/* Press: a perspective Z-push that reads as a scale-down toward the button's
		   OWN centre. The `perspective()` lives in the button's own transform (not on
		   a shared parent), so each button's vanishing point is its own centre rather
		   than the container's — same feel as Button.svelte's press. */
		&:active:not(:disabled):not([aria-disabled='true']) {
			transform: perspective(100px)
				translate3d(0, 1px, clamp(-10px, calc(0.2em - 12px), -2px));
		}

		&:focus-visible {
			outline: 2px solid var(--focus-ring-color, var(--color-action));
			outline-offset: 1px;
		}

		/* The active page button is non-interactive (clicking it is a no-op), so it
		   keeps its solid background with no hover change. It still presses + ripples
		   for tactile feedback. */
		&.current {
			background: var(--color-action, #2563eb);
			color: var(--color-action-text, white);
		}

		/* At the first or last page Prev/Next stay focusable (aria-disabled, not
		   disabled): a button disabled under the keyboard drops focus to <body> */
		&:disabled,
		&[aria-disabled='true'] {
			opacity: 0.4;
			cursor: not-allowed;
		}

		svg {
			flex-shrink: 0;
		}

		/* Prev and Next shrink to their arrow when the row runs out of room: the
		   label wraps onto a second line, which the button's height clips away,
		   instead of being cut through. The zero-width ::before holds the first
		   line at the button's height so the arrow stays centered, and the label
		   keeps its spacing with a margin, as a gap would also open after the
		   ::before. */
		&:has(> svg) {
			flex-shrink: 1;
			flex-wrap: wrap;
			align-content: flex-start;
			column-gap: 0;

			&::before {
				content: '';
				order: -2;
				height: var(--pg-height);
			}
			& > svg {
				order: -1;
			}
			& > span {
				margin-inline-start: 0.25em;
			}
		}
		/* Next puts its arrow after the label: reversed, so the arrow is still the one kept */
		&:has(> span + svg) {
			flex-direction: row-reverse;

			& > span {
				margin-inline: 0 0.25em;
			}
		}
	}

	/* While Pagination measures what fits (see `fit`) */
	.pagination-controls.fitting button:has(> svg) > span {
		display: none;
	}

	.ellipsis {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: var(--pg-min-width);
		height: var(--pg-height);
		line-height: 1;
		color: var(--color-text-muted, #6b7280);
		user-select: none;
		flex-shrink: 0;
	}

	.simple-info {
		padding: 0 0.75em;
		white-space: nowrap;
		color: var(--color-text-muted, #6b7280);
	}

	.compact-info {
		padding: 0 0.25em;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.info {
		white-space: nowrap;
		color: var(--color-text-muted, #6b7280);
		font-size: 0.875em;
	}

	.page-size {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		white-space: nowrap;
		font-size: 0.875em;
		color: var(--color-text-muted, #6b7280);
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
		.skeleton-nav::after,
		.skeleton-page::after,
		.skeleton-select::after,
		.skeleton-bar::after {
			animation: none;
		}

		button {
			transition: none;
		}
	}

	/* Forced colours paint over the current page's fill, so it gets an outline */
	@media (forced-colors: active) {
		button.current {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}
</style>

<script lang="ts" module>
	export interface BreadcrumbItem {
		/** Display text for the breadcrumb */
		label: string;
		/** Link target — omit for the current (non-clickable) crumb */
		href?: string;
	}
</script>

<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import Button from '../actions/Button.svelte';
	import List from '../display/List.svelte';
	import ListItem from '../display/ListItem.svelte';

	const propId = $props.id();

	let {
		/** The breadcrumb items to display */
		items = [] as BreadcrumbItem[],

		/** Max visible items before collapsing middle items into an ellipsis dropdown.
		 *  When undefined, the component auto-collapses to fit the container width using
		 *  CSS container queries: estimated for the server's paint, then measured. */
		max_items = undefined as number | undefined,

		/** Whether to show a home icon as the first breadcrumb */
		show_home = true,

		/** The href for the home breadcrumb */
		home_href = '/',

		/** The size of the breadcrumbs */
		size = '1' as '0' | '1' | '2' | '3',

		/** Condensed spacing: smaller gaps between items and separators */
		dense = false,

		/** Whether to display skeleton loading state. Only shown when `items` is empty —
		 *  as soon as any real items are provided the skeleton is replaced by them. */
		skeleton = false,

		/** Number of skeleton placeholder items */
		skeleton_count = 3,

		/** The ID of the element */
		id = propId,

		/** Specifies a custom class name */
		class: class_name = '',

		/** Custom rendering snippet */
		children = undefined as undefined | Snippet,

		/** Custom separator snippet */
		separator = undefined as undefined | Snippet,

		/** Called when a breadcrumb item is clicked. May return a promise — while
		 *  it is pending the clicked crumb shows a loading spinner (the trail
		 *  re-flows smoothly), which clears automatically once the promise
		 *  settles. Only fires for crumbs without an `href` (crumbs with an
		 *  `href` navigate natively). */
		onclick = undefined as
			| ((detail: { item: BreadcrumbItem; index: number }) => void | Promise<void>)
			| undefined,
	} = $props();

	const allItems = $derived<BreadcrumbItem[]>(
		show_home ? [{ label: 'Home', href: home_href }, ...items] : items,
	);

	// Only show the skeleton when explicitly requested AND there is no real data
	// yet. Once any item is provided, the real trail renders instead.
	const showSkeleton = $derived(skeleton && items.length === 0);

	// ──────────────────────────────────────────────────────────────────────
	// Width estimation (em, relative to the breadcrumb font-size).
	//
	// We can't measure the DOM during SSR, so each item's rendered width is
	// *estimated* from its label length for the server's paint, then measured once
	// the trail has rendered (see `syncLayout`). These feed CSS custom properties
	// (`--bc-reveal`) that, combined with container query units (`cqi`), let the
	// browser collapse/expand items purely in CSS — so the collapse is close on the
	// very first server-rendered paint, and exact from the client's first frame on.
	// ──────────────────────────────────────────────────────────────────────
	const CHAR_EM = 0.52; // approx width of one character
	const LABEL_MAX_EM = 11; // cap (mirrors the label's max-width truncation)
	const BTN_PAD_EM = 1.1; // breadcrumb button horizontal padding (0.55em per side)
	const CUR_PAD_EM = 1.1; // current (last) item matches the button padding
	const SEP_EM = 1.4; // separator glyph + its padding
	const HOME_EM = 1; // home icon glyph
	// Leading sep + "…" trigger, as the default style measures. The client measures the
	// real one (dense, a custom separator) once it has rendered: see `ellipsis_em`.
	const ELLIPSIS_EM = 4.3;
	const MIN_LABEL_EM = 3 * CHAR_EM; // a truncated label: a character or two and the ellipsis

	function estItem(
		item: BreadcrumbItem,
		index: number,
		isHome: boolean,
		isLast: boolean,
	): number {
		const lead = index === 0 ? 0 : SEP_EM;
		const pad = isLast ? CUR_PAD_EM : BTN_PAD_EM;
		if (isHome) return lead + pad + HOME_EM;
		const labelW = Math.min(item.label.length * CHAR_EM, LABEL_MAX_EM);
		return lead + pad + labelW;
	}

	const n = $derived(allItems.length);

	// head = always-visible first item; tail = always-visible last N items.
	// Auto-collapse pins only the current page: the crumb before it folds last,
	// once even the first, the "…" and the last two can't fit. Pinned, it pushed
	// the current page out of a narrow trail (shrunk to nothing, itself cut off
	// mid-word). A trail of three never folds: the crumb before the current page
	// truncates instead.
	const tailCount = $derived(max_items !== undefined ? Math.max(1, max_items - 2) : 1);
	const tailStart = $derived(n - tailCount);

	const collapsible = $derived(
		max_items !== undefined ? max_items >= 2 && n > max_items : n >= 4,
	);

	type MiddleEntry = { item: BreadcrumbItem; index: number; reveal: number };

	// The "…" cell's width (em): estimated for the server's paint, then measured
	let ellipsis_em = $state(ELLIPSIS_EM);
	// Each crumb's whole width (em), its separator included, as last measured on screen
	// (keyed by place and label, so a new trail starts over); until then estimated
	let item_ems = $state.raw<ReadonlyMap<string, number>>(new Map());
	const itemKey = (item: BreadcrumbItem, index: number) => `${index}:${item.label}`;

	// Per-item reveal thresholds + the threshold at which the ellipsis disappears.
	const collapse = $derived.by(() => {
		if (!collapsible) {
			return { middle: [] as MiddleEntry[], ellipsisReveal: 0 };
		}
		const isAuto = max_items === undefined;
		const measured = item_ems;
		const ests = allItems.map(
			(it, i) =>
				measured.get(itemKey(it, i)) ?? estItem(it, i, show_home && i === 0, i === n - 1),
		);
		const middle: MiddleEntry[] = [];

		if (isAuto) {
			const fullTrail = ests.reduce((a, b) => a + b, 0);
			const baseB =
				ests[0] + ellipsis_em + ests.slice(tailStart).reduce((a, b) => a + b, 0);
			// The crumb before the current page is the right-most middle item. It
			// truncates first (CSS, `.previous`) and folds last: only once even a
			// truncated label can't fit.
			const previous = tailStart - 1;
			const reveals: number[] = [];
			reveals[previous] =
				baseB +
				SEP_EM +
				BTN_PAD_EM +
				Math.min(allItems[previous].label.length * CHAR_EM, MIN_LABEL_EM);
			// The rest reveal from the tail side inward, each once it fits whole
			// beside the whole crumb before the current page: the right-most needs
			// the least room, the left-most the most. Each intermediate threshold
			// includes the ellipsis (it's still showing).
			let suffix = ests[previous];
			for (let i = previous - 1; i >= 1; i--) {
				suffix += ests[i];
				reveals[i] = baseB + suffix;
			}
			// Revealing the left-most middle item shows the *entire* trail — at which
			// point the ellipsis disappears, so drop its width from that threshold
			// (otherwise a trail that fits would still collapse). Keep it monotonic.
			reveals[1] = Math.max(fullTrail, reveals[2] ?? 0);
			for (let i = 1; i < tailStart; i++) {
				middle.push({ item: allItems[i], index: i, reveal: reveals[i] });
			}
			// Ellipsis hides once every middle item fits (the largest threshold).
			const ellipsisReveal = reveals[1] ?? baseB;
			return { middle, ellipsisReveal };
		}

		// Explicit max_items: collapse the whole middle block at once.
		const ALWAYS = 99999;
		for (let i = 1; i < tailStart; i++) {
			middle.push({ item: allItems[i], index: i, reveal: ALWAYS });
		}
		return { middle, ellipsisReveal: ALWAYS };
	});

	const middleEntries = $derived(collapse.middle);
	const ellipsisReveal = $derived(collapse.ellipsisReveal);
	const tailEntries = $derived(
		collapsible
			? allItems.slice(tailStart).map((item, i) => ({
					item,
					index: tailStart + i,
					isLast: tailStart + i === n - 1,
				}))
			: [],
	);

	const skeletonWidths = [4.5, 6, 3.5, 5, 4];

	function handleItemClick(item: BreadcrumbItem, index: number) {
		// Return the handler's result so a returned promise propagates to the
		// underlying Button, which drives the per-crumb loading spinner and the
		// smooth width transition while it's pending.
		return onclick?.({ item, index });
	}

	let navEl: HTMLElement | undefined = $state(undefined);

	// The inline collapse is pure CSS (so it's correct in SSR). The ellipsis
	// *menu* only matters once the user opens it (client-only), so its contents
	// are derived from measuring which inline copies the CSS has collapsed —
	// letting the menu reuse the real Button/Popover/List components.
	let collapsedSet = $state<Set<number>>(new Set());
	const collapsedEntries = $derived(
		middleEntries.filter((m) => collapsedSet.has(m.index)),
	);

	/**
	 * A cell's whole width (px): its separator and crumb side by side, and what a label
	 * cut short (the crumb before the current page, or the current page) hides, up to
	 * its own cap. Only for a cell on screen: a folded one squeezes its crumb's padding.
	 */
	function wholeWidth(cell: HTMLElement) {
		let width = 0;
		for (const child of Array.from(cell.children))
			width += child.getBoundingClientRect().width;
		cell.querySelectorAll<HTMLElement>('[data-bc-label]').forEach((label) => {
			const cap = parseFloat(getComputedStyle(label).maxWidth) || Infinity;
			width += Math.max(0, Math.min(label.scrollWidth, cap) - label.clientWidth);
		});
		return width;
	}

	/** Measures the "…" and every crumb on screen, so the thresholds are exact */
	function measure(nav: HTMLElement) {
		const font_size = parseFloat(getComputedStyle(nav).fontSize);
		// The "…" cell clips to nothing while the trail fits, but its separator and
		// button keep their own widths, so it measures either way
		const ellipsis = nav.querySelector<HTMLElement>('[data-bc-ellipsis]');
		if (ellipsis) {
			const em = wholeWidth(ellipsis) / font_size;
			if (em > 0 && Math.abs(em - ellipsis_em) > 0.05) ellipsis_em = em;
		}
		const before = item_ems;
		const widths = new Map<string, number>();
		let moved = false;
		nav.querySelectorAll<HTMLElement>('[data-bc-item]').forEach((cell) => {
			const index = Number(cell.dataset.bcItem);
			const item = allItems[index];
			if (!item) return;
			const key = itemKey(item, index);
			const last = before.get(key);
			if (cell.getBoundingClientRect().width < 1) {
				if (last !== undefined) widths.set(key, last);
				return;
			}
			const em = wholeWidth(cell) / font_size;
			widths.set(key, em);
			if (last === undefined || Math.abs(em - last) > 0.05) moved = true;
		});
		if (moved) item_ems = widths;
	}

	function syncLayout() {
		if (!navEl) return;
		untrack(() => measure(navEl!));
		// CSS collapses items to zero size but leaves them in the DOM (and tab
		// order). Mark the zero-size copies `inert` so only the visible copy is
		// focusable / announced.
		navEl.querySelectorAll<HTMLElement>('[data-bc-inert]').forEach((el) => {
			const r = el.getBoundingClientRect();
			const collapsed = r.width < 1 || r.height < 1;
			if (el.inert !== collapsed) el.inert = collapsed;
		});
		// Track which middle items are currently collapsed → the menu lists exactly
		// those (no duplication of the inline-visible ones).
		const next = new Set<number>();
		navEl.querySelectorAll<HTMLElement>('[data-bc-mid]').forEach((el) => {
			if (el.getBoundingClientRect().width < 1) next.add(Number(el.dataset.bcMid));
		});
		let changed = next.size !== collapsedSet.size;
		if (!changed) {
			for (const i of next) {
				if (!collapsedSet.has(i)) {
					changed = true;
					break;
				}
			}
		}
		if (changed) collapsedSet = next;
	}

	// Runs again once measured widths have moved the thresholds, to mark what they hid
	$effect(() => {
		void [ellipsis_em, item_ems];
		if (!navEl) return;
		let live = true;
		const ro = new ResizeObserver(() => syncLayout());
		ro.observe(navEl);
		syncLayout();
		// A web font arriving changes every label's width, and not the trail's
		document.fonts?.ready.then(() => live && syncLayout());
		return () => {
			live = false;
			ro.disconnect();
		};
	});

	const schemaJson = $derived(
		JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'BreadcrumbList',
			itemListElement: allItems.map((item, i) => ({
				'@type': 'ListItem',
				position: i + 1,
				name: item.label,
				...(item.href ? { item: item.href } : {}),
			})),
			// This string is injected via {@html} inside a script tag; an
			// unescaped closing script tag in a label would break out and
			// inject live markup
		}).replace(/</g, '\\u003c'),
	);

	const navClass = $derived(
		[`size-${size}`, dense ? 'dense' : '', class_name].filter(Boolean).join(' '),
	);
</script>

{#snippet sep()}
	{#if separator}
		{@render separator()}
	{:else}
		<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
			<path
				d="M9 18l6-6-6-6"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				fill="none" />
		</svg>
	{/if}
{/snippet}

{#snippet homeIcon()}
	<svg class="home-icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			fill="none" />
	</svg>
{/snippet}

{#snippet itemButton(item: BreadcrumbItem, index: number, isLast: boolean)}
	{#if isLast}
		<span class="label current" data-bc-label>
			{#if show_home && index === 0}
				{@render homeIcon()}
				<span class="sr-only">{item.label}</span>
			{:else}
				{item.label}
			{/if}
		</span>
	{:else}
		<Button
			transparent
			dense
			href={item.href}
			onclick={item.href ? undefined : () => handleItemClick(item, index)}>
			{#if show_home && index === 0}
				{@render homeIcon()}
				<span class="sr-only">{item.label}</span>
			{:else}
				<span class="label" data-bc-label>{item.label}</span>
			{/if}
		</Button>
	{/if}
{/snippet}

{#if showSkeleton}
	<nav class={navClass} aria-label="Breadcrumb" aria-hidden="true" {id}>
		<ol>
			{#if show_home}
				<li>
					<span class="skeleton-cell">{@render homeIcon()}</span>
				</li>
			{/if}
			{#each { length: skeleton_count } as _, i}
				<li>
					{#if show_home || i > 0}
						<span class="sep" aria-hidden="true">{@render sep()}</span>
					{/if}
					<span class="skeleton-cell" style:--shimmer-delay="{i * 120}ms">
						<span
							class="skeleton-bar"
							style:width="{skeletonWidths[i % skeletonWidths.length]}em">
						</span>
					</span>
				</li>
			{/each}
		</ol>
	</nav>
{:else if children}
	<nav class={navClass} aria-label="Breadcrumb" {id}>
		{@render children()}
	</nav>
	{#if allItems.length > 0}
		{@html `<script type="application/ld+json">${schemaJson}</script>`}
	{/if}
{:else}
	<nav class={navClass} aria-label="Breadcrumb" bind:this={navEl} {id}>
		<ol>
			{#if !collapsible}
				{#each allItems as item, i}
					{@const isLast = i === n - 1}
					<li
						class:current={isLast}
						class:previous={i > 0 && i === n - 2}
						aria-current={isLast ? 'page' : undefined}>
						{#if i > 0}<span class="sep" aria-hidden="true">{@render sep()}</span>{/if}
						{@render itemButton(item, i, isLast)}
					</li>
				{/each}
			{:else}
				<!-- Head: always visible -->
				<li data-bc-item="0">
					{@render itemButton(allItems[0], 0, n === 1)}
				</li>

				<!-- Ellipsis: a real Button + Popover menu listing the collapsed items.
				     The separator + trigger collapse to zero (pure CSS) once every
				     middle item fits inline; the portaled Popover is unaffected. -->
				<li
					class="collapse-inv"
					style:--bc-reveal="{ellipsisReveal}em"
					data-bc-inert
					data-bc-ellipsis>
					<span class="sep" aria-hidden="true">{@render sep()}</span>
					<Button
						transparent
						dense
						aria-label="Show hidden breadcrumbs"
						popover_placement="bottom-start">
						{#snippet children()}…{/snippet}
						{#snippet menu({ close })}
							<List>
								{#each collapsedEntries as c (c.item.href ?? c.index)}
									<ListItem
										href={c.item.href}
										onclick={() => {
											handleItemClick(c.item, c.index);
											close();
										}}>
										{c.item.label}
									</ListItem>
								{/each}
							</List>
						{/snippet}
					</Button>
				</li>

				<!-- Middle items: collapse from the tail side inward as space shrinks -->
				{#each middleEntries as m (m.item.href ?? m.index)}
					<li
						class="collapse"
						class:previous={m.index === n - 2}
						style:--bc-reveal="{m.reveal}em"
						data-bc-inert
						data-bc-mid={m.index}
						data-bc-item={m.index}>
						<span class="sep" aria-hidden="true">{@render sep()}</span>
						{@render itemButton(m.item, m.index, false)}
					</li>
				{/each}

				<!-- Tail: always visible -->
				{#each tailEntries as t (t.item.href ?? t.index)}
					<li
						class:current={t.isLast}
						class:previous={t.index === n - 2}
						aria-current={t.isLast ? 'page' : undefined}
						data-bc-item={t.index}>
						<span class="sep" aria-hidden="true">{@render sep()}</span>
						{@render itemButton(t.item, t.index, t.isLast)}
					</li>
				{/each}
			{/if}
		</ol>
	</nav>

	{#if allItems.length > 0}
		{@html `<script type="application/ld+json">${schemaJson}</script>`}
	{/if}
{/if}

<style>
	nav {
		display: block;
		position: relative;
		/* Establish a query container so descendants can collapse/expand using
		 * container query units (cqi) — the engine of the SSR-safe auto-collapse.
		 * `container-type: inline-size` disables intrinsic sizing, so the element
		 * must fill its parent's width (otherwise it collapses to 0 in any
		 * shrink-to-fit context like a flex/inline parent). */
		container-type: inline-size;
		box-sizing: border-box;
		width: 100%;
		max-width: 100%;
		font-size: var(--text-base, 0.875rem);
		&.size-0 {
			font-size: var(--text-sm, 0.75rem);
		}
		&.size-1 {
			font-size: var(--text-base, 0.875rem);
		}
		&.size-2 {
			font-size: var(--text-lg, 1rem);
		}
		&.size-3 {
			font-size: var(--text-xl, 1.125rem);
		}

		/* The Button component pins its font to --control-font-1 for standalone use,
		 * ignoring the nav's size-N font — but the current (non-button) crumb inherits
		 * the nav font, so the two drift apart at every size but the default. Make the
		 * crumb Buttons inherit the nav font so all crumbs match. */
		:global(.button) {
			font-size: inherit;
		}

		/* The Button component is generously padded for standalone use; tighten the
		 * horizontal padding for the dense breadcrumb trail. Scoped to the nav by
		 * Svelte; the inner :global() pierces the child Button without leaking. */
		:global(.button.dense a),
		:global(.button.dense button) {
			padding-inline: 0.55em;
		}

		&.dense {
			:global(.button.dense a),
			:global(.button.dense button) {
				padding-inline: 0.4em;
			}
			ol {
				--bc-sep-pad: 0.0625rem;
			}
			.skeleton-cell {
				padding-inline: 0.4em;
			}
			.label.current {
				padding-inline: 0.4em;
			}
		}
	}

	ol {
		--bc-sep-pad: 0.25rem;
		display: flex;
		align-items: center;
		flex-wrap: nowrap;
		gap: 0;
		list-style: none;
		margin: 0;
		padding: 0;
		min-width: 0;
		color: light-dark(var(--color-text-muted, #6b7280), var(--color-text-muted, #9ca3af));
	}

	li {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		flex: 0 0 auto;
		min-width: 0;

		/* A trail that can't fit (or can't fold any further) gives way at its end
		   rather than overflow: first the crumb before the current page, whose
		   label ellipsizes (its Button lets it), and only then the current page. */
		&.previous {
			/* Against the current page's 1: so lopsided that the current page's
			   share rounds away and its label shows whole until this one is gone. */
			flex-shrink: 100000;
			overflow: clip;

			:global(.button) {
				min-width: 0;
			}
		}

		&.current {
			flex-shrink: 1;
			color: light-dark(var(--color-text, #1a1a1a), var(--color-text, #f5f5f5));
			font-weight: 500;
		}
	}

	.label {
		max-width: 150px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		display: inline-block;

		&.current {
			/* same inline padding as the sibling crumb Buttons (0.4em when dense) */
			padding: 0 0.55em;
		}
	}

	/* The separator sits inside the crumb it precedes (not a list item of its
	 * own), so a trail reads as one list entry per crumb, and a separator
	 * collapses together with its crumb, clipped by the crumb's .collapse box. */
	.sep {
		display: flex;
		align-items: center;
		padding-inline: var(--bc-sep-pad);
		/* Subtler than the full-contrast crumb labels, but still clearly visible.
		 * Must NOT use --color-text-disabled here: that token is a currentColor-
		 * relative dim meant to be applied to a full-contrast text color. The
		 * separator inherits the already-muted list color, so the disabled token
		 * compounds and washes the chevron into the background in both modes. */
		color: light-dark(var(--color-text-muted, #6b7280), var(--color-text-muted, #9ca3af));
		flex-shrink: 0;

		svg {
			display: block;
		}
	}

	.home-icon {
		display: block;
		flex-shrink: 0;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border-width: 0;
	}

	/* ── CSS-only collapse primitives ───────────────────────────────────────
	 * `--bc-reveal` is an em length estimated from the label. An element with
	 * `.collapse` is visible when the container is at least that wide;
	 * `.collapse-inv` is the inverse (visible only while narrower). The
	 * `* 1000` turns the width difference into a near-instant 0 ↔ full switch. */
	.collapse {
		overflow: clip;
		max-width: clamp(0px, (100cqi - var(--bc-reveal)) * 1000, 100cqi);
	}
	.collapse-inv {
		overflow: clip;
		max-width: clamp(0px, (var(--bc-reveal) - 100cqi) * 1000, 100cqi);
	}

	/* The ellipsis cell collapses to zero (via .collapse-inv) when no items are
	 * hidden; its Button's Popover is portaled, so it isn't affected by the clip. */

	/* ── Skeleton ────────────────────────────────────────────────────────────
	 * Each cell mirrors a dense Button's box exactly — same inherited nav font
	 * (the crumb Buttons inherit it too, see above) and the shared dense
	 * control-height formula (see Button's standalone height rule) — so
	 * toggling skeleton ↔ loaded never shifts the row height. The text-height
	 * pill bar is centered inside that slot. */
	.skeleton-cell {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		font-size: inherit;
		padding: 0 0.55em;
		min-height: calc(1em * var(--control-height-ratio-dense, 2.5));
		line-height: 1em;
	}
	/* A narrow trail shrinks the bars rather than overflow, as the loaded trail
	 * truncates; the home cell keeps its icon whole. */
	li:has(.skeleton-bar) {
		flex-shrink: 1;
	}
	.skeleton-cell:has(.skeleton-bar) {
		min-width: 0;
	}
	.skeleton-bar {
		display: block;
		flex-shrink: 1;
		min-width: 1.5em;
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

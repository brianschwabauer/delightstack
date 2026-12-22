<script lang="ts" module>
	import type { Snippet } from 'svelte';

	/** A single tab descriptor in the `tabs` array. */
	export interface TabItem<T extends string | number = string | number> {
		/** What `tab` is while this tab is active. Without one it is the tab's index,
		    which points at another tab once the list changes. */
		id?: T;
		/** The label text shown in the tab button. */
		label: string;
		/** An optional badge (count or short string) shown after the label. */
		badge?: string | number;
		/** Whether this individual tab is disabled. */
		disabled?: boolean;
		/** The panel content for this tab. When omitted, the component's
		    children are used as the panel instead (gate them yourself with the
		    bound `tab`). */
		content?: Snippet;
	}

	/** How the panel content animates when the active tab changes. */
	export type TabsTransition = 'none' | 'fade' | 'slide';
</script>

<script lang="ts" generics="T extends string | number = number">
	import { untrack } from 'svelte';
	import { ripple } from '@delightstack/utilities';

	const propId = $props.id();

	let {
		/** The active tab (bindable): its `id`, or its index when it has none. */
		tab = $bindable(0 as T) as T,

		/** The tabs to render, in order. */
		tabs = [] as TabItem<T>[],

		/** Use pill-shaped tab buttons. */
		pills = false,

		/** Use a boxed (segmented-control) tab style. */
		boxed = false,

		/** The orientation of the tab list. */
		orientation = 'horizontal' as 'horizontal' | 'vertical',

		/** The size of the tabs. 0=small, 1=default, 2=medium, 3=large. */
		size = '1' as '0' | '1' | '2' | '3',

		/** Stretch tab buttons to fill the available width. */
		full_width = false,

		/** Disable every tab. */
		disabled = false,

		/** How the panel content animates between tabs. */
		transition = 'none' as TabsTransition,

		/**
		 * Keep each tab's `content` panel mounted once it has been shown, hidden (and
		 * inert) while another tab is active, so form drafts and scroll positions
		 * survive switching tabs. Panels then switch without `transition`.
		 */
		keep_mounted = false,

		/** Show a skeleton loading state in place of the tab list. */
		skeleton = false,

		/** Number of skeleton tab placeholders. */
		skeleton_count = 3,

		/** Called when the active tab changes. */
		onchange = undefined as ((detail: { tab: T }) => void) | undefined,

		/** The ID of the element. */
		id = propId,

		/** Additional class name(s). */
		class: class_name = '',

		/** Panel content used when a tab has no `content` snippet. Receives the
		    active tab (as `tab`) and a `select` helper. */
		children = undefined as undefined | Snippet<[{ tab: T; select: (tab: T) => void }]>,
	} = $props();

	/* ------------------------------------------------------------------ */
	/*  Active tab + selection                                            */
	/* ------------------------------------------------------------------ */
	/** The active tab's index. A `tab` that matches none shows the first. */
	const active = $derived(
		Math.max(
			0,
			tabs.findIndex((t, i) => (t.id ?? i) === tab),
		),
	);

	function selectIndex(i: number) {
		const item = tabs[i];
		if (disabled || !item || item.disabled || i === active) return;
		tab = item.id ?? (i as T);
		onchange?.({ tab });
	}

	function select(target: T) {
		selectIndex(tabs.findIndex((t, i) => (t.id ?? i) === target));
	}

	/** Track navigation direction (for the slide transition). */
	let prevTab = untrack(() => active);
	let direction = $state(1);
	$effect(() => {
		const next = active;
		untrack(() => {
			if (next !== prevTab) {
				direction = next > prevTab ? 1 : -1;
				prevTab = next;
			}
		});
	});

	const activeContent = $derived(tabs[active]?.content);

	/* ------------------------------------------------------------------ */
	/*  Sliding indicator                                                 */
	/* ------------------------------------------------------------------ */
	let listEl = $state<HTMLElement | undefined>(undefined);
	let tabEls = $state<HTMLElement[]>([]);
	let indicatorStyle = $state('opacity: 0;');
	/**
	 * The indicator has been placed. Until it has — server render, and the
	 * moment before hydration — it can't be: placing it means measuring the
	 * active tab. So until then the active tab draws the same mark itself in
	 * CSS (`.list:not(.measured)` below), and the page shows its selection on
	 * first paint instead of fading it in after hydration.
	 */
	let measured = $state(false);
	/**
	 * A frame after the first placement. The indicator only transitions from
	 * then on, so the handover from the tab's own mark is a straight swap in
	 * one frame — no fade, no slide in from the left edge.
	 */
	let settled = $state(false);

	function measure() {
		const el = tabEls[active];
		if (!listEl || !el) {
			indicatorStyle = 'opacity: 0;';
			return;
		}
		if (boxed) {
			// The thumb sits exactly on the active tab's box, so the list's padding
			// shows as an equal gutter on all four sides (no top/left mismatch).
			indicatorStyle =
				`transform: translate(${el.offsetLeft}px, ${el.offsetTop}px);` +
				` width: ${el.offsetWidth}px; height: ${el.offsetHeight}px; opacity: 1;`;
		} else if (orientation === 'vertical') {
			indicatorStyle = `transform: translateY(${el.offsetTop}px); height: ${el.offsetHeight}px; opacity: 1;`;
		} else {
			indicatorStyle = `transform: translateX(${el.offsetLeft}px); width: ${el.offsetWidth}px; opacity: 1;`;
		}
		if (!measured) {
			measured = true;
			requestAnimationFrame(() => (settled = true));
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Overflow: a row too long for its container scrolls with no        */
	/*  scrollbar, and fades at each edge it can scroll toward (as Steps) */
	/* ------------------------------------------------------------------ */
	/** Width (rem) of the fade at an edge the row can scroll toward. */
	const FADE = 3;
	let can_scroll_prev = $state(false);
	let can_scroll_next = $state(false);
	/** The tab last scrolled into view, so only a change of tab scrolls the row. */
	let revealed: number | undefined;

	function updateFades() {
		if (!listEl) return;
		const vertical = orientation === 'vertical';
		// Small thresholds absorb sub-pixel scroll positions (fractional scrollLeft,
		// device-pixel rounding) so the end states latch cleanly.
		const { scrollLeft, clientWidth, scrollWidth } = listEl;
		can_scroll_prev = !vertical && scrollLeft > 2;
		can_scroll_next = !vertical && scrollLeft + clientWidth < scrollWidth - 2;
	}

	/**
	 * Scrolls a horizontal row too long for its container, and only the row, so the
	 * active tab shows whole and clear of the edge fade: clicked half hidden at an
	 * edge, set by the app, or reached with the keyboard (at once, as focus scrolls).
	 */
	function reveal(index: number, instant = false) {
		const el = tabEls[index];
		const first = revealed === undefined;
		revealed = index;
		if (!listEl || !el || orientation === 'vertical') return;
		if (listEl.scrollWidth <= listEl.clientWidth) return;
		// With the row's own padding (the boxed track's gutter) on the side it
		// reaches, and the fade's width past that; at the row's first or last tab
		// the scroll stops at the end, where no fade shows.
		const style = getComputedStyle(listEl);
		const fade = FADE * parseFloat(getComputedStyle(document.documentElement).fontSize);
		const start = el.offsetLeft - (parseFloat(style.paddingLeft) || 0) - fade;
		const end =
			el.offsetLeft + el.offsetWidth + (parseFloat(style.paddingRight) || 0) + fade;
		const { scrollLeft, clientWidth } = listEl;
		const left =
			start < scrollLeft
				? start
				: end > scrollLeft + clientWidth
					? end - clientWidth
					: undefined;
		if (left === undefined) return;
		const smooth = !first && !instant && !reduce_motion;
		listEl.scrollTo({ left, behavior: smooth ? 'smooth' : 'instant' });
	}

	// Re-measure whenever anything that affects geometry changes. Effects run
	// after the DOM updates, so offsets are already settled — no rAF needed.
	$effect(() => {
		// Touch every geometry input so the effect re-runs when any of them change
		// (measure() reads tab/orientation/variant, but not these layout inputs).
		const _deps = [tabs.length, pills, full_width, size, skeleton];
		void _deps;
		if (skeleton) return;
		measure();
		const current = active;
		untrack(() => {
			if (current !== revealed) reveal(current);
		});
	});

	// Late layout shifts (font load, container resize, full-width reflow) don't
	// touch any of the tracked state above, so observe the list directly.
	$effect(() => {
		const list = listEl;
		if (!list || skeleton) return;
		void orientation;
		const ro = new ResizeObserver(() => {
			measure();
			updateFades();
		});
		ro.observe(list);
		for (const el of tabEls) if (el) ro.observe(el);
		list.addEventListener('scroll', updateFades, { passive: true });
		untrack(updateFades);
		return () => {
			ro.disconnect();
			list.removeEventListener('scroll', updateFades);
		};
	});

	/* ------------------------------------------------------------------ */
	/*  Keyboard navigation (roving focus, auto-activation)               */
	/* ------------------------------------------------------------------ */
	function enabledStep(from: number, step: number): number {
		const n = tabs.length;
		for (let i = 1; i <= n; i++) {
			const idx = (from + step * i + n * i) % n;
			if (!tabs[idx]?.disabled) return idx;
		}
		return from;
	}

	function firstEnabled(): number {
		const i = tabs.findIndex((t) => !t?.disabled);
		return i === -1 ? 0 : i;
	}

	function lastEnabled(): number {
		for (let i = tabs.length - 1; i >= 0; i--) if (!tabs[i]?.disabled) return i;
		return tabs.length - 1;
	}

	function focusIndex(i: number) {
		const el = tabEls[i];
		// A horizontal row scrolls itself, clear of its edge fade: focus's own
		// scroll would stop with the tab at the edge, under the fade.
		if (el) el.focus({ preventScroll: orientation !== 'vertical' });
		reveal(i, true);
		selectIndex(i);
	}

	function onKeyDown(e: KeyboardEvent, i: number) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			selectIndex(i);
			return;
		}
		const vertical = orientation === 'vertical';
		const next = vertical ? 'ArrowDown' : 'ArrowRight';
		const prev = vertical ? 'ArrowUp' : 'ArrowLeft';
		if (e.key === next) {
			e.preventDefault();
			focusIndex(enabledStep(i, 1));
		} else if (e.key === prev) {
			e.preventDefault();
			focusIndex(enabledStep(i, -1));
		} else if (e.key === 'Home') {
			e.preventDefault();
			focusIndex(firstEnabled());
		} else if (e.key === 'End') {
			e.preventDefault();
			focusIndex(lastEnabled());
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Transitions                                                       */
	/* ------------------------------------------------------------------ */
	let reduce_motion = $state(false);
	$effect(() => {
		const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
		reduce_motion = mq.matches;
		const on = () => (reduce_motion = mq.matches);
		mq.addEventListener('change', on);
		return () => mq.removeEventListener('change', on);
	});

	const effTransition = $derived<TabsTransition>(reduce_motion ? 'none' : transition);

	const DURATION = 300;
	const EASE = (t: number) => 1 - Math.pow(1 - t, 3); // cubic-out
	/** Slide travel distance (rem). Bold enough to read as a real slide. */
	const SLIDE = 4.5;

	function panelIn(_node: HTMLElement) {
		if (effTransition === 'fade') {
			return { duration: DURATION, easing: EASE, css: (t: number) => `opacity: ${t}` };
		}
		// slide: incoming panel flies in from the direction of travel
		const d = direction;
		return {
			duration: DURATION,
			easing: EASE,
			css: (t: number) =>
				`opacity: ${t}; transform: translateX(${(1 - t) * d * SLIDE}rem)`,
		};
	}

	function panelOut(_node: HTMLElement) {
		if (effTransition === 'fade') {
			return { duration: DURATION, easing: EASE, css: (t: number) => `opacity: ${t}` };
		}
		// slide: outgoing panel exits opposite the direction of travel
		const d = direction;
		return {
			duration: DURATION,
			easing: EASE,
			css: (t: number) =>
				`opacity: ${t}; transform: translateX(${(1 - t) * -d * SLIDE}rem)`,
		};
	}

	/* ------------------------------------------------------------------ */
	const sizeMap: Record<string, string> = {
		'0': 'var(--text-sm, 0.815rem)',
		'1': 'var(--text-base, 1rem)',
		'2': 'var(--text-lg, 1.1rem)',
		'3': 'var(--text-xl, 1.25rem)',
	};

	// Pseudo-random skeleton tab widths (em) — real labels vary, so should these.
	const skeletonWidths = [5, 6.5, 4.25, 5.75];

	const hasPanel = $derived(!!activeContent || !!children);
	const panelId = $derived(`tabpanel-${id}`);

	/** keep_mounted: the tabs whose panels have been shown, so they stay mounted */
	let shown_tabs = $state<number[]>([]);
	$effect(() => {
		const current = active;
		if (!keep_mounted) return;
		untrack(() => {
			if (!shown_tabs.includes(current)) shown_tabs = [...shown_tabs, current];
		});
	});
	/** The id of the panel a tab controls, only while that panel is in the DOM */
	function controlsId(i: number) {
		if (!keep_mounted) return hasPanel ? panelId : undefined;
		if (tabs[i]?.content) {
			return i === active || shown_tabs.includes(i) ? `${panelId}-${i}` : undefined;
		}
		// Tabs without their own `content` share the children panel, rendered only
		// while the active tab has no `content`
		return !activeContent && children ? panelId : undefined;
	}
</script>

<div
	{id}
	class={['tabs', class_name].filter(Boolean).join(' ')}
	class:pills
	class:boxed
	class:vertical={orientation === 'vertical'}
	class:full-width={full_width}
	class:disabled
	style:font-size={sizeMap[size] ?? sizeMap['1']}>
	{#if skeleton}
		<div class="list skeleton" role="tablist" aria-hidden="true">
			{#each { length: skeleton_count } as _, i}
				<div
					class="skeleton-tab"
					style:width="{skeletonWidths[i % skeletonWidths.length]}em"
					style:--shimmer-delay="{i * 120}ms">
				</div>
			{/each}
		</div>
	{:else}
		<div
			class="list"
			class:measured
			class:settled
			role="tablist"
			aria-orientation={orientation}
			style:--fade-l={can_scroll_prev ? `${FADE}rem` : '0px'}
			style:--fade-r={can_scroll_next ? `${FADE}rem` : '0px'}
			bind:this={listEl}>
			<div class="indicator" style={indicatorStyle}></div>
			{#each tabs as t, i (i)}
				{@const isDisabled = disabled || !!t.disabled}
				<button
					type="button"
					role="tab"
					class="tab"
					class:active={active === i}
					class:disabled={isDisabled}
					aria-selected={active === i}
					aria-disabled={isDisabled || undefined}
					aria-controls={controlsId(i)}
					id="tab-{id}-{i}"
					tabindex={active === i ? 0 : -1}
					bind:this={tabEls[i]}
					onclick={() => selectIndex(i)}
					onkeydown={(e) => onKeyDown(e, i)}
					{@attach ripple({ enabled: !isDisabled, zIndex: 0 })}>
					<span class="label">{t.label}</span>
					{#if t.badge !== undefined}
						<span class="badge"><span class="badge-content">{t.badge}</span></span>
					{/if}
				</button>
			{/each}
		</div>

		{#if hasPanel}
			<div class="panels" class:animated={effTransition !== 'none' && !keep_mounted}>
				{#if keep_mounted}
					{#each tabs as t, i (i)}
						{#if t.content && (i === active || shown_tabs.includes(i))}
							<div
								class="panel"
								role="tabpanel"
								id="{panelId}-{i}"
								aria-labelledby="tab-{id}-{i}"
								tabindex="0"
								hidden={i !== active}
								inert={i !== active}>
								{@render t.content()}
							</div>
						{/if}
					{/each}
					{#if !activeContent && children}
						<div
							class="panel"
							role="tabpanel"
							id={panelId}
							aria-labelledby="tab-{id}-{active}"
							tabindex="0">
							{@render children({ tab, select })}
						</div>
					{/if}
				{:else if effTransition === 'none'}
					<div
						class="panel"
						role="tabpanel"
						id={panelId}
						aria-labelledby="tab-{id}-{active}"
						tabindex="0">
						{#if activeContent}
							{@render activeContent()}
						{:else if children}
							{@render children({ tab, select })}
						{/if}
					</div>
				{:else}
					{#key active}
						<div
							class="panel"
							role="tabpanel"
							id={panelId}
							aria-labelledby="tab-{id}-{active}"
							tabindex="0"
							in:panelIn
							out:panelOut>
							{#if activeContent}
								{@render activeContent()}
							{:else if children}
								{@render children({ tab, select })}
							{/if}
						</div>
					{/key}
				{/if}
			</div>
		{/if}
	{/if}
</div>

<style>
	/* ========== Container ========== */
	.tabs {
		/* The boxed variant's thumb. Light: a white surface lifted by a soft
		   shadow. Dark: a shadow doesn't read and the surface token is the
		   track's own color, so the thumb is a neutral step lighter than the
		   track instead, flat. Never the accent: it marks a choice, it isn't
		   one. */
		--_thumb-bg: light-dark(var(--color-surface, #fff), var(--color-bg-5, #3a3a3a));
		--_thumb-shadow:
			0 1px 2px light-dark(rgb(0 0 0 / 0.06), transparent),
			0 2px 6px light-dark(rgb(0 0 0 / 0.08), transparent);
		display: flex;
		flex-direction: column;
		width: 100%;
		min-width: 0;

		&.vertical {
			flex-direction: row;
			align-items: flex-start;
		}

		&.disabled {
			opacity: 0.6;
			pointer-events: none;
		}

		/* Boxed: the track's radius, padding and border, and the thumb radius
		   concentric with it (track radius minus the gap of padding + border) */
		&.boxed {
			--_box-radius: var(--radius-lg, 10px);
			--_box-pad: 0.3rem;
			--_box-border: 1px;
			--_thumb-radius: max(
				calc(var(--_box-radius) - var(--_box-pad) - var(--_box-border)),
				2px
			);
		}
	}

	/* ========== Tab list ========== */
	.list {
		display: flex;
		position: relative;
		gap: 0;
		flex-shrink: 0;
		border-bottom: 1px solid var(--color-border, #e0e0e0);

		.tabs.vertical & {
			flex-direction: column;
			border-bottom: none;
			border-right: 1px solid var(--color-border, #e0e0e0);
		}

		.tabs.pills & {
			border-bottom: none;
			gap: 0.3rem;
		}

		.tabs.pills.vertical & {
			border-right: none;
		}

		.tabs.boxed & {
			background: var(--color-bg-muted, #f1f1f1);
			border: var(--_box-border) solid var(--color-border, #e0e0e0);
			border-radius: var(--_box-radius);
			padding: var(--_box-pad);
			gap: 0;
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--_box-radius) * var(--squircle-ratio, 2));
			}
		}

		/* A segmented control hugs its options; stretched across the row it left
		   an empty track trailing off to the right. `full_width` still fills. */
		.tabs.boxed:not(.full-width):not(.vertical) & {
			width: fit-content;
			max-width: 100%;
		}

		/* A row too long for its container scrolls sideways (swipe, a trackpad, the
		   keyboard) instead of widening the page. A scroll container clips at its
		   padding box, so the underline moves inside it, 1px of padding painted by
		   an inset shadow, where the indicator still reaches. */
		.tabs:not(.vertical) & {
			overflow-x: auto;
			overscroll-behavior-x: contain;
			/* No native scrollbar (as Steps): Chromium and Safari hide it with
			   ::-webkit-scrollbar below; `scrollbar-width` is set only where that
			   pseudo-element is missing (Firefox), since setting it switches the
			   styled scrollbar off in Chromium. */
			@supports not selector(::-webkit-scrollbar) {
				scrollbar-width: none;
			}
			&::-webkit-scrollbar {
				display: none;
			}
			/* Edge fades where tabs run off (--fade-l/--fade-r, set while the row can
			   scroll that way; 0px is a no-op mask). Alpha follows a smoothstep curve
			   over 13 stops per edge, as Steps: a plain two-stop fade shows a hard
			   band where it ends. */
			mask-image: linear-gradient(
				to right,
				rgb(0 0 0 / 0) calc(var(--fade-l, 0px) * 0),
				rgb(0 0 0 / 0.0197) calc(var(--fade-l, 0px) * 0.0833),
				rgb(0 0 0 / 0.0741) calc(var(--fade-l, 0px) * 0.1667),
				rgb(0 0 0 / 0.1562) calc(var(--fade-l, 0px) * 0.25),
				rgb(0 0 0 / 0.2593) calc(var(--fade-l, 0px) * 0.3333),
				rgb(0 0 0 / 0.3762) calc(var(--fade-l, 0px) * 0.4167),
				rgb(0 0 0 / 0.5) calc(var(--fade-l, 0px) * 0.5),
				rgb(0 0 0 / 0.6238) calc(var(--fade-l, 0px) * 0.5833),
				rgb(0 0 0 / 0.7407) calc(var(--fade-l, 0px) * 0.6667),
				rgb(0 0 0 / 0.8438) calc(var(--fade-l, 0px) * 0.75),
				rgb(0 0 0 / 0.9259) calc(var(--fade-l, 0px) * 0.8333),
				rgb(0 0 0 / 0.9803) calc(var(--fade-l, 0px) * 0.9167),
				rgb(0 0 0 / 1) calc(var(--fade-l, 0px) * 1),
				rgb(0 0 0 / 1) calc(100% - var(--fade-r, 0px) * 1),
				rgb(0 0 0 / 0.9803) calc(100% - var(--fade-r, 0px) * 0.9167),
				rgb(0 0 0 / 0.9259) calc(100% - var(--fade-r, 0px) * 0.8333),
				rgb(0 0 0 / 0.8438) calc(100% - var(--fade-r, 0px) * 0.75),
				rgb(0 0 0 / 0.7407) calc(100% - var(--fade-r, 0px) * 0.6667),
				rgb(0 0 0 / 0.6238) calc(100% - var(--fade-r, 0px) * 0.5833),
				rgb(0 0 0 / 0.5) calc(100% - var(--fade-r, 0px) * 0.5),
				rgb(0 0 0 / 0.3762) calc(100% - var(--fade-r, 0px) * 0.4167),
				rgb(0 0 0 / 0.2593) calc(100% - var(--fade-r, 0px) * 0.3333),
				rgb(0 0 0 / 0.1562) calc(100% - var(--fade-r, 0px) * 0.25),
				rgb(0 0 0 / 0.0741) calc(100% - var(--fade-r, 0px) * 0.1667),
				rgb(0 0 0 / 0.0197) calc(100% - var(--fade-r, 0px) * 0.0833),
				rgb(0 0 0 / 0) calc(100% - var(--fade-r, 0px) * 0)
			);
		}
		.tabs:not(.vertical):not(.pills):not(.boxed) & {
			border-bottom: none;
			padding-bottom: 1px;
			box-shadow: inset 0 -1px var(--color-border, #e0e0e0);
		}

		.tabs.full-width & {
			width: 100%;
		}
		.tabs.full-width & > .tab {
			flex: 1;
		}
	}

	/* ========== Sliding indicator ========== */
	.indicator {
		position: absolute;
		/* On the underline: the list's last 1px row (see .list) */
		bottom: 0;
		left: 0;
		height: 2px;
		background: var(--color-action-fg, var(--color-action, #1976d2));
		border-radius: var(--radius-full, 1e5px);
		pointer-events: none;
		z-index: 1;
		opacity: 0;
		/* Quint-out, no overshoot: a spring carried the indicator past the
		   target tab's edge and back, which read as a glitch (most visibly on
		   the boxed thumb). */
		transition:
			transform 320ms var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1)),
			width 320ms var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1)),
			height 320ms var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1)),
			opacity 150ms ease;

		.tabs.vertical & {
			bottom: auto;
			left: auto;
			right: -1px;
			top: 0;
			width: 2px;
			height: auto;
		}

		.tabs.pills & {
			display: none;
		}

		/* Placed in the same frame the tab's own mark goes away: no fade-in */
		.list:not(.settled) & {
			transition: none;
		}

		/* Boxed: the indicator becomes the active "thumb" — an elevated surface
		   that glides between options. measure() gives it the active tab's exact
		   box (translate x/y + width/height), so the list padding reads as an
		   equal gutter on every side. */
		.tabs.boxed & {
			top: 0;
			bottom: auto;
			left: 0;
			height: auto;
			background: var(--_thumb-bg);
			border-radius: var(--_thumb-radius);
			box-shadow: var(--_thumb-shadow);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--_thumb-radius) * var(--squircle-ratio, 2));
			}
		}
	}

	/* ========== Before the indicator is placed ========== */
	/* Server render and pre-hydration: the active tab draws the indicator's
	   mark itself, matching it exactly, so the selection shows on first
	   paint. Once measure() places the real indicator the list gains
	   .measured and these stand down in the same frame. */
	.list:not(.measured) .tab.active {
		.tabs:not(.boxed):not(.pills) &::after {
			content: '';
			position: absolute;
			left: 0;
			right: 0;
			bottom: -1px;
			height: 2px;
			background: var(--color-action-fg, var(--color-action, #1976d2));
			border-radius: var(--radius-full, 1e5px);
			pointer-events: none;
		}
		.tabs.vertical:not(.boxed):not(.pills) &::after {
			left: auto;
			right: -1px;
			top: 0;
			bottom: 0;
			width: 2px;
			height: auto;
		}
		.tabs.boxed:not(.pills) & {
			background: var(--_thumb-bg);
			box-shadow: var(--_thumb-shadow);
		}
	}

	/* ========== Tab button ========== */
	.tab {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.5em;

		/* Stacked labels read down a left edge, like any nav list. */
		.tabs.vertical & {
			justify-content: flex-start;
			text-align: start;
		}
		position: relative;
		z-index: 2;
		flex-shrink: 0;
		background: transparent;
		border: none;
		cursor: pointer;
		padding: 0.7em 1.05em;
		margin: 0;
		font-size: inherit;
		font-family: inherit;
		font-weight: 500;
		line-height: 1.2;
		color: var(--color-text-muted, #666);
		white-space: nowrap;
		outline: none;
		border-radius: var(--radius-md, 5px);
		-webkit-tap-highlight-color: transparent;
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 5px) * var(--squircle-ratio, 2));
		}
		/* OUT transition: colours/background snap in on hover, ease back out;
		   the press scale always eases (both directions) so it feels physical. */
		transition:
			color 220ms ease,
			background-color 220ms ease,
			scale 160ms ease;

		@media (hover: hover) {
			&:hover:not(.disabled):not(.active) {
				color: var(--color-text, #222);
				background: rgb(from var(--color-text, #333) r g b / 0.06);
				/* snap the colour/background in; keep the scale easing */
				transition: scale 160ms ease;
			}
		}

		&:active:not(.disabled) {
			scale: 0.9;
		}

		&:focus-visible {
			box-shadow: inset 0 0 0 2px var(--focus-ring-color, var(--color-action));
			border-radius: var(--radius-md, 5px);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--radius-md, 5px) * var(--squircle-ratio, 2));
			}
		}

		&.active {
			color: var(--color-action-fg, var(--color-action, #1976d2));
		}

		&.disabled {
			opacity: 0.45;
			cursor: not-allowed;
		}

		/* ---- Pills (variant class lives on the container) ---- */
		.tabs.pills & {
			border-radius: var(--radius-full, 1e5px);
			padding: 0.5em 1.1em;

			&.active {
				background: var(--color-action, #1976d2);
				color: var(--color-action-text, #fff);
			}
		}

		/* ---- Boxed (text rides above the gliding thumb) ---- */
		.tabs.boxed & {
			border-radius: var(--_thumb-radius);
			padding: 0.5em 1.1em;
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--_thumb-radius) * var(--squircle-ratio, 2));
			}
		}
		/* Dark text for the white thumb — but pills + boxed fills the active tab
		   itself, and the pill's light text has to win there. */
		.tabs.boxed:not(.pills) &.active {
			color: var(--color-text-active, var(--color-text, #222));
		}
	}

	.label {
		position: relative;
		z-index: 1;
		pointer-events: none;
	}

	/* ========== Badge ========== */
	.badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: var(--color-action, #1976d2);
		color: var(--color-action-text, #fff);
		border-radius: var(--radius-full, 1e5px);
		font-size: 0.72em;
		font-weight: 600;
		line-height: 1;
		padding: 0.2em 0.45em;
		min-width: 1.5em;
		min-height: 1.35em;
		position: relative;
		z-index: 1;
		pointer-events: none;
		transition:
			background-color 220ms ease,
			color 220ms ease;
	}

	/* Optically center the count. The badge flex-centers its content's LINE box,
	   but a digit's ink sits off-center inside a line-height:1 box (the font's
	   ascent+descent overflow it asymmetrically), so the number reads a hair low.
	   Trimming the inner box to the cap-height/baseline edges makes it hug the
	   glyph, so the flex centering lands on the ink itself. Progressive
	   enhancement — browsers without text-box keep the untrimmed rendering. */
	.badge-content {
		display: inline-block;
		text-box-trim: trim-both;
		text-box-edge: cap alphabetic;
	}

	/* Inactive tabs get a quieter, tinted badge; the active one inverts inside
	   pills so it stays legible on the filled background. */
	.tab:not(.active) .badge {
		background: rgb(from var(--color-text, #333) r g b / 0.1);
		color: var(--color-text-muted, #666);
	}
	.tabs.pills .tab.active .badge {
		background: var(--color-action-text, #fff);
		color: var(--color-action, #1976d2);
	}

	/* ========== Panels ========== */
	.panels {
		min-width: 0;

		.tabs.vertical & {
			flex: 1;
			padding-left: 1.25em;
		}
	}

	/* When animated, stack incoming/outgoing panels in one grid cell so they
	   crossfade/slide over each other without a layout jump. */
	.panels.animated {
		display: grid;
		overflow: hidden;
	}
	.panels.animated > .panel {
		grid-area: 1 / 1;
	}

	.panel {
		padding: 1.1em 0;
		outline: none;

		.tabs.vertical & {
			padding-top: 0;
		}

		&:focus-visible {
			outline: 2px solid var(--focus-ring-color, var(--color-action));
			outline-offset: 2px;
			border-radius: var(--radius-md, 5px);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--radius-md, 5px) * var(--squircle-ratio, 2));
			}
		}
	}

	/* ========== Skeleton ========== */
	.list.skeleton {
		pointer-events: none;
		gap: 0.4em;
		border-bottom-color: var(--color-border, #e0e0e0);

		.tabs.full-width & > .skeleton-tab {
			flex: 1;
		}
	}

	.skeleton-tab {
		/* Match a real tab's box exactly so toggling skeleton ↔ loaded never
		   shifts the row: line-height 1.2 (same as .tab) makes 1lh resolve to the
		   real line box instead of inheriting the page's larger line-height, and
		   1.4em is the default tab's block padding (0.7em × 2). */
		line-height: 1.2;
		height: calc(1lh + 1.4em);
		flex-shrink: 0;
		border-radius: var(--radius-md, 5px);
		position: relative;
		overflow: hidden;
		background: var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1));
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 5px) * var(--squircle-ratio, 2));
		}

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

		.tabs.pills &,
		.tabs.boxed & {
			height: calc(1lh + 1em);
		}
		.tabs.pills & {
			border-radius: var(--radius-full, 1e5px);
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
		.skeleton-tab::after {
			animation: none;
		}
		.indicator {
			transition: opacity 150ms ease;
		}
	}

	/* Forced colours paint over the indicator, the thumb and the pill fill: the
	   active tab carries its own outline in the system highlight instead */
	@media (forced-colors: active) {
		.tab.active {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}
</style>

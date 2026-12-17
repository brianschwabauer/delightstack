<script lang="ts">
	import { flushSync, type Snippet } from 'svelte';
	import { noteFocusReturn } from '@delightstack/utilities';
	import Button from '../actions/Button.svelte';

	const propId = $props.id();
	let {
		/** Success variant styling */
		success = false,

		/** Warning variant styling */
		warning = false,

		/** Error variant styling */
		error = false,

		/** Tip variant styling (uses accent color) */
		tip = false,

		/** Full-width banner mode: solid variant background with its on-fill text color */
		banner = false,

		/** Optional heading text */
		title = '',

		/** Show a close/dismiss button */
		dismissible = false,

		/** Stick to top on scroll (banner mode only) */
		sticky = false,

		/** Compact padding */
		dense = false,

		/** Relaxed padding */
		comfortable = false,

		/** Loading skeleton state */
		skeleton = false,

		/** Number of body placeholder lines shown while skeleton is active */
		skeleton_lines = 2,

		/**
		 * Whether the callout is a live region (`role="alert"` for errors and warnings,
		 * `role="status"` otherwise), so a screen reader announces it as it appears. Set
		 * `false` for a callout that is always part of the page.
		 */
		live = true,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Called when the dismiss button is clicked */
		ondismiss = undefined as (() => void) | undefined,

		/** Main content */
		children = undefined as undefined | Snippet,

		/** Custom icon snippet (overrides default icon) */
		icon = undefined as undefined | Snippet,

		/** Action area snippet */
		action = undefined as undefined | Snippet,
	} = $props();

	let dismissed = $state(false);
	/**
	 * Mounted on the client rather than hydrated over server HTML: grows into place
	 * instead of being there from the start. `$props.id()` is the same on the server
	 * and during hydration, so a hydrating callout finds its own server-rendered
	 * element already in the document; a fresh mount gets a new id that isn't there.
	 */
	const enter =
		typeof document !== 'undefined' &&
		!document.querySelector(
			`[data-ssr-id="${globalThis.CSS?.escape?.(propId) ?? propId}"]`,
		);

	const variant = $derived(
		error ? 'error' : warning ? 'warning' : success ? 'success' : tip ? 'tip' : 'info',
	);

	const alertRole = $derived(variant === 'error' || variant === 'warning');

	let callout_el = $state<HTMLElement>();

	function handleDismiss(e: MouseEvent) {
		// The dismiss button holds focus and goes with the callout: focus moves on to
		// the nearest control after it (then before), not to <body>. After a click (not
		// Enter or Space, whose click has no `detail`) it shows no focus ring.
		const focused = document.activeElement;
		const find =
			focused && callout_el?.contains(focused) ? noteFocusReturn(callout_el) : undefined;
		const ring = e.detail === 0;
		dismissed = true;
		ondismiss?.();
		if (!find) return;
		// What the app shows in its place (a "Show again" button) counts as next
		flushSync();
		find()?.focus((ring ? {} : { focusVisible: false }) as FocusOptions);
	}
</script>

{#if !dismissed}
	<svelte:element
		this={banner ? 'aside' : 'div'}
		{id}
		data-ssr-id={propId}
		class={['callout', variant, class_name].filter(Boolean).join(' ')}
		class:banner
		class:sticky={banner && sticky}
		class:dense
		class:comfortable
		class:skeleton
		class:enter
		bind:this={callout_el}
		role={live ? (alertRole ? 'alert' : 'status') : undefined}>
		<div class="inner">
			<div class="icon" aria-hidden="true">
				{#if icon}
					{@render icon()}
				{:else if variant === 'success'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						width="20"
						height="20">
						<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
						<polyline points="22 4 12 14.01 9 11.01" />
					</svg>
				{:else if variant === 'warning'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						width="20"
						height="20">
						<path
							d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
						<line x1="12" y1="9" x2="12" y2="13" />
						<line x1="12" y1="17" x2="12.01" y2="17" />
					</svg>
				{:else if variant === 'error'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						width="20"
						height="20">
						<circle cx="12" cy="12" r="10" />
						<line x1="15" y1="9" x2="9" y2="15" />
						<line x1="9" y1="9" x2="15" y2="15" />
					</svg>
				{:else if variant === 'tip'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						width="20"
						height="20">
						<line x1="9" y1="18" x2="15" y2="18" />
						<line x1="10" y1="22" x2="14" y2="22" />
						<path
							d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14" />
					</svg>
				{:else}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						width="20"
						height="20">
						<circle cx="12" cy="12" r="10" />
						<line x1="12" y1="16" x2="12" y2="12" />
						<line x1="12" y1="8" x2="12.01" y2="8" />
					</svg>
				{/if}
			</div>

			<div class="content">
				{#if skeleton}
					<!-- Mirror the real content's shape: a title bar only when a title
					     is coming, and one bar per expected body line — so the toggle
					     to loaded content causes no height change. -->
					{#if title}
						<div class="skeleton-line title-skeleton"></div>
					{/if}
					{#each { length: skeleton_lines } as _, i}
						<div
							class="skeleton-line"
							class:short={skeleton_lines > 1 && i === skeleton_lines - 1}
							style:--shimmer-delay="{(i + 1) * 120}ms">
						</div>
					{/each}
				{:else}
					{#if title}
						<div class="title">{title}</div>
					{/if}
					{#if children}
						<div class="body">
							{@render children()}
						</div>
					{/if}
				{/if}
			</div>

			{#if action && !skeleton}
				<div class="action">
					{@render action()}
				</div>
			{/if}

			{#if dismissible && !skeleton}
				<div class="dismiss">
					<Button transparent icon size="0" tooltip="Dismiss" onclick={handleDismiss}>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round">
							<line x1="18" y1="6" x2="6" y2="18" />
							<line x1="6" y1="6" x2="18" y2="18" />
						</svg>
					</Button>
				</div>
			{/if}
		</div>
	</svelte:element>
{/if}

<style>
	.callout {
		--callout-color: var(--color-action);
		--callout-bg: var(--color-action-bg);
		/* Text on a solid banner: each variant's own on-fill token, so warning
		   gets dark ink on amber instead of white (~2:1). */
		--callout-on: var(--color-action-text, white);
		/* Legible foreground for the icon, title and dismiss control — the accent
		   color used as text/icons on the faint tinted surface. Derived from
		   --callout-color so it tracks the variant; lifted into a readable band
		   (like --color-action-fg) so the default/tip (action-derived) variants
		   stay legible when the brand seed is dark. --callout-color still drives
		   the banner background and skeleton tints. */
		--callout-fg: light-dark(
			oklch(from var(--callout-color) min(l, 0.5) c h),
			oklch(from var(--callout-color) max(l, 0.65) c h)
		);
		--_pad-y: 1rem;
		--_pad-x: 1.25rem;
		--_gap: 0.75rem;
		--_accent-bar-margin: -0.25rem;
		display: grid;
		grid-template-rows: 1fr;
		border-radius: var(--radius-lg);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-lg) * var(--squircle-ratio, 2));
		}
		background: var(--callout-bg);
		transition:
			grid-template-rows 300ms ease,
			opacity 300ms ease,
			transform 300ms ease;

		&.enter {
			@starting-style {
				grid-template-rows: 0fr;
				opacity: 0;
				transform: scale(0.98);
			}
		}

		&.success {
			--callout-color: var(--color-success);
			--callout-bg: var(--color-success-bg);
			--callout-on: var(--color-success-text, white);
		}
		&.warning {
			--callout-color: var(--color-warning);
			--callout-bg: var(--color-warning-bg);
			--callout-on: var(--color-warning-text, white);
		}
		&.error {
			--callout-color: var(--color-error);
			--callout-bg: var(--color-error-bg);
			--callout-on: var(--color-error-text, white);
		}
		&.tip {
			/* Ink on a neutral well, so a tip reads as an aside — distinct from the
			   brand-tinted info callout instead of a near-twin of it. */
			--callout-color: var(--color-accent);
			--callout-bg: var(--color-bg-muted);
			--callout-on: var(--color-accent-text, white);
		}

		&.banner {
			border-radius: 0;
			width: 100%;
			background: var(--callout-color);
			/* Everything that used the tinted-surface foreground (icon, title,
			   dismiss button, links) takes the on-fill color instead; the
			   tinted fg on its own solid fill was invisible. */
			--callout-fg: var(--callout-on);
			color: var(--callout-on);
			transform: none;

			.inner {
				justify-content: center;

				/* Solid banners carry their color as the background — no accent bar. */
				&::before {
					content: none;
				}
			}

			.icon,
			.title {
				color: var(--callout-on);
			}

			.body {
				color: oklch(from var(--callout-on) l c h / 0.9);
			}
		}

		&.sticky {
			position: sticky;
			top: 0;
			z-index: var(--layer-sticky);
		}

		&.dense {
			--_pad-y: 0.5rem;
			--_pad-x: 0.75rem;
			--_gap: 0.5rem;
			--_accent-bar-margin: 0;
			--radius-lg: var(--radius-md);
		}

		&.comfortable {
			--_pad-y: 1.25rem;
			--_pad-x: 1.75rem;
			--_gap: 1rem;
			--_accent-bar-margin: -0.5rem;
		}

		&.skeleton {
			pointer-events: none;
			/* Inline callouts are shrink-to-fit; the skeleton lines have no
			 * intrinsic width, so without a definite width here the content
			 * column would collapse to 0 and nothing would render. */
			width: min(100%, 30rem);

			/* Tint the shared skeleton tokens with the variant color so the
			 * placeholder lines read as part of the callout. */
			--skeleton-bg: color-mix(in oklch, var(--callout-color) 25%, transparent);
			--skeleton-sheen: color-mix(in oklch, var(--callout-color) 40%, transparent);

			.content {
				min-width: 0;
				flex: 1;
				/* Flex items don't collapse margins, so the bars' centering
				 * margins add up to exactly the real line boxes. */
				display: flex;
				flex-direction: column;
			}
		}

		&.banner.skeleton {
			/* Solid banners carry the variant color as background — tint the
			 * placeholder with white like the banner's own text. */
			--skeleton-bg: oklch(from var(--callout-on) l c h / 0.25);
			--skeleton-sheen: oklch(from var(--callout-on) l c h / 0.35);

			.skeleton-line.title-skeleton {
				--skeleton-bg: oklch(from var(--callout-on) l c h / 0.4);
			}
		}
	}

	.inner {
		display: flex;
		align-items: flex-start;
		gap: var(--_gap);
		padding: var(--_pad-y) var(--_pad-x);
		overflow: hidden;

		/* Without a title the text is one block: center it (and the icon) on
		   the row, so it lines up with a taller action or dismiss button
		   instead of riding above them. */
		&:not(:has(.title)) {
			align-items: center;
		}

		/* Accent bar. A border-left used to provide this emphasis, but a flush
		 * border fights the rounded corners (the radius curves the bar's ends
		 * into awkward slivers). A pill-shaped bar floating inside the padding
		 * keeps the emphasis and leaves the corners clean. The negative margin
		 * pulls it into the left padding so the space on either side of the bar
		 * equals the flex gap. */
		&::before {
			content: '';
			align-self: stretch;
			flex-shrink: 0;
			width: 4px;
			border-radius: var(--radius-full);
			background: var(--callout-fg);
			margin-left: calc(var(--_gap) - var(--_pad-x));
			margin-top: var(--_accent-bar-margin);
			margin-bottom: var(--_accent-bar-margin);
		}
	}

	/* Icon vertical alignment:
	 * - Single-line / short body: optically center on the first line of text.
	 *   We achieve this by aligning the icon to the top and matching the
	 *   text's first cap-height row via line-height math.
	 * - With a title: center on the title text specifically.
	 * - Long paragraphs naturally look balanced because the icon sits on the
	 *   first line of body text. */
	.icon {
		flex-shrink: 0;
		color: var(--callout-fg);
		display: flex;
		align-items: center;
		/* The icon is 20px and the body line-height ≈ 1.5em * 0.9375rem ≈ 22.5px,
		 * the title is 1em with line-height 1.4 ≈ 22.4px. Center the 20px icon
		 * inside a 22px line box. */
		height: 1.4em;
		line-height: 1.4em;

		.enter & {
			animation: icon-bounce 400ms ease 150ms both;
		}
	}

	.content {
		flex: 1;
		min-width: 0;
	}

	.title {
		font-weight: 600;
		color: var(--callout-fg);
		margin-bottom: 0.25rem;
		line-height: 1.4;
	}

	.body {
		color: var(--color-text);
		line-height: 1.5;
		font-size: 0.9375rem;
	}

	.action {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		margin-left: auto;
	}

	.dismiss {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		color: var(--callout-fg);
	}
	.dismiss :global(.button) {
		--color-text: var(--callout-fg);
	}

	/* Skeleton — each bar is centered inside the line box of the text it
	 * stands in for (body: 0.9375rem × 1.5 = 1.40625rem; title: 1em × 1.4
	 * plus its 0.25rem margin), so a title + two-line body resolves with no
	 * layout shift. */
	.skeleton-line {
		position: relative;
		overflow: hidden;
		background: var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1));
		border-radius: var(--radius-full, 1e5px);
		height: 0.65625rem; /* 0.7 × body font size */
		margin: 0.375rem 0; /* (1.40625rem - 0.65625rem) / 2 */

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

		&.title-skeleton {
			width: 35%;
			height: 0.7em;
			margin: 0.35em 0 calc(0.35em + 0.25rem);
			--skeleton-bg: color-mix(in oklch, var(--callout-color) 35%, transparent);
		}
		&.short {
			width: 55%;
		}
	}

	@keyframes icon-bounce {
		0% {
			transform: scale(0);
			opacity: 0;
		}
		60% {
			transform: scale(1.2);
			opacity: 1;
		}
		100% {
			transform: scale(1);
			opacity: 1;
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
		.callout {
			transition: none;

			&.banner {
				translate: none;
			}
		}

		.icon {
			.enter & {
				animation: none;
			}
		}

		.skeleton-line::after {
			animation: none;
		}
	}
</style>

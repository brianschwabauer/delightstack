<script lang="ts">
	import { tooltip } from '@delightstack/utilities';
	import { type Snippet } from 'svelte';

	const propId = $props.id();
	let {
		/** Image source URL */
		src = undefined as string | undefined,

		/** Name used for initials fallback and alt text */
		name = undefined as string | undefined,

		/** Stable seed for the generated background color; falls back to `name` when absent */
		color_seed = undefined as string | undefined,

		/** Size preset: 0=24px, 1=32px, 2=40px, 3=56px, 4=80px, 5=120px */
		size = '1' as '0' | '1' | '2' | '3' | '4' | '5',

		/** Square shape instead of circle */
		square = false,

		/** Online status indicator */
		status = undefined as 'online' | 'away' | 'busy' | 'offline' | undefined,

		/** Position of the status dot */
		status_position = 'bottom' as 'top' | 'bottom',

		/** Badge: true for dot, number for count */
		badge = undefined as number | boolean | undefined,

		/** Show a ring around the avatar */
		ring = false,

		/** Custom ring color */
		ring_color = undefined as string | undefined,

		/**
		 * Show a skeleton shimmer placeholder until the avatar has real
		 * content to show: it dismisses itself once the image loads (or, for
		 * initials avatars, as soon as `name` is available). Set `false` to
		 * never show it.
		 */
		skeleton = false,

		/** Tooltip message */
		tooltip: tooltip_message = '',

		/** Click handler — makes the avatar interactive */
		onclick = undefined as ((e: MouseEvent) => void) | undefined,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Custom children content (replaces default avatar content) */
		children = undefined as Snippet | undefined,
	} = $props();

	let imgError = $state(false);
	let imgLoaded = $state(false);
	let img_el = $state<HTMLImageElement | undefined>(undefined);

	function getInitials(value: string): string {
		// A whitespace-only name splits to [''] — guard so we don't read [0] of ''
		const parts = value.trim().split(/\s+/).filter(Boolean);
		if (parts.length === 0) return '';
		if (parts.length === 1) return parts[0][0].toUpperCase();
		return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
	}

	/** FNV-1a: spreads similar names ("Ann", "Anne") across the wheel, which
	 * a plain char-code sum clustered. */
	function hashName(value: string): number {
		let hash = 0x811c9dc5;
		for (let i = 0; i < value.length; i++) {
			hash ^= value.charCodeAt(i);
			hash = Math.imul(hash, 0x01000193);
		}
		return hash >>> 0;
	}

	/** The name only picks a hue; lightness and chroma are fixed per scheme in
	 * CSS (a soft tinted disc with same-hue ink), so every avatar is legible
	 * and the set reads as one family instead of a crayon box. */
	function getNameHue(value: string): number {
		return hashName(value) % 360;
	}

	const showImage = $derived(src && !imgError);
	const showInitials = $derived(!showImage && name);
	const showIcon = $derived(!showImage && !name);

	/* The skeleton auto-dismisses the moment the avatar has something real to
	   render: a loaded (or failed-over) image, initials, or custom children.
	   While an image is in flight it keeps loading underneath the shimmer. */
	const show_skeleton = $derived.by(() => {
		if (!skeleton) return false;
		if (children) return false;
		if (src) return !imgLoaded && !imgError;
		return !name;
	});
	const initials = $derived(name ? getInitials(name) : '');
	const colorKey = $derived(color_seed ?? name);
	const nameHue = $derived(colorKey ? getNameHue(colorKey) : undefined);
	/** Exposed for consumers (rings, badges) — the disc's own fill. */
	const nameColor = $derived(
		nameHue === undefined
			? undefined
			: `light-dark(oklch(0.9 0.06 ${nameHue}), oklch(0.36 0.08 ${nameHue}))`,
	);
	const isInteractive = $derived(!!onclick);
	const badgeText = $derived(
		badge === true
			? undefined
			: typeof badge === 'number'
				? badge > 99
					? '99+'
					: String(badge)
				: undefined,
	);

	const statusLabel: Record<string, string> = {
		online: 'Online',
		away: 'Away',
		busy: 'Busy',
		offline: 'Offline',
	};

	/* role="img" and role="button" both hide their children from assistive
	   tech, so the status and badge are spoken as part of the avatar's own
	   name ("Ada Lovelace, online, 3 notifications"). */
	const accessible_name = $derived(
		[
			name || 'Avatar',
			status ? statusLabel[status].toLowerCase() : undefined,
			badge === true
				? 'new notification'
				: typeof badge === 'number'
					? `${badge} ${badge === 1 ? 'notification' : 'notifications'}`
					: undefined,
		]
			.filter(Boolean)
			.join(', '),
	);

	function handleKeyDown(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			onclick?.(e as unknown as MouseEvent);
		}
	}

	function handleImgError() {
		imgError = true;
	}

	// Reset load/error state when src changes
	$effect(() => {
		if (src) {
			imgError = false;
			imgLoaded = false;
		}
	});

	// Sync with the actual <img> state — cached/SSR'd images can be complete
	// before hydration attaches the onload listener.
	$effect(() => {
		void src;
		if (!img_el || !img_el.complete) return;
		if (img_el.naturalWidth > 0) imgLoaded = true;
		else imgError = true;
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	{id}
	class={['avatar', `size-${size}`, class_name].filter(Boolean).join(' ')}
	class:square
	class:ring
	class:interactive={isInteractive}
	class:skeleton={show_skeleton}
	role={isInteractive ? 'button' : 'img'}
	tabindex={isInteractive ? 0 : undefined}
	aria-label={accessible_name}
	style:--ring-color={ring_color || null}
	style:--name-color={nameColor || null}
	{onclick}
	onkeydown={isInteractive ? handleKeyDown : undefined}
	{@attach tooltip(tooltip_message)}>
	{#if show_skeleton}
		<div class="skeleton-inner"></div>
	{/if}
	{#if children}
		{@render children()}
	{:else if showImage}
		<!-- Kept mounted while the skeleton overlays it so the image actually
		     loads (the skeleton dismisses itself from its onload). -->
		<img
			{src}
			alt={name || ''}
			bind:this={img_el}
			onload={() => (imgLoaded = true)}
			onerror={handleImgError}
			draggable="false" />
	{:else if showInitials}
		<span class="initials" style:--avatar-hue={nameHue}>
			{initials}
		</span>
	{:else if !show_skeleton}
		<span class="icon">
			<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path
					d="M12 12c2.7 0 4.8-2.1 4.8-4.8S14.7 2.4 12 2.4 7.2 4.5 7.2 7.2 9.3 12 12 12zm0 2.4c-3.2 0-9.6 1.6-9.6 4.8v1.2c0 .66.54 1.2 1.2 1.2h16.8c.66 0 1.2-.54 1.2-1.2v-1.2c0-3.2-6.4-4.8-9.6-4.8z" />
			</svg>
		</span>
	{/if}

	{#if status}
		<span
			class="status {status}"
			class:top={status_position === 'top'}
			class:bottom={status_position === 'bottom'}
			aria-hidden="true">
		</span>
	{/if}

	{#if badge !== undefined && badge !== false}
		<span class="badge" class:dot={badge === true} aria-hidden="true">
			{#if badgeText}{badgeText}{/if}
		</span>
	{/if}
</div>

<style>
	.avatar {
		--avatar-size: 32px;
		--avatar-font: 0.75rem;
		--avatar-status: 11px;
		--avatar-radius: var(--radius-full, 9999px);
		/* Squircle corners only for the .square variant (a circle can't be a
		   squircle). The defaults below keep the round circle untouched; .square
		   opts in and doubles the radius to preserve the visual roundness. */
		--_corner-shape: round;
		--_corner-scale: 1;

		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--avatar-size);
		height: var(--avatar-size);
		border-radius: var(--avatar-radius);
		@supports (corner-shape: squircle) {
			corner-shape: var(--_corner-shape);
			border-radius: calc(var(--avatar-radius) * var(--_corner-scale));
		}
		flex-shrink: 0;
		user-select: none;
		vertical-align: middle;
		overflow: visible;
		font-size: var(--avatar-font);
		line-height: 1;

		&.size-0 {
			--avatar-size: 24px;
			--avatar-font: 0.625rem;
			--avatar-status: 10px;
		}
		&.size-1 {
			--avatar-size: 32px;
			--avatar-font: 0.75rem;
			--avatar-status: 13px;
		}
		&.size-2 {
			--avatar-size: 40px;
			--avatar-font: 0.875rem;
			--avatar-status: 15px;
		}
		&.size-3 {
			--avatar-size: 56px;
			--avatar-font: 1.125rem;
			--avatar-status: 19px;
		}
		&.size-4 {
			--avatar-size: 80px;
			--avatar-font: 1.5rem;
			--avatar-status: 25px;
		}
		&.size-5 {
			--avatar-size: 120px;
			--avatar-font: 2.25rem;
			--avatar-status: 34px;
		}

		&.square {
			--avatar-radius: var(--radius-lg, 8px);
			--_corner-shape: squircle;
			--_corner-scale: var(--squircle-ratio, 2);
		}

		&.ring {
			box-shadow: 0 0 0 2px var(--ring-color, var(--color-accent, currentColor));
		}

		&.interactive {
			cursor: pointer;
			outline: none;
			transition:
				transform 150ms ease,
				box-shadow 200ms ease;

			&:hover {
				transform: scale(1.05);
			}
			&:active {
				transform: scale(0.97);
			}
			&:focus-visible {
				box-shadow:
					0 0 0 2px var(--color-bg, #fff),
					0 0 0 4px var(--focus-ring-color, var(--color-action, currentColor));
			}
			&.ring:focus-visible {
				box-shadow:
					0 0 0 2px var(--ring-color, var(--color-accent, currentColor)),
					0 0 0 4px var(--color-bg, #fff),
					0 0 0 6px var(--focus-ring-color, var(--color-action, currentColor));
			}
		}

		img {
			display: block;
			width: 100%;
			height: 100%;
			object-fit: cover;
			border-radius: var(--avatar-radius);
			@supports (corner-shape: squircle) {
				corner-shape: var(--_corner-shape);
				border-radius: calc(var(--avatar-radius) * var(--_corner-scale));
			}
		}

		.initials {
			display: flex;
			align-items: center;
			justify-content: center;
			width: 100%;
			height: 100%;
			/* AvatarGroup shifts the label of a partly covered avatar into the
			   visible part; padding moves the label, not the disc. */
			box-sizing: border-box;
			padding-inline-start: calc(var(--avatar-content-shift, 0px) * 2);
			transition: padding-inline-start 250ms
				var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1));
			border-radius: var(--avatar-radius);
			@supports (corner-shape: squircle) {
				corner-shape: var(--_corner-shape);
				border-radius: calc(var(--avatar-radius) * var(--_corner-scale));
			}
			background: light-dark(
				oklch(0.9 0.06 var(--avatar-hue, 220)),
				oklch(0.36 0.08 var(--avatar-hue, 220))
			);
			color: light-dark(
				oklch(0.38 0.12 var(--avatar-hue, 220)),
				oklch(0.9 0.07 var(--avatar-hue, 220))
			);
			font-weight: 600;
			letter-spacing: 0.02em;
			text-transform: uppercase;
		}

		.icon {
			display: flex;
			align-items: center;
			justify-content: center;
			width: 100%;
			height: 100%;
			box-sizing: border-box;
			padding-inline-start: calc(var(--avatar-content-shift, 0px) * 2);
			transition: padding-inline-start 250ms
				var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1));
			border-radius: var(--avatar-radius);
			@supports (corner-shape: squircle) {
				corner-shape: var(--_corner-shape);
				border-radius: calc(var(--avatar-radius) * var(--_corner-scale));
			}
			background: light-dark(var(--color-border, #d1d5db), var(--color-border, #4b5563));
			color: light-dark(
				var(--color-text-muted, #6b7280),
				var(--color-text-muted, #9ca3af)
			);

			svg {
				/* Sized off the avatar, not the content box, so a group's label
				   shift (padding) doesn't shrink the glyph. */
				width: calc(var(--avatar-size) * 0.6);
				height: calc(var(--avatar-size) * 0.6);
			}
		}

		.status {
			position: absolute;
			width: var(--avatar-status);
			height: var(--avatar-status);
			border-radius: var(--radius-full, 9999px);
			border: 2px solid light-dark(var(--color-bg, #fff), var(--color-bg, #1f2937));
			z-index: 1;

			&.bottom {
				bottom: -1px;
				right: -1px;
			}
			&.top {
				top: -1px;
				right: -1px;
			}

			&.online {
				background-color: var(--color-success, #22c55e);
			}
			&.away {
				background-color: var(--color-warning, #eab308);
			}
			&.busy {
				background-color: var(--color-error, #ef4444);
			}
			&.offline {
				background-color: light-dark(
					var(--color-text-muted, #9ca3af),
					var(--color-text-muted, #6b7280)
				);
			}
		}

		&.square .status {
			&.bottom {
				bottom: -2px;
				right: -2px;
			}
			&.top {
				top: -2px;
				right: -2px;
			}
		}

		/* Count badges hang off the top-right corner. Anchoring the badge's
		 * LEFT edge to the avatar's right edge (rather than its right edge) makes
		 * it grow outward to the right as the value widens, so long values like
		 * "99+" stay pinned to the side instead of sliding back over the avatar. */
		.badge {
			position: absolute;
			top: 0;
			left: 100%;
			translate: -45% -30%;
			display: flex;
			align-items: center;
			justify-content: center;
			background-color: var(--color-accent, var(--color-error, #ef4444));
			color: var(--color-accent-text, #fff);
			border-radius: var(--radius-full, 9999px);
			font-size: 0.8rem;
			font-weight: 700;
			line-height: 1;
			min-width: 1.5em;
			height: 1.5em;
			padding: 0 0.45em;
			border: 2px solid light-dark(var(--color-bg, #fff), var(--color-bg, #1f2937));
			z-index: 1;
			pointer-events: none;
			white-space: nowrap;

			/* A bare dot is square, so the width never grows — pin it to the
			 * corner directly and let it hug the avatar's edge. */
			&.dot {
				left: auto;
				right: 0;
				width: 0.95em;
				min-width: 0.95em;
				height: 0.95em;
				padding: 0;
				translate: 25% -25%;
			}
		}
		&.size-0 .badge {
			font-size: 0.6rem;
		}
		&.size-2 .badge {
			font-size: 0.85rem;
		}
		&.size-3 .badge {
			font-size: 0.95rem;
		}
		&.size-4 .badge {
			font-size: 1.1rem;
		}
		&.size-5 .badge {
			font-size: 1.3rem;
		}

		&.skeleton {
			pointer-events: none;
		}
		/* The shimmer fill is translucent, so overlapping skeletons in an
		   AvatarGroup showed each other through it (darker lenses where they
		   overlap). A ringed avatar's ring color is the surface behind it, so
		   an opaque disc of that color gives the shimmer a solid base and the
		   stack reads like the loaded one. */
		&.skeleton.ring {
			background-color: var(--ring-color, var(--color-bg));
		}

		/* Overlays the (still-loading) image so the photo can stream in
		   underneath and the swap is seamless when the shimmer dismisses. */
		.skeleton-inner {
			position: absolute;
			inset: 0;
			z-index: 1;
			border-radius: var(--avatar-radius);
			@supports (corner-shape: squircle) {
				corner-shape: var(--_corner-shape);
				border-radius: calc(var(--avatar-radius) * var(--_corner-scale));
			}
			background: var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1));
			overflow: hidden;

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
		.avatar .skeleton-inner::after {
			animation: none;
		}
	}
</style>

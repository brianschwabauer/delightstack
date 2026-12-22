<script lang="ts" module>
	type Theme = 'light' | 'dark' | 'auto';

	const STORAGE_KEY = 'delightstack:theme';

	const isTheme = (value: unknown): value is Theme =>
		value === 'light' || value === 'dark' || value === 'auto';

	function readStoredTheme(): Theme | undefined {
		try {
			const stored = localStorage.getItem(STORAGE_KEY);
			return isTheme(stored) ? stored : undefined;
		} catch {
			return undefined;
		}
	}

	/** The theme the page's toggles last chose (or another tab stored), so every
	 * toggle that applies the theme shows the same one */
	let shared_theme = $state<Theme | undefined>(undefined);
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { tooltip, ripple } from '@delightstack/utilities';

	/**
	 * A theme toggle component that cycles between light, dark, and auto modes.
	 * Uses a moon-with-stars icon for dark and a sun for light; transitions
	 * between them with a soft fade/scale microinteraction.
	 */

	let {
		/** The current theme: 'light', 'dark', or 'auto' */
		theme = $bindable('auto') as Theme,

		/** Whether the current effective theme is dark. */
		is_dark = $bindable(false) as boolean,

		/** The size of the toggle button: '0' (small), '1' (medium), '2' (large), '3' (xlarge) */
		size = '1' as '0' | '1' | '2' | '3',

		/** Whether the system/auto option should be disabled (only light/dark) */
		disable_auto = false,

		/**
		 * Apply the theme to `<html>` (as `data-theme`). Set false for a
		 * display-only toggle, such as a demo or preview, that still cycles,
		 * stores the choice and updates its own icon but leaves the page alone.
		 */
		apply_theme = true,

		/** Show a text label beside the icon ("Light" / "Dark" / "Auto"). */
		show_label = false,

		/** Custom text label override. Falls back to the current mode name. */
		label = undefined as string | undefined,

		/** Tooltip text shown on hover */
		tooltip: tooltip_message = '',

		/** The ID of the element. @defaults to a random ID */
		id = undefined as string | undefined,

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** Called when the theme changes */
		onchange = undefined as
			| ((detail: { theme: 'light' | 'dark' | 'auto' }) => void)
			| undefined,
	} = $props();

	const SIZE_MAP = { '0': 18, '1': 22, '2': 28, '3': 34 } as const;
	const svgSize = $derived(SIZE_MAP[size]);

	let systemPrefersDark = $state(false);

	// Read the stored choice and the OS preference before the first render on the
	// client, so a dark page doesn't first draw the sun and then turn it into a moon
	if (typeof window !== 'undefined') {
		const stored = readStoredTheme();
		if (stored) adopt(stored);
		systemPrefersDark =
			window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
	}
	// With auto turned off, a toggle that starts on it (the default, with nothing
	// stored) starts on light instead
	untrack(() => adopt(theme));

	/** Icon transitions stay off until after the first paint */
	let ready = $state(false);
	$effect(() => {
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => (ready = true));
		});
		return () => cancelAnimationFrame(frame);
	});

	function adopt(next: Theme) {
		const value = disable_auto && next === 'auto' ? 'light' : next;
		if (value !== untrack(() => theme)) theme = value;
	}

	// Follow the other toggles on the page. Display-only toggles (apply_theme
	// false) keep their own state.
	$effect(() => {
		const next = shared_theme;
		if (!apply_theme || next === undefined) return;
		untrack(() => adopt(next));
	});

	// And the choice made in another tab
	$effect(() => {
		if (!apply_theme) return;
		function onStorage(e: StorageEvent) {
			if (e.key === STORAGE_KEY && isTheme(e.newValue)) shared_theme = e.newValue;
		}
		window.addEventListener('storage', onStorage);
		return () => window.removeEventListener('storage', onStorage);
	});

	const effectiveDark = $derived(
		theme === 'dark' ? true : theme === 'light' ? false : systemPrefersDark,
	);

	$effect(() => {
		is_dark = effectiveDark;
	});

	$effect(() => {
		const mql = window.matchMedia('(prefers-color-scheme: dark)');
		systemPrefersDark = mql.matches;

		function handleChange(e: MediaQueryListEvent) {
			systemPrefersDark = e.matches;
		}
		mql.addEventListener('change', handleChange);

		return () => {
			mql.removeEventListener('change', handleChange);
		};
	});

	// Apply through `data-theme`, the attribute @delightstack/styles maps to
	// `color-scheme`; 'auto' removes it so the OS preference takes over. Never an
	// inline `color-scheme`: a build that lowers `light-dark()` (Lightning CSS,
	// Vite's default CSS minifier) swaps each one for variables that only the
	// stylesheet's own color-scheme rules set, so an inline style is ignored.
	$effect(() => {
		if (!apply_theme) return;
		const root = document.documentElement;
		if (theme === 'auto') delete root.dataset.theme;
		else root.dataset.theme = theme;
	});

	function persistTheme(value: 'light' | 'dark' | 'auto') {
		try {
			localStorage.setItem(STORAGE_KEY, value);
		} catch {
			// ignore
		}
	}

	function cycleTheme() {
		if (disable_auto) {
			theme = theme === 'light' ? 'dark' : 'light';
		} else {
			if (theme === 'light') theme = 'dark';
			else if (theme === 'dark') theme = 'auto';
			else theme = 'light';
		}
		persistTheme(theme);
		if (apply_theme) shared_theme = theme;
		onchange?.({ theme });
	}

	function handleKeyDown(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			cycleTheme();
		}
	}

	const modeLabel = $derived(
		theme === 'auto' ? 'Auto' : theme === 'dark' ? 'Dark' : 'Light',
	);
	const ariaLabel = $derived(
		theme === 'auto'
			? 'Theme: auto (system preference)'
			: theme === 'dark'
				? 'Theme: dark'
				: 'Theme: light',
	);
</script>

<button
	type="button"
	{id}
	class={['theme-toggle', `size-${size}`, class_name].filter(Boolean).join(' ')}
	class:is-dark={effectiveDark}
	class:is-auto={theme === 'auto'}
	class:has-label={show_label}
	class:ready
	aria-label={ariaLabel}
	onclick={cycleTheme}
	onkeydown={handleKeyDown}
	{@attach tooltip(tooltip_message || (show_label ? '' : ariaLabel))}
	{@attach ripple({})}>
	<span class="icon" style:width="{svgSize}px" style:height="{svgSize}px">
		<svg
			class="sun"
			width={svgSize}
			height={svgSize}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true">
			<circle cx="12" cy="12" r="5" />
			<g class="rays">
				<line x1="12" y1="1" x2="12" y2="3" />
				<line x1="12" y1="21" x2="12" y2="23" />
				<line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
				<line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
				<line x1="1" y1="12" x2="3" y2="12" />
				<line x1="21" y1="12" x2="23" y2="12" />
				<line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
				<line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
			</g>
		</svg>
		<svg
			class="moon"
			width={svgSize}
			height={svgSize}
			viewBox="0 0 24 24"
			fill="currentColor"
			aria-hidden="true">
			<!-- Crescent moon facing left, with two small twinkling stars. -->
			<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />
			<circle class="star star-1" cx="7" cy="5" r="0.9" />
			<circle class="star star-2" cx="4" cy="10" r="0.6" />
		</svg>
	</span>
	{#if show_label}
		<span class="label">{label ?? modeLabel}</span>
	{/if}
	{#if theme === 'auto'}
		<span class="auto-indicator" aria-hidden="true">A</span>
	{/if}
</button>

<style>
	button {
		--icon-duration: 500ms;
		--icon-easing: var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1));

		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 0.5em;
		background: none;
		border: none;
		padding: 0.5em;
		cursor: pointer;
		color: currentColor;
		border-radius: var(--radius-full, 9999px);
		font: inherit;
		transition:
			background-color 250ms ease,
			translate 200ms ease;
		-webkit-tap-highlight-color: transparent;

		&.has-label {
			padding: 0.4em 0.9em;
			border-radius: var(--radius-lg, 8px);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--radius-lg, 8px) * var(--squircle-ratio, 2));
			}
		}
		@media (hover: hover) {
			&:hover {
				background-color: rgb(from currentColor r g b / 0.08);
				/* Snap the tint in on hover; the base rule eases it back out on leave. */
				transition: translate 200ms ease;
			}
		}
		&:active {
			translate: 0px 1px clamp(-10px, calc(0.2em - 12px), -2px);
		}
		&:focus-visible {
			outline: 2px solid var(--focus-ring-color, var(--color-action));
			outline-offset: 2px;
		}

		.icon {
			position: relative;
			display: inline-block;
			flex-shrink: 0;

			svg {
				position: absolute;
				inset: 0;
				transition:
					opacity var(--icon-duration) var(--icon-easing),
					transform var(--icon-duration) var(--icon-easing);
				transform-origin: center;
			}
		}

		/* Light mode: sun visible, moon hidden */
		&:not(.is-dark) {
			.sun {
				opacity: 1;
				transform: scale(1) rotate(0deg);
			}
			.moon {
				opacity: 0;
				transform: scale(0.4) rotate(-90deg);
			}
			.rays {
				opacity: 1;
				transform: scale(1) rotate(0deg);
			}
		}

		/* Dark mode: moon visible, sun hidden */
		&.is-dark {
			.sun {
				opacity: 0;
				transform: scale(0.4) rotate(90deg);
			}
			.moon {
				opacity: 1;
				transform: scale(1) rotate(0deg);
			}
			.rays {
				opacity: 0;
				transform: scale(0) rotate(45deg);
			}
		}

		.rays {
			transform-origin: center;
			transition:
				opacity var(--icon-duration) var(--icon-easing),
				transform var(--icon-duration) var(--icon-easing);
		}

		.moon .star {
			transform-origin: center;
			opacity: 0.85;
			animation: twinkle 2.4s ease-in-out infinite;
		}
		.moon .star-2 {
			animation-delay: 1.2s;
		}

		.label {
			font-size: 0.9em;
			line-height: 1;
		}

		/* The "auto" badge sits in the lower-right corner. It's a small filled pill
		 * (text-colored, with the letter knocked out in the background color) so it
		 * reads clearly as an "A" and a ring separates it from the icon. The button
		 * no longer clips its overflow, so the badge is never cut off. */
		.auto-indicator {
			position: absolute;
			bottom: -0.05em;
			right: -0.05em;
			display: inline-flex;
			align-items: center;
			justify-content: center;
			min-width: 1.15em;
			height: 1.15em;
			padding: 0 0.2em;
			font-size: 0.62em;
			font-weight: 800;
			line-height: 1;
			border-radius: var(--radius-full, 9999px);
			/* Fill with the foreground color and knock the letter out in the
			 * background color. Use explicit tokens (not currentColor) since this
			 * element overrides its own `color`, which would collapse the contrast. */
			background-color: var(--color-text, currentColor);
			color: var(--color-bg, #fff);
			box-shadow: 0 0 0 2px var(--color-bg, #fff);
			pointer-events: none;
		}
		/* With a text label the mode is already spelled out, so the badge is redundant. */
		&.has-label .auto-indicator {
			display: none;
		}
	}

	@keyframes twinkle {
		0%,
		100% {
			opacity: 0.4;
			transform: scale(0.85);
		}
		50% {
			opacity: 1;
			transform: scale(1.15);
		}
	}

	/* Before the first paint the icon takes its initial state without animating */
	button:not(.ready) {
		.icon svg,
		.rays {
			transition: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		button {
			.icon svg,
			.rays {
				transition: none;
			}
			.moon .star {
				animation: none;
			}
		}
	}
</style>

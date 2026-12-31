<script lang="ts" module>
	let lastClickedElement = undefined as HTMLElement | undefined;
	let lastClickedListenerCount = 0;
	function onDocumentClick(event: MouseEvent) {
		lastClickedElement = event.target as HTMLElement;
	}
	/** Listen for the last clicked element while at least one modal is mounted. Returns a cleanup */
	function listenForLastClickedElement() {
		if (!document) return;
		lastClickedListenerCount++;
		if (lastClickedListenerCount === 1) {
			document.addEventListener('pointerdown', onDocumentClick);
		}
		return () => {
			lastClickedListenerCount--;
			if (lastClickedListenerCount === 0) {
				document.removeEventListener('pointerdown', onDocumentClick);
			}
		};
	}
</script>

<script lang="ts">
	import { crossfade, fade, scale } from 'svelte/transition';
	import { quartOut } from 'svelte/easing';
	import { type Snippet } from 'svelte';
	import {
		focusTrap,
		generateID,
		lockBodyScroll,
		ripple,
		type FocusTrapOptions,
	} from '@delightstack/utilities';
	import Button from './Button.svelte';
	import { scrollbar } from './scrollbar.js';
	import { registerOverlay } from './overlay-stack.js';

	let {
		/** Title text displayed as the dialog header */
		title = '',

		/** Determines whether the dialog is open or not */
		open = $bindable(false) as boolean,

		/** Determines whether the dialog can be conventially closed using the escape key or backdrop click. */
		closable = true,

		/** Whether the close icon should be hidden or not */
		disable_close_icon = false,

		/** The ID of the dialog element */
		modal_id = '',

		/** The CSS string width of the modal (when on desktop) */
		width = '',

		/** The CSS string height of the modal (when on desktop) */
		height = '',

		/** The CSS string maximum width of the modal (when on desktop) */
		max_width = 'calc(100vw - 2rem)',

		/** The CSS string maximum height of the modal (when on desktop) */
		max_height = 'calc(100svh - 2rem)',

		/** The CSS color of the veil behind the modal. Defaults to `--modal-backdrop`, then the text color at 20% */
		backdrop_color = '',

		/** The element that the modal will be animated from  when opening */
		transition_target = undefined as HTMLElement | Element | undefined,

		/** The css style string added to the component from the parent */
		style = '',

		/** Specifies a custom class name for the dialog */
		class: class_name = '',

		/** The snippet used to render the modal body */
		children = undefined as undefined | Snippet,

		/** The snippet used to render the header bar */
		header = undefined as undefined | Snippet,

		/** The snippet used to render a child at the start of the header bar. Can't be used if 'header' is supplied */
		header_start = undefined as undefined | Snippet,

		/** The snippet used to render a child at the end of the header bar. Can't be used if 'header' is supplied */
		header_end = undefined as undefined | Snippet,

		/** The snippet used to render the modal footer */
		footer = undefined as undefined | Snippet,

		/** The snippet used to render the modal footer at the start. Can't be used if 'footer' is supplied */
		footer_start = undefined as undefined | Snippet,

		/** The snippet used to render the modal footer at the end. Can't be used if 'footer' is supplied */
		footer_end = undefined as undefined | Snippet,

		/** The function to call when the dialog is closed. If false is returned, the modal will not be closed */
		onclose = undefined as undefined | (() => boolean | undefined | void),

		/** The function to call when the dialog is opened */
		onopen = undefined as undefined | (() => void),

		/** The function to call when the backdrop is clicked */
		onbackdropclick = undefined as undefined | (() => void),

		/**
		 * Where focus goes when the dialog opens: an element, a selector, or a function
		 * returning one (the focus trap's `initialFocus`); `false` leaves focus where it was
		 * until the first Tab. By default an element inside that already has focus, or
		 * one marked `autofocus`, keeps or takes it; otherwise the dialog itself, which
		 * reads its name without raising a phone keyboard. Focus returns to the opener on
		 * close either way.
		 */
		initial_focus = undefined as FocusTrapOptions['initialFocus'],

		/**
		 * Which elements outside the dialog may take focus while it is open (the focus trap's
		 * `allowOutsideFocus`): something a third party draws over the page, such as the bank
		 * confirmation a payment script opens. Everything else hands focus back to the dialog.
		 */
		allow_outside_focus = undefined as FocusTrapOptions['allowOutsideFocus'],

		...rest
	} = $props();

	const titleId = `modal-title-${generateID({ length: 6 })}`;
	const easing = (t: number, factor = 0.5) => quartOut(t) * factor + (1 - factor);
	let _open = $state(open);
	$effect(() => listenForLastClickedElement());
	$effect(() => {
		if (open === _open) return;
		const target = transition_target || lastClickedElement;
		if (target && open) send(target, { key: 'modal' });
		_open = open;
	});

	// Setup the send/receive animation so the modal body can be animated into existence
	const [send, receive] = crossfade({
		duration: 300,
		easing,
		fallback: (node) => {
			const style = getComputedStyle(node);
			const transform = style.transform === 'none' ? '' : style.transform;
			return {
				duration: 300,
				easing,
				css: (t) => `transform: ${transform} translateZ(0px) scale(${t}); opacity: ${t}`,
			};
		},
	});

	/* Reduced motion: no morph out of the trigger and no shrink on close — the
	   dialog simply fades. Read per transition so an OS toggle applies live. */
	const prefersReducedMotion = () =>
		typeof matchMedia !== 'undefined' &&
		matchMedia('(prefers-reduced-motion: reduce)').matches;
	function modalIn(node: HTMLElement, params: { key: string }) {
		return prefersReducedMotion() ? fade(node, { duration: 150 }) : receive(node, params);
	}
	function modalOut(node: HTMLElement) {
		return prefersReducedMotion()
			? fade(node, { duration: 100 })
			: scale(node, { duration: 100, start: 0.75 });
	}

	// Set when close() already notified onclose, so the unmount notification
	// (which covers the parent flipping `open` externally) doesn't fire it twice
	let notified_close = false;
	function close() {
		if (closable && _open) {
			const accepted = onclose?.() ?? true;
			if (accepted) {
				notified_close = true;
				_open = false;
				open = false;
			}
		}
	}
	// The open dialog's place in the overlay stack: with a sheet, palette or another
	// dialog stacked on top, Escape belongs to that one
	let overlay: ReturnType<typeof registerOverlay> | undefined;
	$effect(() => {
		if (!_open) return;
		const entry = registerOverlay();
		overlay = entry;
		return () => {
			entry.release();
			if (overlay === entry) overlay = undefined;
		};
	});

	function handleEscapeKey(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		if (!_open || !overlay?.isTop()) return;
		event.preventDefault();
		close();
	}

	let modal_el = $state<HTMLElement | undefined>(undefined);

	/**
	 * Content that asked for focus keeps it: an element inside that already has focus,
	 * or one marked `autofocus` (Svelte only autofocuses when nothing else is focused,
	 * which isn't the case when a button opened the dialog). Otherwise the dialog itself
	 * (as BottomSheet does), so focus leaves the page behind without raising a phone
	 * keyboard for a first field.
	 */
	function defaultInitialFocus() {
		if (!modal_el) return false;
		const active = document.activeElement;
		if (active instanceof HTMLElement && active !== modal_el && modal_el.contains(active))
			return active;
		return modal_el.querySelector<HTMLElement>('[autofocus]') ?? modal_el;
	}

	function mountModal(node: HTMLElement) {
		if (onopen) onopen();
		return {
			destroy: () => {
				if (_open) return;
				if (onclose && !notified_close) onclose();
				notified_close = false;
			},
		};
	}
</script>

<svelte:window onkeydown={handleEscapeKey} />

{#if _open}
	<div
		class={['modal', class_name].filter(Boolean).join(' ')}
		{style}
		in:modalIn={{ key: 'modal' }}
		out:modalOut
		id={modal_id || undefined}
		role="dialog"
		aria-modal="true"
		aria-labelledby={title ? titleId : undefined}
		bind:this={modal_el}
		{@attach focusTrap({
			escapeDeactivates: false,
			allowOutsideClick: true,
			allowOutsideFocus: (target) => allow_outside_focus?.(target) ?? false,
			returnFocusOnDeactivate: true,
			initialFocus: initial_focus === undefined ? defaultInitialFocus : initial_focus,
		})}
		{@attach () => lockBodyScroll()}
		use:mountModal
		{...rest}>
		<div
			class="body"
			class:has-footer={!!(footer || footer_start || footer_end)}
			style:--_width={width || undefined}
			style:--_height={height || undefined}
			style:--_max-width={max_width || undefined}
			style:--_max-height={max_height || undefined}
			{@attach scrollbar()}>
			{#if (closable && !disable_close_icon) || title || header || header_start || header_end}
				<header
					class:bar={title || header || header_start || header_end}
					class:no-close={!closable || disable_close_icon}>
					{#if closable && !disable_close_icon}
						<div class="close">
							<Button transparent accent icon onclick={close} size="0" aria-label="Close">
								<svg
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									aria-hidden="true">
									<path
										d="M6 6l12 12M18 6L6 18"
										stroke-width="2"
										stroke-linecap="round" />
								</svg>
							</Button>
						</div>
					{/if}
					{#if title}<h2 id={titleId}>{title}</h2>{/if}
					{#if header}
						{@render header()}
					{:else}
						{#if header_start}{@render header_start()}{/if}
						<div class="spacer"></div>
						{#if header_end}{@render header_end()}{/if}
					{/if}
				</header>
			{/if}
			{#if footer || footer_start || footer_end}
				<div class="content">{@render children?.()}</div>
				<footer>
					{#if footer}
						{@render footer()}
					{:else}
						{#if footer_start}{@render footer_start()}{/if}
						<div class="spacer"></div>
						{#if footer_end}{@render footer_end()}{/if}
					{/if}
				</footer>
			{:else}
				{@render children?.()}
			{/if}
		</div>
		<div class="modal-fg"></div>
	</div>
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		class="modal-bg"
		style:--modal-backdrop={backdrop_color || undefined}
		style:cursor={closable ? 'pointer' : ''}
		style:pointer-events={closable ? '' : 'none'}
		role="button"
		tabindex="-1"
		{@attach ripple()}
		onclick={() => {
			if (onbackdropclick) onbackdropclick();
			close();
		}}
		in:fade={{ duration: 250, delay: 50 }}
		out:fade={{ duration: 120 }}>
	</div>
{/if}

<style>
	:global(::view-transition-old(modal-fg)),
	:global(::view-transition-new(modal-fg)) {
		/* Prevent the default animation,
		so both views remain opacity:1 throughout the transition */
		animation: none;
		/* Use normal blending,
		so the new view sits on top and obscures the old view */
		mix-blend-mode: normal;
		/* Make the height the same as the group,
		meaning the view size might not match its aspect-ratio. */
		height: 100%;
		/* Clip any overflow of the view */
		overflow: clip;
	}
	.modal {
		/* panel sits one above the backdrop, which is at --layer-modal */
		--layer: calc(var(--layer-modal) + 1);
		--color-bg: var(--color-surface);
		/* Private tokens: the panel wants a bigger radius/shadow than the shared
		   defaults, but redefining --radius-lg/--shadow-md here would leak into
		   every component rendered inside the modal. The radius is clamped so an
		   over-rounded --radius-2xl can't turn this large panel into a blob — see
		   --radius-cap. Every panel surface (.body/.modal-fg/.close) inherits it. */
		--_radius: min(var(--radius-2xl), var(--radius-cap, 40px));
		--_shadow: var(--shadow-lg);
		display: grid;
		position: fixed;
		/* The modal renders where it is declared, so a host's flow spacing
		   (a prose `> * + *` margin) can land on it; on a fixed, inset-0 box
		   that margin shifts the whole layer and opens a strip of page. */
		margin: 0;
		z-index: var(--layer);
		top: 0;
		left: 0;
		bottom: 0;
		right: 0;
		grid-template-columns: 100%;
		grid-template-rows: 100%;
		width: 100%;
		height: 100%;
		align-content: center;
		justify-content: center;
		pointer-events: none;

		/* No clip here: this box is the whole viewport and the panel never
		   reaches its edges. A squircle clip on it made Chrome raster a
		   viewport-sized mask on every frame of the open animation. */
		@media (min-width: 768px) {
			grid-template-rows: max-content;
			grid-template-columns: max-content;
		}
		/* An alert is a question, not a page: on a phone it stays a small card
		   over the page it is asking about. */
		&:global(.alert-modal) {
			grid-template-rows: max-content;
			grid-template-columns: max-content;
			.body {
				width: var(--_width, auto);
				height: auto;
				max-width: var(--_max-width, none);
				max-height: var(--_max-height, none);
				@media (max-width: 767px) {
					padding: 1.5rem;
				}
			}
			.body,
			.modal-fg {
				border-radius: var(--_radius);
				@supports (corner-shape: squircle) {
					border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
				}
			}
			.modal-fg {
				box-shadow:
					var(--_shadow),
					0 0 0 1px light-dark(transparent, var(--color-border));
				@supports (corner-shape: squircle) {
					corner-shape: squircle;
				}
			}
		}
		/* Focus lands on the dialog itself as it opens; the whole dialog is not a
		   control, so it takes no ring */
		&:focus {
			outline: none;
		}

		header {
			display: flex;
			align-items: center;
			position: absolute;
			bottom: 0;
			left: 0;
			background-color: var(--color-surface, var(--color-bg));
			z-index: 2;
			gap: 0.5rem;
			padding: 0.5rem 0.5rem 0.5rem 0;
			overflow-x: auto;
			@media (max-width: 767px) {
				box-sizing: border-box;
				width: 100%;
				:global(> *) {
					flex-shrink: 0;
				}
				h2 {
					font-size: 1.15rem;
				}
				&.bar {
					/* What .body's bottom padding reserves for it */
					height: calc(4rem + env(safe-area-inset-bottom));
					padding-bottom: calc(0.5rem + env(safe-area-inset-bottom));
				}
			}
			@media (min-width: 768px) {
				&.bar {
					padding: 0;
					position: sticky;
					margin: -1.5rem -1rem 0.5rem -1.25rem;
					/* An action at the end sits as far from the panel's side as from
					   its top: half a rem plus what the bar leaves above a control. */
					margin-inline-end: calc(
						-2rem +
							(4rem - var(--control-font-1, 1rem) * var(--control-height-ratio, 3)) / 2
					);
					height: 4rem;
					top: calc(-2rem - 1px);
					bottom: unset;
					left: unset;
					overflow-x: hidden;
					/* Without a close button the title sits on the edge of the bar;
					   pad it so its distance from the panel's left edge matches its
					   distance from the top. */
					&.no-close {
						padding-inline-start: 1.25rem;
						/*padding-block-start: 0.5rem;*/
						margin-block-start: -1rem;
						/* The bar starts half a rem lower here, so its end does too */
						margin-inline-end: calc(
							-1.5rem +
								(4rem - var(--control-font-1, 1rem) * var(--control-height-ratio, 3)) / 2
						);
					}
				}
			}
			@media (max-width: 767px) {
				&.no-close {
					padding-inline-start: 0.75rem;
				}
			}
			&:not(.bar) {
				background-color: transparent;
				position: sticky;
				left: 0;
				top: -1rem;
				bottom: unset;
				height: 4rem;
				width: 4rem;
				margin: -3rem 0 0 -2rem;
				overflow: hidden;
				@media (min-width: 768px) {
					left: -1rem;
					top: -2rem;
					margin: -2rem 0 0 -2rem;
				}
			}
			.close {
				position: sticky;
				left: 0;
				background-color: var(--color-surface, var(--color-bg));
				border-radius: var(--_radius);
				@supports (corner-shape: squircle) {
					corner-shape: squircle;
					border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
				}
			}
			.spacer {
				flex: 1;
			}
		}
	}
	.body {
		grid-column: 1 / 1;
		grid-row: 1 / 1;
		height: 100%;
		z-index: 1;
		padding: 1rem 0.5rem;
		view-transition-name: modal-body;
		overflow-y: auto;
		overflow-x: hidden;
		overscroll-behavior: contain;
		pointer-events: auto;
		/* No scrollbar-gutter: the overlay scrollbar takes no layout space, and a
		   reserved gutter (Chromium keeps it even with the native bar hidden)
		   left the full-bleed footer ~15px short of each edge and the actions
		   farther from the side than from the bottom. */
		/* A phone gets the whole screen: the size props only shape the desktop
		   panel, so a wide or tall modal never letterboxes or overflows here. */
		@media (max-width: 767px) {
			/* border-box whatever the page's reset, so the padding stays on screen */
			box-sizing: border-box;
			width: 100%;
			/* A phone's usual 16px gutter: at 0.5rem fields and text sat 8px
			   from the glass, tighter than any page behind the modal. */
			padding-inline: 1rem;
			padding-top: max(1rem, env(safe-area-inset-top));
			/* Clears the title bar pinned to the bottom edge */
			padding-bottom: calc(4rem + env(safe-area-inset-bottom));
			/* The actions dock on the title bar, wherever the content ends */
			&.has-footer {
				display: flex;
				flex-direction: column;
			}
		}
		@media (min-width: 768px) {
			width: var(--_width, auto);
			height: var(--_height, 100%);
			max-width: var(--_max-width, none);
			max-height: var(--_max-height, none);
			/* Bottom matches the sides, so the last field sits as far from the
			   bottom edge as from the left and right (the top is the header's) */
			padding: 2rem 2.5rem 2.5rem;
			/* The body is the scroll container, so its own rounded clip is what
			   actually crops the sticky header/footer — without it their square
			   boxes bleed over the panel's curve. */
			border-radius: var(--_radius);
			@supports (corner-shape: squircle) {
				/* a round clip at the doubled radius sits inside the squircle panel;
				   a squircle clip makes Chrome mask every composited child */
				border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
			}
			/* The footer carries its own bottom spacing (and must end flush with
			   the body's content box for sticky positioning to leave it at the
			   bottom edge — a negative margin over padding gets clamped back up,
			   overlapping the content above). */
			&.has-footer {
				padding-bottom: 0;
			}
		}
		/* Corner inset for the styled-native fallback (pre-JS / no overlay) */
		--scrollbar-track-inset: calc(var(--_radius, 10px) / 2);
	}
	/* Only there for the phone layout, where it pushes the footer down */
	.content {
		display: contents;
		@media (max-width: 767px) {
			display: block;
			flex: 1 0 auto;
		}
	}
	footer {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		justify-content: flex-end;
		background-color: var(--color-surface, var(--color-bg));
		border-top: 1px solid var(--color-border, rgb(from var(--color-text) r g b / 0.1));
		/* Full-bleed: negative inline margins cancel the body's padding so the
		   divider spans edge to edge, like the header bar. */
		margin: 1rem -0.5rem 0;
		padding: 0.75rem 1rem;
		@media (max-width: 767px) {
			margin-inline: -1rem;
			position: sticky;
			bottom: 0;
			z-index: 2;
		}
		@media (min-width: 768px) {
			/* The body drops its bottom padding when a footer is present (see
			   .body.has-footer), so the footer ends flush with the modal's
			   bottom edge and sticks there while long content scrolls underneath.
			   Actions sit closer to the edge than body content would (1rem vs the
			   body's 2rem) — a chrome row, not content. */
			position: sticky;
			bottom: 0;
			z-index: 2;
			margin: 1.5rem -2.5rem 0;
			/* Inline padding matches the block padding, so the action buttons sit
			   the same distance from the bottom and side edges. */
			padding: 1.5rem;
		}
	}
	.modal-fg {
		view-transition-name: modal-fg;
		z-index: -1;
		grid-column: 1 / 1;
		grid-row: 1 / 1;
		height: 100%;
		background-color: var(--color-surface, var(--color-bg));
		z-index: -1;
		box-shadow: var(--_shadow);
		@media (min-width: 768px) {
			/* Dark mode has no shadow (it blurs a dark edge); a 1px ring in the
			   border color separates the panel from the page instead. */
			box-shadow:
				var(--_shadow),
				0 0 0 1px light-dark(transparent, var(--color-border));
			border-radius: var(--_radius);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
			}
		}
	}
	.modal-bg {
		--layer: var(--layer-modal);
		position: fixed;
		/* See .modal: no host margin may move the backdrop off the viewport edge */
		margin: 0;
		top: 0;
		bottom: 0;
		right: 0;
		left: 0;
		backdrop-filter: blur(15px);
		z-index: var(--layer);
		&::after {
			content: '';
			background-color: var(--modal-backdrop, oklch(from var(--color-text) l c h / 0.2));
			position: absolute;
			top: 0;
			left: 0;
			right: 0;
			bottom: 0;
		}
	}
</style>

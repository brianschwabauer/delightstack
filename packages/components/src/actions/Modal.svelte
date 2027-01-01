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
	import { crossfade, fade, scale, type TransitionConfig } from 'svelte/transition';
	import { quartOut } from 'svelte/easing';
	import { untrack, type Snippet } from 'svelte';
	import {
		focusTrap,
		generateID,
		lockBodyScroll,
		ripple,
		type FocusTrapOptions,
	} from '@delightstack/utilities';
	import Button from './Button.svelte';
	import { scrollbar } from './scrollbar.js';
	import { watchClose } from './close-watcher.js';
	import { overlayCount, registerOverlay } from './overlay-stack.js';

	let {
		/** Title text displayed as the dialog header */
		title = '',

		/** Determines whether the dialog is open or not */
		open = $bindable(false) as boolean,

		/**
		 * Determines whether the dialog can be conventially closed: the close button, the
		 * Escape key, a backdrop click, Android's Back, or swiping a phone's sheet down.
		 */
		closable = true,

		/** Whether the close icon should be hidden or not */
		disable_close_icon = false,

		/** The ID of the dialog element */
		modal_id = '',

		/** The CSS string width of the modal (when on desktop) */
		width = '',

		/**
		 * The CSS string height of the modal (when on desktop). On a phone it only says
		 * that the dialog wants a height of its own: it always fills the screen, where a
		 * small one without is a bottom sheet as tall as its content.
		 */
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
	/** How many overlays it opened over: its backdrop covers them, and not only the page */
	let depth = $state(open ? overlayCount() : 0);

	/** An alert is a question, not a page: a small centered card at every width */
	const is_card = $derived(class_name.split(' ').includes('alert-modal'));
	/** Under 768px: the width where the dialog takes the phone layout */
	const isPhone = () =>
		typeof matchMedia !== 'undefined' && matchMedia('(max-width: 767px)').matches;
	/** A sheet taller than this much of the screen is a page: it gets all of it */
	const SHEET_MAX = 0.66;
	/** Its content is too tall for a sheet. Stays so until it closes, whatever the content does */
	let is_big = $state(false);
	/** On a phone: a bottom sheet as tall as its content, rather than the whole screen */
	const is_sheet = $derived(!height && !is_card && !is_big);
	/** What `is_big` is about to be, known before the first frame (a transition can't write state) */
	let opens_big = false;
	/** Whether it opens and closes by sliding over the bottom edge */
	const slides = () => is_sheet && !opens_big && isPhone();
	/** A sheet that fills what the keyboard leaves of the screen looks like a full-screen dialog */
	let is_full = $state(false);
	/** How far a finger has pulled the sheet down, in px */
	let swiped = $state(0);
	/** A let-go sheet is on its way back up */
	let springing = $state(false);

	$effect(() => listenForLastClickedElement());
	$effect(() => {
		if (open === _open) return;
		const target = transition_target || lastClickedElement;
		if (open) {
			is_big = opens_big = false;
			depth = overlayCount();
		}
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
	/* A sheet comes up from the bottom edge, where it rests, and goes back there: one that
	   grew out of its trigger crossed the whole screen to do it. */
	function slide(node: HTMLElement, from: number, duration: number): TransitionConfig {
		const body = node.querySelector<HTMLElement>(':scope > .body');
		const height = body?.offsetHeight || window.innerHeight;
		return {
			duration,
			easing: quartOut,
			css: (t) => `translate: 0 ${from + (height - from) * (1 - t)}px`,
		};
	}
	function modalIn(node: HTMLElement, params: { key: string }) {
		const body = node.querySelector<HTMLElement>(':scope > .body');
		opens_big =
			is_sheet &&
			isPhone() &&
			!!body &&
			body.offsetHeight > node.clientHeight * SHEET_MAX;
		if (prefersReducedMotion()) return fade(node, { duration: 150 });
		const grow = receive(node, params);
		if (!slides()) return grow;
		// Takes the trigger that was sent, or the next dialog would grow out of it
		grow();
		return slide(node, 0, 420);
	}
	function modalOut(node: HTMLElement) {
		if (prefersReducedMotion()) return fade(node, { duration: 100 });
		// From where a swipe left it
		return slides()
			? slide(node, swiped, 260)
			: scale(node, { duration: 100, start: 0.75 });
	}
	function backdropOut(node: HTMLElement) {
		return fade(node, { duration: slides() && !prefersReducedMotion() ? 240 : 120 });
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

	// Android's Back closes the dialog instead of leaving the page (see `watchClose`). Not
	// while something is open over it, and not when `onclose` refuses.
	$effect(() => {
		if (!_open || !closable) return;
		return untrack(() =>
			watchClose(() => {
				if (overlay?.isTop()) close();
				return !_open;
			}, 1),
		);
	});

	let modal_el = $state<HTMLElement | undefined>(undefined);
	let body_el = $state<HTMLElement | undefined>(undefined);
	let backdrop_el = $state<HTMLElement | undefined>(undefined);

	/** What the sheet has at its top that the full screen doesn't (the handle), at most, in px */
	const HANDLE_ROOM = 24;

	/**
	 * A sheet follows its content: when that grows or shrinks (a list arrives, an error
	 * shows), the top edge glides to its new height instead of jumping there. One that
	 * outgrows a sheet glides to the top and turns into the full-screen dialog. A screen
	 * that changed size (the keyboard) is followed at once, and doesn't make a small
	 * dialog a big one.
	 */
	$effect(() => {
		if (!modal_el || !body_el || !is_sheet) return;
		const modal = modal_el;
		const body = body_el;
		if (isPhone() && body.offsetHeight > modal.clientHeight * SHEET_MAX) {
			opens_big = is_big = true;
			return;
		}
		let shown_h = body.offsetHeight;
		let screen_h = modal.clientHeight;
		/** The screen without the keyboard */
		let tallest = screen_h;
		let screen_w = modal.clientWidth;
		let gliding: Animation | undefined;
		const fills = (content_h: number) =>
			content_h + (untrack(() => is_full) ? HANDLE_ROOM : 0) >= screen_h - 1;
		is_full = fills(shown_h);

		const observer = new ResizeObserver(() => {
			const resized = modal.clientHeight !== screen_h;
			screen_h = modal.clientHeight;
			// A phone that was turned has another screen
			tallest = modal.clientWidth === screen_w ? Math.max(tallest, screen_h) : screen_h;
			screen_w = modal.clientWidth;
			if (gliding && !resized) return; // its own steps
			gliding?.cancel();
			follow(!resized);
		});
		function follow(glide: boolean) {
			gliding = undefined;
			const from = shown_h;
			shown_h = body.offsetHeight;
			const outgrown = isPhone() && shown_h > tallest * SHEET_MAX;
			if (outgrown && (!glide || prefersReducedMotion())) return void (is_big = true);
			if (outgrown) shown_h = screen_h;
			const will_fill = fills(shown_h);
			if (
				!glide ||
				Math.abs(shown_h - from) < 2 ||
				!isPhone() ||
				prefersReducedMotion()
			) {
				is_full = will_fill;
				return;
			}
			// Square corners only once it is up there
			if (!will_fill) is_full = false;
			gliding = body.animate([{ height: `${from}px` }, { height: `${shown_h}px` }], {
				duration: 300,
				easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
			});
			// The content may have changed again on the way
			gliding.onfinish = () => (outgrown ? (is_big = true) : follow(true));
		}
		observer.observe(body);
		observer.observe(modal);
		return () => {
			observer.disconnect();
			gliding?.cancel();
		};
	});

	/**
	 * iOS (and Android without `interactive-widget=resizes-content`) slides the keyboard
	 * over the page without resizing it, so a dialog at the bottom edge ends up behind it.
	 * Keep the dialog inside what the keyboard leaves visible.
	 */
	let visible = $state<{ top: number; bottom: number } | undefined>();
	$effect(() => {
		const viewport = window.visualViewport;
		if (!_open || !viewport) return;
		const update = () => {
			// The backdrop covers the whole layout viewport
			const layout_h = backdrop_el?.clientHeight ?? 0;
			const covered = layout_h - viewport.height;
			const has_keyboard = isPhone() && covered > 100 && viewport.scale < 1.05;
			const had_keyboard = !!visible;
			visible = has_keyboard
				? {
						top: viewport.offsetTop,
						bottom: Math.max(0, covered - viewport.offsetTop),
					}
				: undefined;
			if (!has_keyboard || had_keyboard) return;
			requestAnimationFrame(() => {
				const field = document.activeElement;
				if (field && body_el?.contains(field)) field.scrollIntoView({ block: 'nearest' });
			});
		};
		untrack(update);
		viewport.addEventListener('resize', update);
		viewport.addEventListener('scroll', update);
		return () => {
			viewport.removeEventListener('resize', update);
			viewport.removeEventListener('scroll', update);
			visible = undefined;
		};
	});

	/* ---- Swiping a sheet closed ---- */

	const SWIPE_THRESHOLD = 4; // px before a touch is a swipe
	const COAST_MS = 250; // a let-go sheet carries on at its speed for this long

	/** Something with its own drag under the finger: a slider, a grip, a signature field */
	function hasOwnDrag(target: Element) {
		for (let el: Element | null = target; el && el !== modal_el; el = el.parentElement) {
			if (el.hasAttribute('data-no-drag') || el.matches('input[type="range"]'))
				return true;
			if (getComputedStyle(el).touchAction === 'none') return true;
		}
		return false;
	}
	/** Whether the finger is on something scrolled down, which it scrolls back up first */
	function isScrolled(target: Element) {
		for (let el: Element | null = target; el && el !== modal_el; el = el.parentElement) {
			if (el.scrollTop <= 0 || el.scrollHeight <= el.clientHeight + 1) continue;
			if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
		}
		return false;
	}

	/* Touch events rather than pointer events: cancelling the first downward move is what
	   keeps the browser from turning it into a scroll */
	$effect(() => {
		const modal = modal_el;
		if (!modal || !is_sheet || !closable) return;
		let start: { x: number; y: number } | undefined;
		let samples: { t: number; y: number }[] = [];
		let swiping = false;
		/** From the title bar at the foot, where there is hardly any screen left to pull over */
		let from_bar = false;

		function onStart(e: TouchEvent) {
			const target = e.target as Element;
			if (e.touches.length !== 1) return onCancel();
			// A dialog opened from inside this one has its own
			if (is_full || !isPhone() || target.closest('.modal') !== modal) return;
			if (hasOwnDrag(target) || isScrolled(target)) return;
			const { clientX: x, clientY: y } = e.touches[0];
			start = { x, y };
			samples = [{ t: e.timeStamp, y }];
			from_bar = !!target.closest('header.bar');
		}
		function onMove(e: TouchEvent) {
			if (!start) return;
			const { clientX, clientY } = e.touches[0];
			const down = clientY - start.y;
			if (!swiping) {
				const across = Math.abs(clientX - start.x);
				if (Math.max(Math.abs(down), across) < SWIPE_THRESHOLD) return;
				// Up or sideways is the browser's: a scroll, a text selection
				if (down <= across || !e.cancelable) return void (start = undefined);
				swiping = true;
				springing = false;
			}
			if (e.cancelable) e.preventDefault();
			samples.push({ t: e.timeStamp, y: clientY });
			while (samples.length > 2 && e.timeStamp - samples[0].t > 80) samples.shift();
			swiped = Math.max(0, down);
		}
		function onEnd(e: TouchEvent) {
			if (!swiping) return void (start = undefined);
			// The finger lifts over a button: that is no tap
			if (e.cancelable) e.preventDefault();
			const first = samples[0];
			const last = samples[samples.length - 1];
			const still = e.timeStamp - last.t > 100 || last.t <= first.t;
			const speed = still ? 0 : (last.y - first.y) / (last.t - first.t);
			const far_enough = from_bar
				? 24
				: Math.max(80, Math.min(220, (body_el?.offsetHeight ?? 0) * 0.4));
			if (swiped + speed * COAST_MS > far_enough) close();
			onCancel();
		}
		/** Ends the swipe. A sheet that stays open (`onclose` may refuse) goes back up. */
		function onCancel() {
			start = undefined;
			if (swiping && _open && swiped) {
				springing = true;
				swiped = 0;
			}
			swiping = false;
		}

		modal.addEventListener('touchstart', onStart, { passive: true });
		modal.addEventListener('touchmove', onMove, { passive: false });
		modal.addEventListener('touchend', onEnd, { passive: false });
		modal.addEventListener('touchcancel', onCancel);
		return () => {
			modal.removeEventListener('touchstart', onStart);
			modal.removeEventListener('touchmove', onMove);
			modal.removeEventListener('touchend', onEnd);
			modal.removeEventListener('touchcancel', onCancel);
		};
	});
	const backdrop_opacity = $derived(
		swiped ? Math.max(0, 1 - swiped / (body_el?.offsetHeight || 1)) : undefined,
	);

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

	function mountModal(_node: HTMLElement) {
		swiped = 0;
		springing = false;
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
		class:sheet={is_sheet}
		class:full={is_sheet && is_full}
		class:springing
		{style}
		style:--_depth={depth || undefined}
		style:translate={swiped ? `0 ${swiped}px` : undefined}
		style:top={visible ? `${visible.top}px` : undefined}
		style:bottom={visible ? `${visible.bottom}px` : undefined}
		ontransitionend={(e) => {
			if (e.target === modal_el) springing = false;
		}}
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
			bind:this={body_el}
			class="body"
			class:has-footer={!!(footer || footer_start || footer_end)}
			class:has-bar={!!(title || header || header_start || header_end)}
			style:--_width={width || undefined}
			style:--_height={height || undefined}
			style:--_max-width={max_width || undefined}
			style:--_max-height={max_height || undefined}
			{@attach scrollbar()}>
			{#if is_sheet && closable}
				<div class="handle" aria-hidden="true"></div>
			{/if}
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
		bind:this={backdrop_el}
		class="modal-bg"
		style:--_depth={depth || undefined}
		style:opacity={backdrop_opacity}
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
		out:backdropOut>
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
		z-index: calc(var(--layer) + 2 * var(--_depth, 0));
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

		@media (max-width: 767px) {
			/* Not 100%, so a phone keyboard can shrink it by its insets */
			height: auto;
			/* As tall as its content, up to the whole screen, on the bottom edge. The
			   title bar is pinned to this box, so it stays at the foot either way. */
			&.sheet {
				grid-template-rows: minmax(0, max-content);
				align-content: end;
			}
			&.springing {
				transition: translate 320ms cubic-bezier(0.22, 1, 0.36, 1);
			}
		}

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
					/* A long title on its own ends in an ellipsis; beside actions the
					   bar scrolls sideways */
					max-width: calc(100% - 4rem);
					overflow: hidden;
					text-overflow: ellipsis;
					white-space: nowrap;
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
				/* In line with the content above it */
				&.no-close {
					padding-inline-start: 1rem;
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
			/* ...and so does a field that takes focus, with the footer if there is one */
			scroll-padding-bottom: calc(4.5rem + env(safe-area-inset-bottom));
			&.has-footer {
				scroll-padding-bottom: calc(9rem + env(safe-area-inset-bottom));
			}
			/* `:where`, so an app that gives the body a height of its own keeps it */
			:where(.modal.sheet) > & {
				height: auto;
				max-height: 100%;
			}
			/* Short of the whole screen it is a sheet: rounded like BottomSheet, with its
			   handle in the padding */
			:where(.modal.sheet:not(.full)) > &:not(.has-bar) {
				padding-bottom: calc(1rem + env(safe-area-inset-bottom));
			}
			.modal.sheet:not(.full) > & {
				padding-top: 1.5rem;
				border-radius: var(--_radius) var(--_radius) 0 0;
				@supports (corner-shape: squircle) {
					border-radius: calc(var(--_radius) * var(--squircle-ratio, 2))
						calc(var(--_radius) * var(--squircle-ratio, 2)) 0 0;
				}
			}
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
	.handle {
		display: none;
		@media (max-width: 767px) {
			.modal.sheet:not(.full) & {
				display: flex;
				justify-content: center;
				align-items: center;
				height: 1.5rem;
				margin: -1.5rem 0 0.5rem;
				flex-shrink: 0;
				&::before {
					content: '';
					width: 40px;
					height: 5px;
					border-radius: var(--radius-full, 9999px);
					background-color: color-mix(in oklch, transparent, var(--color-text, #888) 38%);
				}
			}
		}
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
			/* One action fills the line and two share it. A label too long for its half
			   takes a line of its own. */
			flex-wrap: wrap;
			> .spacer {
				display: none;
			}
			> :global(.button:not(.icon)) {
				flex: 1 1 calc(50% - 0.25rem);
				max-width: none;
			}
			> :global(.button:not(.icon) > :is(button, a)) {
				width: 100%;
				max-width: none;
			}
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
		@media (max-width: 767px) {
			/* Full-screen content can end up to HANDLE_ROOM short of the top */
			.modal.sheet.full > & {
				height: auto;
				margin-top: -24px;
			}
			.modal.sheet:not(.full) > & {
				box-shadow:
					var(--_shadow),
					0 0 0 1px light-dark(transparent, var(--color-border));
				border-radius: var(--_radius) var(--_radius) 0 0;
				@supports (corner-shape: squircle) {
					corner-shape: squircle;
					border-radius: calc(var(--_radius) * var(--squircle-ratio, 2))
						calc(var(--_radius) * var(--squircle-ratio, 2)) 0 0;
				}
			}
		}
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
		z-index: calc(var(--layer) + 2 * var(--_depth, 0));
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

<script lang="ts" module>
	/**
	 * Set by the first Button effect to run in the browser. Until then the app
	 * is hydrating server HTML, where a Button stays disabled until it mounts
	 * so a click can't land before its handler is attached. A Button created
	 * after that (client-side navigation, a modal opening) already has its
	 * handlers, so it starts out enabled. Otherwise it renders disabled for a
	 * frame and fades out of the disabled colours on the background transition,
	 * which reads as a flash. Effects never run during SSR, so the server never
	 * sets this.
	 */
	let hydrated = false;
</script>

<script lang="ts">
	import { ripple, tooltip } from '@delightstack/utilities';
	import { getContext, type Snippet } from 'svelte';
	import { fade, type TransitionConfig } from 'svelte/transition';
	import { backOut, quartOut } from 'svelte/easing';
	import type { PopoverPlacement, PopoverStrategy } from './Popover.svelte';
	import Progress from '../feedback/Progress.svelte';
	import type { ButtonGroupContext } from './ButtonGroup.svelte';

	const groupContext = getContext<ButtonGroupContext | undefined>('button-group');

	// When a Button with `type="submit"` lives inside a <Form>, auto-wire its
	// loading and disabled state to the form's submission lifecycle. Callers
	// can still override by passing explicit `loading` or `disabled`.
	type _FormSubmitContext = { is_submitting: boolean; disabled: boolean };
	const formContext = getContext<_FormSubmitContext | undefined>('form');

	const propId = $props.id();
	let {
		/** The size of the button - referencing the font size options in css vars*/
		size = undefined as
			| undefined
			| '0000'
			| '000'
			| '00'
			| '0'
			| '1'
			| '2'
			| '3'
			| '4'
			| '5'
			| '6',

		/** Whether the button is an icon button only */
		icon = false,

		/** Whether the button is a pill shape (rounded corners) */
		pill = false,

		/** Whether the button has a transparent background */
		transparent = false,

		/** Whether the button has a semi-transparent background (takes on some of the color of the text color) */
		translucent = false,

		/** Whether the button has an outline style (transparent background with border) */
		outline = false,

		/**
		 * Whether the button is part of a group of buttons.
		 * If so, the border radius will be removed on the sides that touch other buttons
		 * and the borders/margins will be merged
		 */
		grouped = false,

		/**
		 * Whether the will be styled to indicator an error (or danger).
		 * If 'transparent', this makes the text red instead of the background
		 * If not 'transparent', this makes the background red
		 */
		error = false,

		/**
		 * Whether the will be styled to indicator sucess
		 * If 'transparent', this makes the text green instead of the background
		 * If not 'transparent', this makes the background green
		 */
		success = false,

		/**
		 * Styles the button as a warning (amber). Filled warning buttons use dark
		 * ink; transparent/translucent/outline ones use amber text.
		 */
		warning = false,

		/** Whether the button is an 'overlay' - blurs & darkens the background */
		overlay = false,

		/**
		 * Whether the background color should be the accent/primary/brand color.
		 * If 'transparent' is also true, this will change the color of the text instead
		 */
		accent = false,

		/** Whether the button should be smaller (with less padding) */
		dense = false,

		/** Whether the button should be larger (with more padding) */
		comfortable = false,

		/** Whether the button should take up the full width of its container */
		full_width = false,

		/** Whether the button should take up the full height of its container */
		full_height = false,

		/** Whether a long label goes onto more lines where there isn't room for it, instead of running past it */
		wrap = false,

		/** Whether there should not be a ripple animation on click */
		disable_ripple = false,

		/** The url to link to (turns the button into an anchor tag) */
		href = undefined as string | undefined,

		/** The target of the link (only used if href is provided) */
		target = undefined as '_self' | '_blank' | '_parent' | '_top' | undefined,

		/** The button type (ignored when `href` is set). @default 'button' */
		type = 'button' as 'button' | 'submit' | 'reset',

		/** The tooltip message to show on hover */
		tooltip: tooltip_message = '',

		/** Whether the button is disabled */
		disabled = false,

		/** Whether the button is on, as a toggle button. Giving it (true or false) sets `aria-pressed`. */
		active = undefined as boolean | undefined,

		/** Inside a ButtonGroup with `bind:value`, the option this button selects.
		 *  Also forwarded as the native button `value`. */
		value = undefined as string | number | undefined,

		/**
		 * Whether a loading spinner should appear before the button text.
		 * Leave undefined to let a promise-returning `onclick` drive it
		 * automatically (see `onclick`).
		 */
		loading = undefined as boolean | undefined,

		/**
		 * For the manual `loading` path only: when `loading` goes true -> false
		 * and this is true, a success checkmark briefly animates in to confirm the
		 * action, then animates away. (The promise-aware `onclick` path shows this
		 * checkmark automatically on resolve, so this prop isn't needed there.)
		 */
		loading_success = false,

		/**
		 * The text to show in a badge hovering over the top right corner of the button
		 * If "true", then a small dot will appear instead of a box with text
		 */
		badge = undefined as string | undefined | boolean,

		/** The content to show in a dropdown menu when the button is clicked */
		menu = undefined as undefined | Snippet<[{ close: () => void }]>,

		/** Whether the button should have a chevron icon next to it (useful when used with the 'menu' optionk) */
		show_chevron = false,

		/** The content shown in a dropdown menu when the secondary dropdown button is clicked */
		dropdown = undefined as undefined | Snippet<[{ close: () => void }]>,

		/** The content shown when the button is in the loading state */
		loading_content = undefined as undefined | Snippet<[{ close: () => void }]>,

		/** Whether the dropdown menu should be disabled (and the secondary downdown button hidden) */
		disable_dropdown = false,

		/** The accessible name of the split button's chevron (when `dropdown` is set) */
		dropdown_label = 'Toggle dropdown',

		/** Whether the dropdown menu should close when the user clicks a button like element inside of it */
		popover_close_on_inside_click = false,

		/** The placement of the popover (used when either "menu" or "dropdown" is provided).
		 * By default under the button, lined up with whichever edge leaves it more room */
		popover_placement = undefined as PopoverPlacement | undefined,

		/** The CSS position of the popover (used when either "menu" or "dropdown" is provided) */
		popover_strategy = 'fixed' as PopoverStrategy,

		/** Whether the intial focus should not be set automatically when opening the popover */
		popover_disable_initial_focus = false,

		/** The content shown in the button element */
		children = undefined as
			| undefined
			| Snippet<[{ isLoading: boolean; isLoadingSuccess: boolean }]>,

		/** The ID of the element. @defaults to a random ID */
		id = propId,

		/** A reference to the button element */
		button_element = $bindable() as HTMLElement | undefined,

		/** Specifies a custom class name for the container element */
		class: class_name = '',

		/** The css style string added to the component from the parent */
		style = '',

		/**
		 * The function to call when the button is clicked.
		 * If it returns a promise, the button manages its own loading feedback:
		 * - A spinner appears only if the promise is still pending after ~100ms
		 *   (faster resolves are treated as instant — no spinner flash).
		 * - Once shown, the spinner stays for at least ~400ms so it can't blink away.
		 * - On resolve, a brief success checkmark confirms the action; on reject,
		 *   no checkmark is shown. Resolving to `false` means nothing was done (a
		 *   dialog the user cancelled, a check that failed): no checkmark either.
		 */
		onclick = undefined as
			| undefined
			| ((e: MouseEvent) => void)
			| ((e: MouseEvent) => Promise<unknown>),

		...rest
	} = $props();

	// Merge ButtonGroup context with local props (local props take precedence when explicitly set)
	const resolvedSize = $derived(size ?? groupContext?.size);
	// Segmented ButtonGroup: this button is one option of the group's value.
	const isOption = $derived(!!groupContext?.selectable && value !== undefined);
	const isSelected = $derived(isOption && groupContext?.value === value);
	const resolvedTransparent = $derived(
		isOption ? !isSelected : transparent || groupContext?.transparent || false,
	);
	// A segmented group with `translucent` gives its selected option the quiet
	// translucent chip instead of the solid fill.
	const resolvedTranslucent = $derived(
		isOption
			? isSelected && !!groupContext?.translucent
			: translucent || groupContext?.translucent || false,
	);
	const resolvedOutline = $derived(
		!isOption && (outline || groupContext?.outline || false),
	);
	const resolvedAccent = $derived(accent || groupContext?.accent || false);
	const resolvedError = $derived(error || groupContext?.error || false);
	const resolvedSuccess = $derived(success || groupContext?.success || false);
	// A submit button inside a <Form> inherits the form's submitting/disabled
	// state unless the caller explicitly set `loading` / `disabled`.
	const isFormSubmit = $derived(type === 'submit' && !!formContext);
	const resolvedDisabled = $derived(
		disabled ||
			groupContext?.disabled ||
			(isFormSubmit && formContext!.disabled) ||
			false,
	);
	const resolvedGrouped = $derived(grouped || !!groupContext);

	/**
	 * The fonts that aren't the type scale's. A size a field also comes in takes the
	 * field's font, so the two are one height side by side and shrink together in a
	 * compact page. The two smallest have no token.
	 */
	const SIZE_FONTS: Partial<Record<NonNullable<typeof size>, string>> = {
		'0000': '0.625rem',
		'000': '0.6875rem',
		'0': 'var(--control-font-0, 0.875rem)',
		'1': 'var(--control-font-1, 1rem)',
		'2': 'var(--control-font-2, 1.125rem)',
		'3': 'var(--control-font-3, 1.25rem)',
	};

	/**
	 * The wrapper's inline style: the app's `style`, then a `size`'s font. Joined
	 * as one string rather than a `style:font-size` directive, which strips the
	 * property from `style` even while it is null, so an unsized button dropped an
	 * app's own font-size.
	 */
	const wrapper_style = $derived.by(() => {
		if (resolvedSize === undefined) return style;
		const font = SIZE_FONTS[resolvedSize] ?? `var(--font-size-${resolvedSize})`;
		return [style, `font-size: ${font}`].filter(Boolean).join('; ');
	});

	let dropdownActive = $state(false);

	/* Popover loads only for a Button with a menu or dropdown: most Buttons
	   never open one, and it is about a fifth of Button's size. */
	let Popover = $state<typeof import('./Popover.svelte').default>();
	$effect(() => {
		if (Popover || !(menu || (dropdown && !disable_dropdown))) return;
		import('./Popover.svelte').then((module) => (Popover = module.default));
	});
	let dropdownTrigger = $state(undefined as undefined | HTMLElement);
	let menuActive = $state(false);
	let mounted = $state(hydrated);
	$effect(() => {
		mounted = true;
		hydrated = true;
	});

	/* Promise-aware loading timing.
	   - SHOW_DELAY: a promise that settles faster than this never gets a
	     spinner — the action reads as "instant".
	   - MIN_VISIBLE: once the spinner *is* shown it stays at least this long, so
	     it can't flash on then immediately off.
	   - SPINNER_OUT: how long the spinner takes to collapse away. Kept in sync
	     with loadingTransition's "out" duration so the success check can slot in
	     right after the spinner clears.
	   - CHECK_HOLD: how long the success checkmark lingers before easing out. */
	const SHOW_DELAY = 100;
	const MIN_VISIBLE = 400;
	const SPINNER_OUT = 150;
	const CHECK_HOLD = 1000;

	let inFlight = $state(false); // a returned promise is running (covers the pre-spinner window)
	let spinnerVisible = $state(false); // the spinner is actually rendered
	let checkVisible = $state(false); // the success checkmark is rendered

	let showTimer: ReturnType<typeof setTimeout> | undefined;
	let hideTimer: ReturnType<typeof setTimeout> | undefined;
	let checkTimer: ReturnType<typeof setTimeout> | undefined;
	let spinnerShownAt = 0;

	function clearTimers() {
		clearTimeout(showTimer);
		clearTimeout(hideTimer);
		clearTimeout(checkTimer);
		showTimer = hideTimer = checkTimer = undefined;
	}
	$effect(() => clearTimers); // tear down pending timers on destroy

	// `loading` prop wins if provided; otherwise a submit button tracks the
	// surrounding form's is_submitting flag.
	const externalLoading = $derived(
		loading ?? (isFormSubmit ? formContext!.is_submitting : undefined),
	);
	// "Busy" for a11y/styling: an external loading flag, or a returned promise
	// that's in flight (including the brief pre-spinner window and the spinner's
	// minimum-visible tail). `showSpinner` is what actually renders the spinner —
	// it excludes the pre-spinner window so a sub-SHOW_DELAY promise never flashes
	// one. `isLoadingSuccess` reflects the post-success checkmark.
	const isLoading = $derived(!!externalLoading || inFlight);
	const showSpinner = $derived(!!externalLoading || spinnerVisible);
	const isLoadingSuccess = $derived(checkVisible);

	// Manual loading path: when the caller drives `loading` true -> false and has
	// opted in with `loading_success`, play the same confirming checkmark the
	// promise path shows on success. Runs in `$effect.pre` so `checkVisible` is set
	// in the same flush `loading` clears in — otherwise the icon slot would render
	// one empty frame (spinner gone, check not yet set) and flash closed/open.
	let wasExternalLoading = false;
	$effect.pre(() => {
		const now = !!externalLoading;
		if (wasExternalLoading && !now && loading_success && !inFlight) flashCheck();
		wasExternalLoading = now;
	});

	// The icon slot (the common parent of the spinner and the success check)
	// grows/collapses with this width+opacity transition. Because it wraps both,
	// the slot only animates open when one of them first appears and only
	// collapses once both are gone — the spinner -> check handoff happens inside a
	// stable, already-open slot (see `checkIn` for the check's own entrance).
	//
	// The slot's resting layout includes negative margins (they tuck the spinner
	// in close to the label/edge) and the button's flex gap. Animating width
	// alone would leave those at full strength, so at t=0 the slot's total
	// layout contribution would be *negative* — the label gets pulled past its
	// resting position and then snaps back the moment the node is removed. So
	// the margins ride `t` too, with the gap folded into margin-right's final
	// frame, making the total contribution hit exactly 0 at t=0: no snap on
	// insert or removal.
	function loadingTransition(
		node: HTMLElement,
		params?: { direction?: 'in' | 'out' },
	): () => TransitionConfig {
		return () => {
			const style = getComputedStyle(node);
			const width = parseFloat(style.width);
			const marginLeft = parseFloat(style.marginLeft) || 0;
			const marginRight = parseFloat(style.marginRight) || 0;
			const gap = node.parentElement
				? parseFloat(getComputedStyle(node.parentElement).columnGap) || 0
				: 0;
			const out = params?.direction === 'out';
			return {
				duration: out ? SPINNER_OUT : 320,
				easing: out ? quartOut : backOut,
				css: (t: number) =>
					`width: ${t * width}px; ` +
					`margin-left: ${t * marginLeft}px; ` +
					`margin-right: ${t * marginRight - (1 - t) * gap}px; ` +
					`opacity: ${t};`,
			};
		};
	}

	// The checkmark's own entrance: a spring-scaled pop that simultaneously draws
	// its stroke on (the dash offset rides `t`, so the tick paints itself in).
	// Driving the draw from the transition — rather than a CSS @keyframes — keeps
	// it reliable regardless of scoping. prefers-reduced-motion collapses it to a
	// plain appear.
	function checkIn(_node: Element): TransitionConfig {
		const reduce =
			typeof matchMedia !== 'undefined' &&
			matchMedia('(prefers-reduced-motion: reduce)').matches;
		return {
			duration: reduce ? 0 : 440,
			easing: backOut,
			css: (t: number) =>
				`transform: scale(${0.3 + 0.7 * t}); opacity: ${Math.min(1, t * 2)}; --check-draw: ${24 * (1 - t)};`,
		};
	}

	// Pop the confirming checkmark, then retire it after CHECK_HOLD. spinnerVisible
	// is cleared in the same tick by the caller, so the parent slot stays open and
	// the spinner crossfades into the check rather than the slot reopening.
	function flashCheck() {
		clearTimeout(checkTimer);
		checkVisible = true;
		checkTimer = setTimeout(() => (checkVisible = false), CHECK_HOLD);
	}

	function handleClick(e: MouseEvent) {
		// A disabled link and a busy button stay focusable (aria-disabled, not the
		// disabled attribute), so activation is blocked here instead
		if ((href && resolvedDisabled) || inFlight || externalLoading) {
			e.preventDefault();
			return;
		}
		if (isOption && value !== undefined) groupContext?.select(value);
		// A click before Popover has loaded: open the menu here, and Popover
		// opens with it once it mounts
		if (menu && !Popover) menuActive = !menuActive;
		if (!onclick) return;
		const maybePromise = onclick(e);
		if (!(maybePromise instanceof Promise)) return;

		// A fresh action supersedes any checkmark still lingering from the last one.
		clearTimers();
		checkVisible = false;

		inFlight = true;
		// Hold off on the spinner — if the promise settles within SHOW_DELAY the
		// action was effectively instant and never needs one.
		showTimer = setTimeout(() => {
			showTimer = undefined;
			spinnerVisible = true;
			spinnerShownAt = performance.now();
		}, SHOW_DELAY);

		maybePromise.then(
			(result: unknown) => settle(result !== false),
			() => settle(false),
		);
	}

	function settle(success: boolean) {
		// Settled before the spinner ever appeared -> treat as instant: no
		// spinner, no checkmark, just release.
		if (showTimer) {
			clearTimeout(showTimer);
			showTimer = undefined;
			inFlight = false;
			return;
		}
		// The spinner is up; keep it for the rest of its minimum-visible window so
		// it doesn't blink away the instant the promise resolves (which otherwise
		// reads as a glitch when the page updates a beat later).
		const remaining = Math.max(0, MIN_VISIBLE - (performance.now() - spinnerShownAt));
		clearTimeout(hideTimer);
		hideTimer = setTimeout(() => {
			spinnerVisible = false;
			inFlight = false;
			// On success, let the spinner collapse, then pop a brief checkmark.
			if (success) flashCheck();
		}, remaining);
	}

	/** Something this button opened is showing: its own `menu` or `dropdown`, or
	 *  a separate popover the consumer marks with `aria-expanded`. The tooltip
	 *  steps aside so it doesn't sit over what opened. */
	const expanded = $derived(
		menuActive ||
			dropdownActive ||
			rest['aria-expanded'] === true ||
			rest['aria-expanded'] === 'true',
	);

	/** Without a `popover_placement` a menu lines up with the edge of the button that
	 *  leaves it the most room: the start on the left half of the window, the end on
	 *  the right half. Worked out as it opens and kept as it closes: back to a default
	 *  side then, the menu would jump there before its closing animation. */
	let menu_side: PopoverPlacement = 'bottom-end';
	const menu_placement = $derived.by((): PopoverPlacement => {
		if (popover_placement) return popover_placement;
		const trigger = dropdownActive ? dropdownTrigger : menuActive ? button_element : null;
		if (trigger) {
			const { left, width } = trigger.getBoundingClientRect();
			menu_side =
				left + width / 2 < window.innerWidth / 2 ? 'bottom-start' : 'bottom-end';
		}
		return menu_side;
	});

	function closeMenu() {
		if (menuActive) menuActive = false;
		if (dropdownActive) dropdownActive = false;
	}
</script>

<div
	{id}
	class={['button', class_name].filter(Boolean).join(' ')}
	class:has-dropdown-trigger={dropdown && !disable_dropdown}
	class:icon
	class:pill
	class:dense
	class:comfortable
	class:grouped={resolvedGrouped}
	class:group-h={resolvedGrouped &&
		groupContext?.attached &&
		groupContext?.orientation === 'horizontal'}
	class:group-v={resolvedGrouped &&
		groupContext?.attached &&
		groupContext?.orientation === 'vertical'}
	class:full-width={full_width}
	class:full-height={full_height}
	class:wrap
	class:overlay
	class:transparent={resolvedTransparent}
	class:translucent={resolvedTranslucent}
	class:outline={resolvedOutline}
	class:success={resolvedSuccess}
	class:warning
	class:accent={resolvedAccent}
	class:active
	class:option={isOption}
	class:error={resolvedError}
	class:is-loading={isLoading}
	class:mounting={!mounted && !resolvedDisabled}
	style={wrapper_style}
	{@attach tooltip(expanded ? '' : tooltip_message)}>
	{#if badge}
		<div class="badge" class:dot={badge === true}>
			{#if badge !== true}{badge}{/if}
		</div>
	{/if}
	<svelte:element
		this={href ? 'a' : 'button'}
		type={href ? null : type}
		role={href ? (resolvedDisabled ? 'link' : null) : 'button'}
		tabindex={resolvedDisabled || isLoading || (!mounted && !href) ? -1 : 0}
		aria-label={icon && tooltip_message ? tooltip_message : null}
		{...rest}
		{target}
		href={resolvedDisabled ? null : href}
		data-sveltekit-noscroll={href?.startsWith('?') ? true : null}
		data-sveltekit-keepfocus={href?.startsWith('?') ? true : null}
		{@attach ripple({
			enabled: !disable_ripple && !resolvedDisabled && !isLoading,
			zIndex: 1,
		})}
		disabled={href ? null : resolvedDisabled || !mounted}
		aria-disabled={(href && resolvedDisabled) || (inFlight && !resolvedDisabled)
			? 'true'
			: null}
		aria-busy={isLoading ? 'true' : null}
		aria-pressed={isOption ? isSelected : (rest['aria-pressed'] ?? active ?? null)}
		{value}
		aria-haspopup={menu ? true : (rest['aria-haspopup'] ?? null)}
		aria-expanded={menu ? menuActive : (rest['aria-expanded'] ?? null)}
		bind:this={button_element}
		onclick={handleClick}>
		<!-- The transition divs must sit DIRECTLY inside the {#if} that toggles
		     with the loading state: transitions are local by default, so nesting
		     them one block deeper (e.g. an inner {#if icon}) means they never
		     play when this block mounts/unmounts. -->
		{#if icon && (showSpinner || checkVisible)}
			<!-- Icon mode has no label to sit beside, so the feedback can't use
			     the width-growing slot. Instead it overlays the square button
			     while the icon itself scales away beneath it (see &.icon CSS). -->
			<div class="loading-icon" transition:fade={{ duration: 150 }}>
				{@render loadingLayers()}
			</div>
		{:else if !icon && (showSpinner || checkVisible)}
			<div
				class="loading-icon"
				in:loadingTransition={{ direction: 'in' }}
				out:loadingTransition={{ direction: 'out' }}>
				{@render loadingLayers()}
			</div>
		{/if}
		{#if children}{@render children({ isLoading, isLoadingSuccess })}{/if}
		{#if show_chevron && menu}
			<!-- viewBox cropped to the glyph's width, so the box IS the visible
			     chevron and the end padding below can be measured against it. -->
			<svg
				viewBox="6 6 12 12"
				fill="currentColor"
				style="pointer-events:none;"
				class="chevron menu-chevron {menuActive ? 'active' : ''}"
				aria-hidden="true">
				<path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
			</svg>
		{/if}
	</svelte:element>
	{#if dropdown && !disable_dropdown}
		<button
			class="dropdown-trigger"
			type="button"
			aria-haspopup="true"
			aria-expanded={dropdownActive}
			aria-label={dropdown_label}
			title="Open for more actions"
			disabled={resolvedDisabled || !mounted}
			onclick={() => {
				if (!Popover) dropdownActive = !dropdownActive;
			}}
			{@attach ripple({
				enabled: !disable_ripple && !resolvedDisabled && !isLoading,
				zIndex: 1,
			})}
			bind:this={dropdownTrigger}>
			<svg
				viewBox="0 0 24 24"
				fill="currentColor"
				style="pointer-events:none"
				class="chevron {dropdownActive ? 'active' : ''}"
				aria-hidden="true">
				<path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
			</svg>
		</button>
	{/if}
</div>
{#if menu && Popover}
	<Popover
		ref_element={button_element}
		bind:opened={menuActive}
		open_on_click
		arrow={false}
		strategy={popover_strategy}
		close_on_inside_click={popover_close_on_inside_click}
		disable_initial_focus={popover_disable_initial_focus}
		placement={menu_placement}
		radius="calc(var(--radius-lg, 10px) * 1.5)">
		{@render menu({ close: closeMenu })}
	</Popover>
{/if}
{#if dropdown && !disable_dropdown && Popover}
	<Popover
		ref_element={dropdownTrigger}
		bind:opened={dropdownActive}
		open_on_click
		arrow={false}
		strategy={popover_strategy}
		close_on_inside_click={popover_close_on_inside_click}
		disable_initial_focus={popover_disable_initial_focus}
		placement={menu_placement}
		radius="calc(var(--radius-lg, 10px) * 1.5)">
		{@render dropdown({ close: closeMenu })}
	</Popover>
{/if}

{#snippet loadingLayers()}
	{#if showSpinner}
		<div class="icon-layer" out:fade={{ duration: 120 }}>
			<Progress size="00" color="currentColor" />
		</div>
	{:else}
		<div class="icon-layer check-layer" in:checkIn>
			<svg
				class="check"
				viewBox="2 2 20 20"
				fill="none"
				stroke="currentColor"
				stroke-width="3"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true">
				<path d="M5 12.5l4.5 4.5L19 7" />
			</svg>
		</div>
	{/if}
{/snippet}

<style>
	.button {
		--_radius: var(--action-radius, var(--radius-lg));
		/* Squircle (superellipse) corners where supported. corner-shape can't form a
		   pill, so .pill and the icon-circle opt back out (round + no doubling) below.
		   corner-shape and the radius doubling are applied per surface inside @supports,
		   so unsupported browsers keep the plain radius. */
		--_corner-shape: squircle;
		--_corner-scale: var(--squircle-ratio, 2);
		--easing: var(--ease-spring);
		/* Default font for an unsized button. Combined with the shared control
		   height below, a bare <Button> matches a default Input/Select height in
		   a row. An explicit `size` (inline font-size) or an in-field font
		   override (e.g. .input-icon-btn) wins over this. */
		font-size: var(--control-font-1, 1rem);
		/* Medium weight: a 400 label reads thin on a solid fill and gives the
		   action no more weight than the body text around it. */
		font-weight: var(--button-font-weight, var(--font-weight-medium, 500));
		display: inline-flex;
		justify-content: center;
		position: relative;
		width: fit-content;
		/* A squeezed flex parent must shrink the button's padding-box, never
		   fold its label onto two lines. */
		white-space: nowrap;
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: var(--_corner-shape);
			border-radius: calc(var(--_radius) * var(--_corner-scale));
		}

		&.pill {
			--_radius: var(--radius-full);
			--_corner-shape: round;
			--_corner-scale: 1;
		}

		&:not(.transparent):not(.translucent) {
			--color-bg: var(--color-action);
			--color-bg-disabled: var(--color-action-disabled);
			--color-bg-active: var(--color-action-active);
			--color-text: var(--color-action-text);
			--color-text-disabled: var(--color-action-text-disabled);
			--color-text-active: var(--color-action-text-active);
			--color-border: var(--button-border);
			--color-border-disabled: var(--button-border-disabled);
			--color-border-active: var(--button-border-active);
		}
		&.accent:not(.transparent):not(.translucent) {
			--color-bg: var(--color-accent);
			--color-bg-disabled: var(--color-accent-disabled);
			--color-bg-active: var(--color-accent-active);
			--color-text: var(--color-accent-text);
			--color-text-active: var(--color-accent-text-active);
			--color-text-disabled: var(--color-accent-text-disabled);
		}
		&.error:not(.transparent):not(.translucent) {
			--color-bg: var(--color-error);
			--color-bg-disabled: var(--color-error-disabled);
			--color-bg-active: var(--color-error-active);
			--color-text: var(--color-error-text);
			--color-text-active: var(--color-error-text-active);
			--color-text-disabled: var(--color-error-text-disabled);
		}
		&.success:not(.transparent):not(.translucent) {
			--color-bg: var(--color-success);
			--color-bg-disabled: var(--color-success-disabled);
			--color-bg-active: var(--color-success-active);
			--color-text: var(--color-success-text);
			--color-text-active: var(--color-success-text-active);
			--color-text-disabled: var(--color-success-text-disabled);
		}
		&.warning:not(.transparent):not(.translucent) {
			--color-bg: var(--color-warning);
			--color-bg-disabled: var(--color-warning-disabled);
			--color-bg-active: var(--color-warning-active);
			--color-text: var(--color-warning-text);
			--color-text-active: var(--color-warning-text-active);
			--color-text-disabled: var(--color-warning-text-disabled);
		}

		/* Disabled labels on outline, transparent and translucent buttons: the
		   button's own hue drained to low chroma, at a lightness that keeps 3:1
		   against the page in either scheme (the solid fills take theirs from the
		   --color-*-disabled tokens). */
		--_tint: var(--color-action);
		--_disabled-ink: oklch(from var(--_tint) 0.6 min(calc(c * 0.35), 0.06) h);
		&.accent {
			--_tint: var(--color-accent);
		}
		&.error {
			--_tint: var(--color-error);
		}
		&.success {
			--_tint: var(--color-success);
		}
		&.warning {
			--_tint: var(--color-warning);
		}

		&.outline:not(.transparent):not(.translucent) {
			--color-bg: transparent;
			--color-bg-disabled: transparent;
			--color-bg-active: rgb(from var(--color-action) r g b / 0.08);
			--button-border: 1px solid currentColor;
			--button-border-disabled: 1px solid currentColor;
			--button-border-active: 1px solid currentColor;
			--color-text: light-dark(
				oklch(from var(--color-action) min(l, 0.5) c h),
				oklch(from var(--color-action) max(l, 0.65) c h)
			);
			--color-text-active: light-dark(
				oklch(from var(--color-action) min(l - 0.2, 0.3) c h),
				oklch(from var(--color-action) max(l + 0.1, 0.75) c h)
			);
			--color-text-disabled: var(--_disabled-ink);

			&.accent {
				/* In dark mode the accent ink is near-white, so a full-strength
				   currentColor ring glared against the page. The label keeps its
				   contrast; the ring steps back to roughly a control border. */
				--button-border: 1px solid
					light-dark(currentColor, oklch(from currentColor l c h / 0.42));
				--button-border-disabled: 1px solid
					light-dark(currentColor, oklch(from currentColor l c h / 0.3));
				--button-border-active: 1px solid
					light-dark(currentColor, oklch(from currentColor l c h / 0.55));
				--color-bg-active: rgb(from var(--color-accent) r g b / 0.08);
				--color-text: light-dark(
					oklch(from var(--color-accent) min(l, 0.5) c h),
					oklch(from var(--color-accent) max(l, 0.65) c h)
				);
				--color-text-active: light-dark(
					oklch(from var(--color-accent) min(l - 0.1, 0.4) c h),
					oklch(from var(--color-accent) max(l + 0.1, 0.75) c h)
				);
			}
			&.error {
				--color-bg-active: rgb(from var(--color-error) r g b / 0.08);
				--color-text: light-dark(
					oklch(from var(--color-error) min(l, 0.55) c h),
					oklch(from var(--color-error) max(l, 0.65) c h)
				);
				--color-text-active: light-dark(
					oklch(from var(--color-error) min(l - 0.1, 0.45) c h),
					oklch(from var(--color-error) max(l + 0.1, 0.75) c h)
				);
			}
			&.success {
				--color-bg-active: rgb(from var(--color-success) r g b / 0.08);
				--color-text: light-dark(
					oklch(from var(--color-success) min(l, 0.5) c h),
					oklch(from var(--color-success) max(l, 0.65) c h)
				);
				--color-text-active: light-dark(
					oklch(from var(--color-success) min(l - 0.1, 0.4) c h),
					oklch(from var(--color-success) max(l + 0.1, 0.75) c h)
				);
			}
			&.warning {
				--color-bg-active: rgb(from var(--color-warning) r g b / 0.1);
				--color-text: var(--color-warning-fg);
				--color-text-active: light-dark(
					oklch(from var(--color-warning-fg) calc(l - 0.08) c h),
					oklch(from var(--color-warning-fg) calc(l + 0.08) c h)
				);
			}
		}

		&.transparent {
			--color-bg: transparent;
			--color-bg-disabled: transparent;
			--color-bg-active: rgb(from var(--color-text) r g b / 0.06);
		}
		&.translucent {
			backdrop-filter: blur(10px);
			/* A 9% wash disappears on a dark page; dark mode takes a deeper one. */
			--color-bg: light-dark(
				rgb(from var(--color-text) r g b / 0.09),
				rgb(from var(--color-text) r g b / 0.15)
			);
			--color-bg-disabled: light-dark(
				rgb(from var(--color-text) r g b / 0.04),
				rgb(from var(--color-text) r g b / 0.07)
			);
			--color-bg-active: light-dark(
				rgb(from var(--color-text) r g b / 0.15),
				rgb(from var(--color-text) r g b / 0.23)
			);
			--button-border: none;
			--button-border-disabled: none;
			--button-border-active: none;
		}
		/* Status colors are darker and less chromatic than the brand action
		   color, so at the base 9% their wash barely lifts off a dark page.
		   Give them a deeper tint (mostly in dark mode). */
		&.translucent:is(.error, .success, .warning) {
			--color-bg: light-dark(
				rgb(from var(--color-text) r g b / 0.1),
				rgb(from var(--color-text) r g b / 0.2)
			);
			--color-bg-disabled: light-dark(
				rgb(from var(--color-text) r g b / 0.05),
				rgb(from var(--color-text) r g b / 0.09)
			);
			--color-bg-active: light-dark(
				rgb(from var(--color-text) r g b / 0.16),
				rgb(from var(--color-text) r g b / 0.28)
			);
		}
		&.transparent,
		&.translucent {
			/* Plain (non-accent/error/success) transparent + translucent buttons
			   don't set their own --color-text, so the global --color-text-disabled
			   — a currentColor-relative dim — resolves against the *inherited* color.
			   Nested in a muted container (e.g. Breadcrumbs' trail) that compounds and
			   washes the disabled label into the background. Derive it from the
			   button's own colour instead (--_disabled-ink, which follows the
			   accent/error/success/warning variant through --_tint). */
			--color-text: light-dark(
				oklch(from var(--color-action) min(l, 0.5) c h),
				oklch(from var(--color-action) max(l, 0.65) c h)
			);
			--color-text-active: light-dark(
				oklch(from var(--color-action) min(l - 0.2, 0.3) c h),
				oklch(from var(--color-action) max(l + 0.1, 0.75) c h)
			);
			--color-text-disabled: var(--_disabled-ink);
			&.accent {
				--color-text: light-dark(
					oklch(from var(--color-accent) min(l, 0.5) c h),
					oklch(from var(--color-accent) max(l, 0.65) c h)
				);
				--color-text-active: light-dark(
					oklch(from var(--color-accent) min(l - 0.1, 0.4) c h),
					oklch(from var(--color-accent) max(l + 0.1, 0.76) c h)
				);
			}
			&.error {
				--color-text: light-dark(
					oklch(from var(--color-error) min(l, 0.55) c h),
					oklch(from var(--color-error) max(l, 0.65) c h)
				);
				--color-text-active: light-dark(
					oklch(from var(--color-error) min(l - 0.1, 0.45) c h),
					oklch(from var(--color-error) max(l + 0.1, 0.75) c h)
				);
			}
			&.success {
				--color-text: light-dark(
					oklch(from var(--color-success) min(l, 0.5) c h),
					oklch(from var(--color-success) max(l, 0.65) c h)
				);
				--color-text-active: light-dark(
					oklch(from var(--color-success) min(l - 0.1, 0.4) c h),
					oklch(from var(--color-success) max(l + 0.1, 0.75) c h)
				);
			}
			&.warning {
				--color-text: var(--color-warning-fg);
				--color-text-active: light-dark(
					oklch(from var(--color-warning-fg) calc(l - 0.08) c h),
					oklch(from var(--color-warning-fg) calc(l + 0.08) c h)
				);
			}
		}
		/* Unselected option in a segmented ButtonGroup: quiet neutral text, not
		   the action color a plain transparent button uses — only the selected
		   option should carry color. */
		&.option.transparent:not(.accent):not(.error):not(.success):not(.warning) {
			--color-text: var(--color-text-muted, currentColor);
			--color-text-active: light-dark(
				oklch(from var(--color-text-muted, currentColor) calc(l - 0.18) c h),
				oklch(from var(--color-text-muted, currentColor) calc(l + 0.14) c h)
			);
		}
		/* Selected option of a `translucent` segmented group: a neutral chip in
		   full-strength ink, no brand color, so the control sits quietly in
		   the layout. */
		&.option.translucent:not(.accent):not(.error):not(.success):not(.warning) {
			--color-text: light-dark(
				oklch(from var(--color-text-muted, currentColor) calc(l - 0.2) c h),
				oklch(from var(--color-text-muted, currentColor) calc(l + 0.17) c h)
			);
			--color-text-active: var(--color-text);
			--color-bg: light-dark(
				oklch(from var(--color-text-muted, currentColor) l c h / 0.14),
				oklch(from var(--color-text-muted, currentColor) l c h / 0.2)
			);
			--color-bg-active: var(--color-bg);
			backdrop-filter: none;
		}
		/* Server HTML is disabled until it hydrates, so no press is lost on a button
		   that can't answer yet. Only the grayed-out colors go (on a slow phone the page
		   opened with every button gray for a second): the cursor still says "not yet",
		   and hover and press do nothing. */
		&.mounting > button:disabled {
			background-color: var(--color-bg);
			color: var(--color-text);
			border: var(--button-border);
		}
		&.is-loading {
			cursor: not-allowed;
			a,
			button {
				pointer-events: none;
				/* A loading button is "busy", not "disabled". It still carries the
				   disabled attribute (to block clicks/keyboard activation), but it
				   must stay fully legible — so restore the resting colors instead
				   of the muted disabled treatment. --color-text-disabled is a
				   currentColor-relative dim; when a transparent button inherits an
				   already-muted color (e.g. Breadcrumbs' muted trail) that dim
				   compounds and washes the label almost into the background. */
				&:disabled,
				&[aria-disabled='true'] {
					background-color: var(--color-bg);
					color: var(--color-text);
					border: var(--button-border);
				}
			}
		}
		/* Selected outline/transparent buttons get a deeper wash than hover.
		   Both used to share --color-bg-active (a faint tint of
		   --color-action), so in a ButtonGroup the selected option looked like
		   a hovered one, and with a dark brand seed in dark mode the tint was
		   invisible. The wash is mixed from the button's own text color
		   (currentColor resolves on the inner button, which already carries
		   the active text color), so it follows the accent/error/success
		   variants and stays visible in both schemes. Solid buttons don't set
		   it and keep their darker/lighter fill. */
		&.outline:not(.transparent):not(.translucent),
		&.transparent {
			--color-bg-selected: light-dark(
				oklch(from currentColor l c h / 0.14),
				oklch(from currentColor l c h / 0.24)
			);
		}
		/* Uncoloured outline/transparent/translucent buttons take the theme's
		   selected colour (--color-selected-bg/text), so a selected option,
		   a nav link's current page and a menu's current value all match.
		   The accent/error/success/warning variants keep the wash of their
		   own colour above. */
		&:is(.outline, .transparent, .translucent):not(.accent, .error, .success, .warning) {
			--color-bg-selected: var(--color-selected-bg);
			--color-text-selected: var(--color-selected-text);
		}
		&.active {
			--color-bg: var(--color-bg-selected, var(--color-bg-active)) !important;
			--color-text: var(--color-text-selected, var(--color-text-active)) !important;
			/* Already selected: hovering it shouldn't fade back to the hover tint. */
			@media (hover: hover) {
				> :is(button, a):hover:not(:disabled):not([aria-disabled='true']):not(
						[aria-busy='true']
					) {
					background-color: var(--color-bg);
				}
			}
		}
		&.wrap > :is(button, a) {
			white-space: normal;
			overflow-wrap: break-word;
		}
		&.full-width {
			width: 100%;
			a,
			button:not(.dropdown-trigger) {
				width: 100%;
			}
		}
		&.full-height {
			height: 100%;
			a,
			button {
				height: 100%;
			}
		}

		.badge {
			position: absolute;
			top: -0.2em;
			right: -0.2em;
			display: flex;
			align-items: center;
			justify-content: center;
			background-color: var(--color-bg, var(--color-action));
			color: var(--color-text, var(--color-action-text));
			border-radius: var(--radius-full);
			font-size: 0.8em;
			line-height: 0.8em;
			padding: 0.1em 0.5em;
			min-width: 1.5em;
			min-height: 1.5em;
			pointer-events: none;
			z-index: 1;
			&.dot {
				width: 0.75rem;
				height: 0.75rem;
				min-width: 0.75rem;
				min-height: 0.75rem;
				top: -0.1em;
				right: -0.1em;
				padding: 0;
			}
		}
		&.transparent,
		&.translucent {
			.badge {
				background-color: var(--color-action);
				color: var(--color-action-text);
			}
			&.accent {
				.badge {
					background-color: var(--color-accent);
					color: var(--color-accent-text);
				}
			}
			&.error {
				.badge {
					background-color: var(--color-error);
					color: var(--color-error-text);
				}
			}
			&.success {
				.badge {
					background-color: var(--color-success);
					color: var(--color-success-text);
				}
			}
		}
		&.icon {
			.badge {
				/* Scale the number badge down relative to the (small) icon
				   button and pull it in to hug the circle's top-right edge,
				   instead of floating off the bounding-box corner. */
				font-size: 0.8em;
				top: -0.25em;
				right: -0.5em;
				&.dot {
					top: 0;
					right: 0;
				}
			}
			&.transparent,
			&.translucent {
				/* With no visible circle, the badge belongs to the glyph: it is
				   centred on the icon's top-right corner (--_icon-inset from the
				   button's edges), sized to the icon rather than the button, and
				   the cutout below is concentric with it. 0.625em font × 1.6em
				   height = a 1em badge, so its radius is 0.5em of the button. */
				.badge:not(.dot) {
					font-size: 0.625em;
					line-height: 1;
					font-weight: 600;
					box-sizing: border-box;
					height: 1.6em;
					min-width: 1.6em;
					min-height: 0;
					padding: 0 0.45em;
					top: calc(var(--_icon-inset) - 0.8em);
					right: calc(var(--_icon-inset) - 0.8em);
				}
				.badge.dot {
					top: calc(var(--_icon-inset) - 0.375rem);
					right: calc(var(--_icon-inset) - 0.375rem);
				}
			}
		}

		/* Badge cutout: mask the inner button so the badge sits in a clean gap */
		&:not(.icon):has(> .badge:not(.dot)) {
			button,
			a {
				mask-image: radial-gradient(
					circle at calc(100% - 0.5em) 0.4em,
					transparent calc(0.65em + 3px),
					black calc(0.65em + 3.5px)
				);
			}
		}
		&:not(.icon):has(> .badge.dot) {
			button,
			a {
				mask-image: radial-gradient(
					circle at calc(100% - 0.3rem) 0.3rem,
					transparent calc(0.375rem + 3px),
					black calc(0.375rem + 3.55px)
				);
			}
		}
		/* Icon button badge cutouts */
		&.icon:has(> .badge:not(.dot)) {
			button,
			a {
				mask-image: radial-gradient(
					circle at calc(100% - 0.3em) 0.4em,
					transparent 0.75em,
					black calc(0.75em + 0.5px)
				);
			}
		}
		&.icon:has(> .badge.dot) {
			button,
			a {
				mask-image: radial-gradient(
					circle at calc(100% - 0.375rem) 0.375rem,
					transparent calc(0.375rem + 3px),
					black calc(0.375rem + 3.5px)
				);
			}
		}
		&.icon.transparent:has(> .badge:not(.dot)),
		&.icon.translucent:has(> .badge:not(.dot)) {
			button,
			a {
				mask-image: radial-gradient(
					circle at calc(100% - var(--_icon-inset)) var(--_icon-inset),
					transparent calc(0.5em + 2px),
					black calc(0.5em + 2.5px)
				);
			}
		}
		&.icon.transparent:has(> .badge.dot),
		&.icon.translucent:has(> .badge.dot) {
			button,
			a {
				mask-image: radial-gradient(
					circle at calc(100% - var(--_icon-inset)) var(--_icon-inset),
					transparent calc(0.375rem + 3px),
					black calc(0.375rem + 3.5px)
				);
			}
		}

		button,
		a {
			display: flex;
			align-items: center;
			justify-content: center;
			cursor: pointer;
			position: relative;
			overflow: hidden;
			outline: none;
			border: var(--button-border);
			text-align: center;
			text-decoration: none;
			width: fit-content;
			border-radius: var(--_radius);
			@supports (corner-shape: squircle) {
				corner-shape: var(--_corner-shape);
				border-radius: calc(var(--_radius) * var(--_corner-scale));
			}
			background-color: var(--color-bg);
			color: var(--color-text);
			cursor: pointer;
			padding: var(--_pad-y, 0.5em) calc(var(--control-pad-x, 1em) * 1.5);
			/* Set an explicit line-height so the label centers symmetrically
			 * regardless of the host page's inherited line-height. Inheriting a
			 * loose prose line-height (e.g. 1.75) leaves fractional half-leading
			 * that rounds unevenly at small font sizes, pushing the text upward. */
			line-height: normal;
			transition:
				background-color 300ms,
				color 300ms,
				box-shadow 300ms ease,
				translate 200ms ease,
				scale 200ms ease;
			box-shadow: inset 0px 0px 0px 0px var(--color-text);
			gap: 0.5em;

			/* A busy button is aria-disabled but keeps focus, so it keeps the ring;
			   a disabled link (aria-disabled, never busy) can't be focused anyway */
			&:focus-visible:not(:disabled):not([aria-disabled='true']:not([aria-busy='true'])) {
				box-shadow: inset 0px 0px 0px 2px var(--color-text);
				outline: solid 2px var(--color-bg);
			}
			&:disabled,
			&[aria-disabled='true'] {
				background-color: var(--color-bg-disabled);
				color: var(--color-text-disabled);
				cursor: not-allowed;
				border: var(--button-border-disabled);
			}
			/* While loading the button is "busy" and shouldn't react to pointer
			   interaction — gate :hover/:active on :not([aria-busy='true']) so it
			   behaves like a disabled control (aria-busy is set whenever isLoading,
			   covering anchors and prop/form-driven loading that aren't :disabled). */
			/* Hover only where a pointer hovers: on touch, the tap's emulated hover
			   stuck the tint on the button after the finger lifted. */
			@media (hover: hover) {
				&:hover:not(:disabled):not([aria-disabled='true']):not([aria-busy='true']) {
					background-color: var(--color-bg-active);
					color: var(--color-text-active);
					border: var(--button-border-active);
					text-decoration: none;
					transition:
						translate 200ms ease,
						scale 200ms ease;
				}
			}
			/* The press recedes by the depth a 100px perspective gives a 2–10px
			   push away (more for small buttons), drawn as a flat scale:
			   100 / (100 + depth). A real `perspective` on the wrapper made every
			   button a 3D context, and Chrome then skipped painting buttons inside
			   an animated dialog (Alert's Delete and Cancel stayed blank). */
			&:active:not(:disabled):not([aria-disabled='true']):not([aria-busy='true']) {
				translate: 0px 1px;
				scale: calc(1 / (1 + tan(atan2(clamp(2px, calc(12px - 0.2em), 10px), 100px))));
			}
		}

		/* Shared control height: a standalone (non-icon) button snaps to the
		   same height as Input/Select for a given size (see --control-height-*
		   in tokens.css), so a Button lines up in a form row. The floor is
		   em-based, so an explicitly sized button scales up too. The
		   dropdown-trigger is excluded — it stretches to match its sibling.
		   Icon buttons keep their 4em square (and so do the font-scaled
		   buttons embedded inside Input/Select). */
		&:not(.icon) {
			button:not(.dropdown-trigger),
			a {
				box-sizing: border-box;
				min-height: calc(1em * var(--control-height-ratio, 3));
			}
			&.dense {
				button:not(.dropdown-trigger),
				a {
					min-height: calc(1em * var(--control-height-ratio-dense, 2.5));
				}
			}
			&.comfortable {
				button:not(.dropdown-trigger),
				a {
					min-height: calc(1em * var(--control-height-ratio-comfortable, 3.5));
				}
			}
		}

		.loading-icon {
			position: relative;
			display: flex;
			justify-content: center;
			align-items: center;
			width: 1.5em;
			margin-left: -0.75em;
			margin-right: -0.25em;
			height: 100%;
			flex-shrink: 0;
			flex-grow: 0;
			:global(.logo) {
				display: block;
				width: 100%;
				height: auto;
				aspect-ratio: 1;
				flex-shrink: 0;
				flex-grow: 0;
			}
			:global(circle.track) {
				stroke: rgb(from currentColor r g b / 0.2);
			}
			/* Spinner and success check occupy the same spot so they can
			   crossfade during the handoff without nudging the label. */
			.icon-layer {
				position: absolute;
				inset: 0;
				display: flex;
				align-items: center;
				justify-content: center;
			}
			.check {
				display: block;
				/* The tick only spans the middle of its viewBox, so at 1rem it read
				   much smaller than the spinner ring. Fill the slot (paired with the
				   tightened viewBox above) so it's sized like the spinner. The slot
				   width is fixed and the layer is absolutely positioned, so this
				   never shifts layout. */
				width: 1.25em;
				height: 1.25em;
			}
			.check path {
				/* Dash length >= the tick's path length; checkIn() rides
				   --check-draw from 24 (hidden) down to 0 (fully drawn). The 0
				   fallback keeps it drawn once the transition's inline style is
				   gone. */
				stroke-dasharray: 24;
				stroke-dashoffset: var(--check-draw, 0);
			}
		}

		:global(.chevron) {
			display: flex;
			align-items: center;
			justify-content: center;
			/* An explicit size: as a bare flex child the svg collapsed to 0×0,
			   so `show_chevron` menu buttons never showed their chevron. */
			width: 1.25em;
			height: 1.25em;
			flex-shrink: 0;
			pointer-events: none;
			transform: rotate(0);
			transition: transform 300ms var(--easing);
		}
		:global(.chevron.active) {
			transform: rotate(180deg);
		}
		/* Menu chevron: a glyph-tight box (see the cropped viewBox), and end
		   padding that leaves the same space to its right as above and below
		   it: half of (control height - chevron). */
		:global(.menu-chevron) {
			--_chevron: 0.625em;
			width: var(--_chevron);
			height: var(--_chevron);
		}
		&:not(.icon) {
			> :is(button, a):has(> :global(.menu-chevron)) {
				padding-right: calc((var(--control-height-ratio, 3) * 1em - 0.625em) / 2);
			}
			&.dense > :is(button, a):has(> :global(.menu-chevron)) {
				padding-right: calc((var(--control-height-ratio-dense, 2.5) * 1em - 0.625em) / 2);
			}
			&.comfortable > :is(button, a):has(> :global(.menu-chevron)) {
				padding-right: calc(
					(var(--control-height-ratio-comfortable, 3.5) * 1em - 0.625em) / 2
				);
			}
		}

		&.has-dropdown-trigger {
			> button:not(.dropdown-trigger),
			> a {
				border-top-right-radius: 0;
				border-bottom-right-radius: 0;
				padding-right: 0.75em;
			}
			> button,
			> a {
				&:first-child {
					border-right: none !important;
				}
				&:last-child {
					border-left: none !important;
				}
			}
		}
		.dropdown-trigger {
			border-top-left-radius: 0;
			border-bottom-left-radius: 0;
			border-top-right-radius: var(--_radius);
			border-bottom-right-radius: var(--_radius);
			@supports (corner-shape: squircle) {
				corner-shape: var(--_corner-shape);
				border-top-right-radius: calc(var(--_radius) * var(--_corner-scale));
				border-bottom-right-radius: calc(var(--_radius) * var(--_corner-scale));
			}
			display: flex;
			align-items: center;
			padding: 0 0.5em 0 0.5em;
			&::before {
				content: '';
				height: 1em;
				margin: 0 -0.25em 0 -0.5em;
				padding: 0;
				background-color: var(--color-text);
				width: 1px;
				opacity: 0.2;
			}
			:global(svg) {
				width: 1.5em;
				height: 1.5em;
			}
		}

		&.dense {
			button:not(.dropdown-trigger),
			a {
				line-height: 1em;
				padding: 0.5em calc(var(--control-pad-x-dense, 0.75em) * 4 / 3);
				gap: 0.3em;
			}
			&.has-dropdown-trigger {
				> button:not(.dropdown-trigger),
				> a {
					padding: 0.5em 1em 0.5em 1.1em;
				}
			}
			.dropdown-trigger :global(.chevron) {
				margin: 0 -0.2em;
			}
			.loading-icon {
				margin-left: -0.5em;
				margin-right: -0.15em;
			}
		}

		&.comfortable {
			button:not(.dropdown-trigger),
			a {
				padding: 0.5em calc(var(--control-pad-x-comfortable, 1.25em) * 1.6);
				gap: 0.65em;
			}
			&.has-dropdown-trigger {
				> button:not(.dropdown-trigger),
				> a {
					padding: 1em 2em 1em 1.5em;
				}
			}
		}

		&.icon {
			/* A standalone icon button is a control-height square so it lines up
			   in a row with text controls (Input/Select/Button). It scales with
			   the button's font, so a sized icon button grows too. Icon buttons
			   embedded in a field (.input-icon-btn / .input-pill-btn) pin their
			   own size and are unaffected. */
			--_icon-size: calc(1em * var(--control-height-ratio, 3));
			/* Gap between the button's edge and its glyph (50% icon → 25%). */
			--_icon-inset: 25%;
			height: var(--_icon-size);
			width: var(--_icon-size);
			aspect-ratio: 1 / 1;
			/* Make the icon button a real circle by setting --_radius on the
			   inner button/a (which owns the background, border, ripple AND the
			   :active translate). Don't clip the circle from this wrapper with
			   overflow:hidden — that fakes the shape (so the square inner radius
			   shows through on :active and the outline border gets clipped) and
			   crops the badge that hangs off the corner. The inner element's own
			   overflow:hidden still clips the ripple to the circle. */
			--_radius: var(--radius-full);
			--_corner-shape: round;
			--_corner-scale: 1;
			&.dense {
				--_icon-size: calc(1em * var(--control-height-ratio-dense, 2.5));
				--_feedback-size: 60%;
				--_icon-inset: 20%;
				button,
				a {
					padding: 0;
					:global(> svg),
					:global(> img) {
						width: 60%;
						height: 60%;
					}
				}
			}
			&.comfortable {
				--_icon-size: calc(1em * var(--control-height-ratio-comfortable, 3.5));
			}
			button,
			a {
				align-items: center;
				justify-content: center;
				aspect-ratio: 1 / 1;
				padding: 0;
				width: 100%;
				height: 100%;
				:global(svg) {
					width: 50%;
					height: 50%;
				}
				/* The icon eases away/back as the loading/success feedback overlay
				   crossfades over it. */
				:global(> svg),
				:global(> img) {
					transition:
						opacity 150ms ease,
						scale 200ms var(--ease-spring, ease);
				}
				.loading-icon ~ :global(svg),
				.loading-icon ~ :global(img) {
					opacity: 0;
					scale: 0.5;
				}
			}
			/* Loading/success feedback covers the whole square button instead of
			   the width-growing slot used beside a label. Sized to match the icon
			   it replaces (50%, 60% when dense). */
			--_feedback-size: 50%;
			.loading-icon {
				position: absolute;
				inset: 0;
				width: auto;
				margin: 0;
				:global(.progress) {
					width: var(--_feedback-size);
					height: var(--_feedback-size);
				}
				:global(.progress svg) {
					width: 100%;
					height: 100%;
				}
				.check {
					width: var(--_feedback-size);
					height: var(--_feedback-size);
				}
			}
		}
		/* Grouped attached: border-radius adjustments and border merging */
		&.group-h,
		&.group-v {
			&:focus-within {
				z-index: 1;
			}
			@media (hover: hover) {
				&:hover {
					z-index: 1;
				}
			}
		}
		/* Solid attached groups get one deliberate divider at every join. The
		   buttons overlap by 1px at fractional offsets, so the raw seams
		   antialiased differently (a dark line here, a light one there). */
		&.group-h:not(:first-child),
		&.group-v:not(:first-child) {
			&:not(.outline):not(.transparent):not(.translucent)::after {
				content: '';
				position: absolute;
				z-index: 2;
				pointer-events: none;
				background: color-mix(in oklch, var(--color-text) 28%, transparent);
			}
		}
		&.group-h:not(:first-child):not(.outline):not(.transparent):not(.translucent)::after {
			left: 0;
			top: 22%;
			bottom: 22%;
			width: 1px;
		}
		&.group-v:not(:first-child):not(.outline):not(.transparent):not(.translucent)::after {
			top: 0;
			left: 14%;
			right: 14%;
			height: 1px;
		}
		&.group-h {
			&:not(:first-child):not(:last-child) {
				border-radius: 0;
				button,
				a {
					border-radius: 0;
				}
			}
			&:first-child:not(:last-child) {
				border-top-right-radius: 0;
				border-bottom-right-radius: 0;
				button,
				a {
					border-top-right-radius: 0;
					border-bottom-right-radius: 0;
				}
			}
			&:last-child:not(:first-child) {
				border-top-left-radius: 0;
				border-bottom-left-radius: 0;
				button,
				a {
					border-top-left-radius: 0;
					border-bottom-left-radius: 0;
				}
			}
			/* Remove right border on non-last so outline buttons share a single border */
			&:not(:last-child) {
				button,
				a {
					border-right: none;
				}
			}
			/* Icon-only ends: the pill curve crowds an icon at the rounded
			   outer end, so the end button is a little wider than a square.
			   The extra width is split across both sides, slightly more on the
			   rounded one, so the icon sits near the middle of its segment:
			   all of it on the rounded side pushed the icon visibly toward the
			   group's centre. The content box stays --_icon-size wide, so the
			   icon keeps the same size as its neighbours. */
			&.icon {
				--_group-end-pad: 0.5em;
				--_group-end-pad-outer: 0.3em;
				&:first-child:not(:last-child) {
					width: calc(var(--_icon-size) + var(--_group-end-pad));
					button,
					a {
						box-sizing: border-box;
						padding-left: var(--_group-end-pad-outer);
						padding-right: calc(var(--_group-end-pad) - var(--_group-end-pad-outer));
					}
				}
				&:last-child:not(:first-child) {
					width: calc(var(--_icon-size) + var(--_group-end-pad));
					button,
					a {
						box-sizing: border-box;
						padding-right: var(--_group-end-pad-outer);
						padding-left: calc(var(--_group-end-pad) - var(--_group-end-pad-outer));
					}
				}
			}
			& + :global(.button) {
				margin-left: -1px;
			}
		}
		&.group-v {
			width: auto;
			button,
			a {
				width: 100%;
			}
			&:not(:first-child):not(:last-child) {
				border-radius: 0;
				button,
				a {
					border-radius: 0;
				}
			}
			&:first-child:not(:last-child) {
				border-bottom-left-radius: 0;
				border-bottom-right-radius: 0;
				button,
				a {
					border-bottom-left-radius: 0;
					border-bottom-right-radius: 0;
				}
			}
			&:last-child:not(:first-child) {
				border-top-left-radius: 0;
				border-top-right-radius: 0;
				button,
				a {
					border-top-left-radius: 0;
					border-top-right-radius: 0;
				}
			}
			/* Remove bottom border on non-last so outline buttons share a single border */
			&:not(:last-child) {
				button,
				a {
					border-bottom: none;
				}
			}
			/* Icon-only ends: same as horizontal, but the rounded ends are
			   top/bottom here, so split the padding on the block axis. */
			&.icon {
				--_group-end-pad: 0.5em;
				--_group-end-pad-outer: 0.3em;
				&:first-child:not(:last-child) {
					height: calc(var(--_icon-size) + var(--_group-end-pad));
					button,
					a {
						box-sizing: border-box;
						padding-top: var(--_group-end-pad-outer);
						padding-bottom: calc(var(--_group-end-pad) - var(--_group-end-pad-outer));
					}
				}
				&:last-child:not(:first-child) {
					height: calc(var(--_icon-size) + var(--_group-end-pad));
					button,
					a {
						box-sizing: border-box;
						padding-bottom: var(--_group-end-pad-outer);
						padding-top: calc(var(--_group-end-pad) - var(--_group-end-pad-outer));
					}
				}
			}
			& + :global(.button) {
				margin-top: -1px;
			}
		}

		&.overlay {
			--button-border: none;
			--button-border-disabled: none;
			--button-border-active: none;
			&.active {
				button,
				a {
					color: rgba(255, 255, 255, 1);
					background-color: rgba(0, 0, 0, 0.9);
					@supports (backdrop-filter: blur(10px)) {
						background-color: rgba(0, 0, 0, 0.8);
					}
				}
			}
			button,
			a {
				color: rgba(255, 255, 255, 0.85);
				backdrop-filter: blur(10px);
				background-color: rgba(0, 0, 0, 0.85);
				@supports (backdrop-filter: blur(10px)) {
					background-color: rgba(0, 0, 0, 0.65);
				}
				&:disabled,
				&[aria-disabled='true'] {
					color: rgba(255, 255, 255, 0.5);
					background-color: rgba(0, 0, 0, 0.55);
				}
				&:focus-visible:not(:disabled):not(
						[aria-disabled='true']:not([aria-busy='true'])
					) {
					box-shadow: none;
					outline: solid 2px white;
					outline-offset: 1px;
				}
				&:focus-visible:not(:disabled):not(
						[aria-disabled='true']:not([aria-busy='true'])
					) {
					color: rgba(255, 255, 255, 1);
					background-color: rgba(0, 0, 0, 0.9);
					@supports (backdrop-filter: blur(10px)) {
						background-color: rgba(0, 0, 0, 0.75);
					}
				}
				@media (hover: hover) {
					&:hover:not(:disabled):not([aria-disabled='true']):not([aria-busy='true']) {
						transition: none;
						color: rgba(255, 255, 255, 1);
						background-color: rgba(0, 0, 0, 0.9);
						@supports (backdrop-filter: blur(10px)) {
							background-color: rgba(0, 0, 0, 0.75);
						}
					}
				}
				&::before {
					background-color: rgba(0, 0, 0, 1);
				}
			}
		}
	}
	/* Forced colours drop the fill that marks a ButtonGroup's selected option */
	@media (forced-colors: active) {
		.button.option > button[aria-pressed='true'] {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
		/* and the one that marks an active button. `!important` beats the hover,
		   overlay and disabled colors, which would show through unforced */
		.button.active > :is(button, a) {
			forced-color-adjust: none;
			background: Highlight !important;
			color: HighlightText !important;
			&:focus-visible {
				outline-color: CanvasText !important;
			}
		}
	}
</style>

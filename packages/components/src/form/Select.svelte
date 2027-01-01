<script lang="ts" module>
	export interface SelectOption {
		/** The value committed when this option is chosen */
		value: unknown;
		/** Display text for the option */
		label: string;
		/** Whether this option cannot be selected */
		disabled?: boolean;
		/** Secondary descriptive text shown under the label */
		description?: string;
		/** Group heading this option is listed under */
		group?: string;
	}
</script>

<script lang="ts">
	import { tooltip, ripple } from '@delightstack/utilities';
	import { flushSync, getContext, untrack, type Snippet } from 'svelte';
	import type { FormContext } from './Form.svelte';
	import type { FieldsetContext } from './Fieldset.svelte';
	import { AsyncChange } from './async-change.svelte.js';
	import { filterOptions } from './select-filter.js';
	import { onFormReset } from './form-reset.js';
	import { isTouchPress, swallowPress } from '../actions/swallow-press.js';
	import SaveStatus from './SaveStatus.svelte';
	import { scale } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { backOut, quintOut } from 'svelte/easing';

	const propId = $props.id();
	let {
		/** The current value (single) or values (multi) */
		value = $bindable() as unknown,

		/** The list of options to choose from */
		options = [] as SelectOption[],

		/** Whether multiple values can be selected */
		multiple = false,

		/** Whether the dropdown includes a search input */
		searchable = false,

		/** Whether the value can be cleared */
		clearable = false,

		/** Whether the user can create new options from the search query */
		creatable = false,

		/** Whether the component is in a loading state */
		loading = false,

		/** Whether the component is disabled */
		disabled = false,

		/**
		 * Placeholder text shown in the trigger when there is no value. Only
		 * visible when the label has floated to the top, or there is no label
		 * (when a label is present and no distinct placeholder is set, the
		 * label itself acts as the placeholder, legacy-style).
		 */
		placeholder = undefined as string | undefined,

		/** The label text above the trigger */
		label = undefined as string | undefined,

		/** An error message shown below the trigger */
		error = undefined as string | undefined,

		/** Parses & validates the value (e.g. a database table form field's `parse`).
		 *  Throws an error whose message is shown below the trigger.
		 *  Standalone, it runs when the dropdown closes (re-running on change
		 *  while errored); inside a Form it is registered with the form instead. */
		parse = undefined as ((value: unknown) => unknown) | undefined,

		/** Description text shown below the trigger (hidden while an error shows) */
		description = undefined as string | undefined,

		/** Whether the field is required */
		required = false,

		/** Size preset */
		size = '1' as '0' | '1' | '2' | '3',

		/** Whether to show a skeleton loading state */
		skeleton = false,

		/** Tooltip message shown on hover */
		tooltip: tooltip_message = undefined as string | undefined,

		/** Whether the component uses dense spacing */
		dense = false,

		/** Whether the component uses comfortable spacing */
		comfortable = false,

		/** Paint a filled surface background behind the trigger (vs the default
		 *  transparent/outlined look) */
		filled = false,

		/** The id of the select element */
		id = propId,

		/** The name attribute for hidden form input(s) */
		name = undefined as string | undefined,

		/** Custom class name */
		class: class_name = '',

		/** The css width (@example '16rem') of the field, which otherwise fills its container.
		 * In a flex row it still shrinks when there is less room */
		width = undefined as string | undefined,

		/** Called when the value changes */
		/**
		 * Called when the selection changes. Return a promise to save on change:
		 * the field shows a spinner while it runs, a checkmark when it resolves,
		 * and the rejection's message as its error when it fails.
		 */
		onchange = undefined as
			| ((detail: { value: unknown }) => void | Promise<unknown>)
			| undefined,

		/** Called when the search query changes (debounced 300ms) */
		onsearch = undefined as ((detail: { query: string }) => void) | undefined,

		/**
		 * Called when the user tries to create a new option. Return `false` to
		 * reject it; return the created `SelectOption` to have the Select select
		 * it immediately (otherwise the search text is selected as the value).
		 */
		oncreate = undefined as
			| ((detail: { value: string }) => boolean | void | SelectOption)
			| undefined,

		/** Called when the dropdown opens */
		onopen = undefined as (() => void) | undefined,

		/** Called when the dropdown closes */
		onclose = undefined as (() => void) | undefined,

		/** Custom snippet for rendering the selected value in the trigger */
		render_value = undefined as Snippet<[SelectOption | SelectOption[]]> | undefined,

		/** Custom snippet for rendering an option in the dropdown */
		option: optionSnippet = undefined as Snippet<[SelectOption]> | undefined,
	} = $props();

	let open = $state(false);
	let focused = $state(false);
	let searchQuery = $state('');
	let highlightedIndex = $state(-1);
	let selectElement = $state<HTMLElement | undefined>(undefined);
	let triggerElement = $state<HTMLElement | undefined>(undefined);
	let searchInputElement = $state<HTMLInputElement | undefined>(undefined);
	let dropdownElement = $state<HTMLElement | undefined>(undefined);
	let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined;
	let typeAheadBuffer = $state('');
	let typeAheadTimer: ReturnType<typeof setTimeout> | undefined;

	// Whether the dropdown was flipped above the trigger, so it can expand
	// from the edge nearest the control.
	let dropdownAbove = $state(false);

	/* ------------------------------------------------------------------ */
	/*  Form context integration                                           */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');
	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');

	/** Disabled by the prop, the Form (which includes while it submits), or a Fieldset */
	const is_disabled = $derived(
		disabled || (form_ctx?.disabled ?? false) || (fieldset_ctx?.disabled ?? false),
	);

	$effect(() => {
		if (!form_ctx || !name) return;
		if (triggerElement) form_ctx.register(name, triggerElement, parse);
		return () => {
			if (name) form_ctx.unregister(name);
		};
	});

	/**
	 * Context-driven mode: inside a Form, with a name, and no value passed,
	 * the select mirrors the form data (e.g. an entity's draft) instead of a
	 * local binding — `<Select {...field.relationship} />` needs no bind:value.
	 */
	const context_driven = untrack(() => !!(form_ctx && name && value === undefined));

	function pullFormValue() {
		if (!context_driven || !form_ctx || !name) return;
		const ctx_value = form_ctx.getValue(name);
		if (ctx_value !== value) value = ctx_value;
	}
	// Read now as well, so the first render (and the server's HTML) already
	// shows the form's value: read in the effect alone, a filled field's label glided up on load
	untrack(pullFormValue);
	$effect(pullFormValue);

	/** Error from running `parse` standalone. Inside a Form the form runs
	 *  `parse` instead (it was registered above), so this never sets there. */
	let parse_error = $state<string | undefined>(undefined);

	function runParse() {
		if (!parse || form_ctx) return;
		try {
			parse(value);
			parse_error = undefined;
		} catch (e) {
			parse_error = e instanceof Error ? e.message : 'Invalid value';
		}
	}

	/** Re-validate on change, but only while already errored — the error
	 *  clears the moment the value is fixed without nagging beforehand. */
	function reparseIfErrored() {
		if (parse_error) runParse();
	}

	/** Save-on-change state, for an `onchange` that returns a promise */
	const save = new AsyncChange();
	$effect(() => () => save.destroy());

	function commitChange(detail: { value: unknown }) {
		save.track(onchange?.(detail));
	}

	/** Error from the local prop, a failed save, standalone parse, or form context */
	const resolved_error = $derived.by(() => {
		if (error !== undefined) return error;
		if (save.error) return save.error;
		if (parse_error) return parse_error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return undefined;
	});

	/** Commits a value change to the form context and local validation */
	function commitToForm() {
		if (form_ctx && name) {
			form_ctx.setValue(name, value);
		} else {
			reparseIfErrored();
		}
	}

	/* Per-size font from the shared --control-font-* tokens so Select lines up
	   at the same height as Input and Button for a given size. */
	const sizeMap: Record<string, string> = {
		'0': 'var(--control-font-0, 0.875rem)',
		'1': 'var(--control-font-1, 1rem)',
		'2': 'var(--control-font-2, 1.125rem)',
		'3': 'var(--control-font-3, 1.25rem)',
	};

	/** The currently selected option(s) based on value */
	const selectedOptions = $derived.by(() => {
		if (multiple) {
			const values = Array.isArray(value) ? value : [];
			return options.filter((opt) => values.includes(opt.value));
		}
		return options.find((opt) => opt.value === value) ?? null;
	});

	/** Filtered options based on search query, best matches first (see
	 *  `select-filter.ts`). With `onsearch` the consumer filters (often
	 *  server-side), so the options it supplies are shown as-is. */
	const filteredOptions = $derived.by(() => {
		if (onsearch || !searchable) return options;
		return filterOptions(options, searchQuery);
	});

	/** Group the filtered options by their group property */
	const groupedOptions = $derived.by(() => {
		const groups = new Map<string, SelectOption[]>();
		const ungrouped: SelectOption[] = [];

		for (const opt of filteredOptions) {
			if (opt.group) {
				const list = groups.get(opt.group);
				if (list) {
					list.push(opt);
				} else {
					groups.set(opt.group, [opt]);
				}
			} else {
				ungrouped.push(opt);
			}
		}

		return { groups, ungrouped };
	});

	/** Flat list of the options in drawn order, for keyboard navigation (which skips the disabled ones) */
	const flatSelectableOptions = $derived.by(() => {
		const result: SelectOption[] = [];
		// Add ungrouped first, then grouped (in order)
		for (const opt of groupedOptions.ungrouped) {
			result.push(opt);
		}
		for (const [, opts] of groupedOptions.groups) {
			for (const opt of opts) {
				result.push(opt);
			}
		}
		return result;
	});

	/** Whether to show "Create" option */
	const showCreateOption = $derived(
		creatable && searchQuery.trim() && filteredOptions.length === 0,
	);

	/** Whether no results exist */
	const showEmpty = $derived(
		filteredOptions.length === 0 && !showCreateOption && !loading,
	);

	/** Whether an option value is selected */
	function isSelected(optValue: unknown): boolean {
		if (multiple) {
			return Array.isArray(value) && value.includes(optValue);
		}
		return value === optValue;
	}

	/** Select or toggle an option */
	function selectOption(opt: SelectOption) {
		if (opt.disabled) return;

		if (multiple) {
			const current = Array.isArray(value) ? [...value] : [];
			const idx = current.indexOf(opt.value);
			if (idx >= 0) {
				current.splice(idx, 1);
			} else {
				current.push(opt.value);
			}
			value = current;
		} else {
			value = opt.value;
		}
		// Committed before the panel closes: closing marks the field touched, and a
		// Form validating on blur checks the value the field holds by then
		commitToForm();
		commitChange({ value });
		if (!multiple) closeAfterPick();
	}

	/** Remove a value from multi-select */
	function removeValue(optValue: unknown, e: Event) {
		e.stopPropagation();
		if (is_disabled) return;
		if (!multiple || !Array.isArray(value)) return;
		value = value.filter((v: unknown) => v !== optValue);
		commitToForm();
		commitChange({ value });
	}

	/** A removed chip or the clear button takes focus with it; hand it to the trigger */
	function refocusTriggerFrom(target: EventTarget | null) {
		if (target instanceof HTMLElement && target.contains(document.activeElement)) {
			triggerElement?.focus();
		}
	}

	/** Enter and Space activate the in-trigger buttons, not the trigger's own keys */
	function stopTriggerKeys(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
	}

	/**
	 * Out transition for a chip. A plain `out:scale` keeps the leaving chip in
	 * the layout for the whole outro, so the surviving chips don't reflow into
	 * the gap until it finishes — `animate:flip` then measures no movement and
	 * they snap. Pinning the chip with `position: absolute` at its current spot
	 * pulls it out of flow immediately, so the others reflow now and flip slides
	 * them while this one scales + fades in place (same look as `out:scale`).
	 */
	function chipOut(node: HTMLElement, { duration = 150 } = {}) {
		const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = node;
		node.style.position = 'absolute';
		node.style.left = `${offsetLeft}px`;
		node.style.top = `${offsetTop}px`;
		node.style.width = `${offsetWidth}px`;
		node.style.height = `${offsetHeight}px`;
		node.style.pointerEvents = 'none';
		return {
			duration,
			easing: quintOut,
			css: (t: number) => `opacity: ${t}; transform: scale(${0.6 + 0.4 * t});`,
		};
	}

	/** Clear the value entirely */
	function clearValue(e: Event) {
		e.stopPropagation();
		if (is_disabled) return;
		value = multiple ? [] : undefined;
		commitToForm();
		commitChange({ value });
		refocusTriggerFrom(e.currentTarget);
	}

	/** Open the dropdown */
	function openDropdown() {
		if (is_disabled || open) return;
		open = true;
		highlightedIndex = -1;
		searchQuery = '';
		// Focus the search inside the tap or key press that opened the panel: iOS
		// opens its keyboard only for focus moved during a user gesture, so a
		// focus a frame later left the search without one
		if (searchable) {
			flushSync();
			searchInputElement?.focus();
		}
	}

	/** Close the dropdown */
	function closeDropdown() {
		if (!open) return;
		open = false;
		markTouched();
	}

	/** The user is done with the field for now: tell the Form, and run `parse`. */
	function markTouched() {
		if (form_ctx && name) form_ctx.setTouched(name);
		runParse();
	}

	/**
	 * Focus left the Select. Gone to another field (Tab, Shift+Tab, a phone
	 * keyboard's Next): the panel closes, or it floated over the page with
	 * nothing driving it. Left while closed: the field is touched, as an Input
	 * is on blur, so a Form validating on blur checks it too. Focus going
	 * nowhere while open is a press on a part of the panel that takes no focus;
	 * the outside-press handler closes it.
	 */
	function handleFocusOut(e: FocusEvent) {
		const next = e.relatedTarget as Node | null;
		if (selectElement?.contains(next)) return;
		focused = false;
		if (!open) markTouched();
		else if (next) closeDropdown();
	}

	/** Close after a pick. A pick made from the search input would leave focus in
	 *  the hidden panel, which drops it to the page: it goes back to the trigger. */
	function closeAfterPick() {
		const had_focus = !!dropdownElement?.contains(document.activeElement);
		closeDropdown();
		if (had_focus) triggerElement?.focus();
	}

	/** Toggle the dropdown */
	function toggleDropdown() {
		if (open) {
			closeDropdown();
		} else {
			openDropdown();
		}
	}

	/** Handle search input changes */
	function onSearchInput(e: Event) {
		const target = e.target as HTMLInputElement;
		searchQuery = target.value;
		// While a query is typed the best match is highlighted, so Enter takes it.
		highlightedIndex = searchQuery.trim() ? getNextIndex(-1, 1) : -1;
		scrollHighlightedIntoView();

		if (onsearch) {
			clearTimeout(searchDebounceTimer);
			searchDebounceTimer = setTimeout(() => {
				onsearch?.({ query: searchQuery });
			}, 300);
		}
	}

	/** Select a value directly (single) or add it to the selection (multi). */
	function selectByValue(optValue: unknown) {
		if (multiple) {
			const current = Array.isArray(value) ? [...value] : [];
			if (!current.includes(optValue)) current.push(optValue);
			value = current;
		} else {
			value = optValue;
		}
		commitToForm();
		commitChange({ value });
	}

	/** Handle creating a new option */
	function handleCreate() {
		const trimmed = searchQuery.trim();
		if (!trimmed) return;
		const result = oncreate?.({ value: trimmed });
		if (result === false) return;
		// Select the freshly created option so the user doesn't have to reopen
		// the dropdown. `oncreate` may hand back the created option (with its
		// real value); otherwise fall back to selecting the search text.
		const createdValue =
			result && typeof result === 'object' && 'value' in result
				? (result as SelectOption).value
				: trimmed;
		selectByValue(createdValue);
		searchQuery = '';
		if (!multiple) closeAfterPick();
	}

	/** Scroll the highlighted option into view */
	function scrollHighlightedIntoView() {
		requestAnimationFrame(() => {
			if (!dropdownElement) return;
			const items = dropdownElement.querySelectorAll('[role="option"]');
			const item = items[highlightedIndex];
			if (item) {
				item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		});
	}

	/** Get the next non-disabled index in a given direction */
	function getNextIndex(current: number, direction: 1 | -1): number {
		const total = flatSelectableOptions.length;
		if (total === 0) return -1;

		let next = current;
		for (let i = 0; i < total; i++) {
			next = (((next + direction) % total) + total) % total;
			if (!flatSelectableOptions[next].disabled) return next;
		}
		return -1;
	}

	/** The selected option's place in the list (the first one, in a multiple), or -1 */
	function selectedOptionIndex(): number {
		return flatSelectableOptions.findIndex(
			(opt) => !opt.disabled && isSelected(opt.value),
		);
	}

	/**
	 * Move the highlight one step. With nothing highlighted yet (the panel just
	 * opened) the step starts from the selected option, not from the ends.
	 */
	function stepHighlight(direction: 1 | -1) {
		let from = highlightedIndex;
		if (from === -1) {
			const selected = selectedOptionIndex();
			from =
				selected >= 0 ? selected : direction === 1 ? -1 : flatSelectableOptions.length;
		}
		highlightedIndex = getNextIndex(from, direction);
		scrollHighlightedIntoView();
	}

	/** An arrow key opened the panel: highlight the selected option, else the first or last */
	function highlightOnOpen(direction: 1 | -1) {
		const selected = selectedOptionIndex();
		highlightedIndex =
			selected >= 0
				? selected
				: getNextIndex(direction === 1 ? -1 : flatSelectableOptions.length, direction);
		scrollHighlightedIntoView();
	}

	/**
	 * Whether the closed trigger should cycle the value directly on arrow keys
	 * (native `<select>` feel). Only single, non-searchable selects — multi and
	 * searchable selects open the panel instead, where direct cycling makes no
	 * sense.
	 */
	const arrowCyclesValue = $derived(!multiple && !searchable);

	/**
	 * Move the single value to the next/prev selectable option without opening
	 * the panel. Clamps at the ends (no wrap), matching native selects. With no
	 * current value, the first arrow lands on the first/last option.
	 */
	function cycleValue(direction: 1 | -1) {
		const opts = flatSelectableOptions;
		if (opts.length === 0) return;
		const currentIdx = opts.findIndex((o) => o.value === value);
		let nextIdx =
			currentIdx === -1
				? direction === 1
					? 0
					: opts.length - 1
				: currentIdx + direction;
		// Disabled options are stepped over
		while (nextIdx >= 0 && nextIdx < opts.length && opts[nextIdx].disabled)
			nextIdx += direction;
		if (nextIdx < 0 || nextIdx >= opts.length) return;
		value = opts[nextIdx].value;
		commitToForm();
		commitChange({ value });
	}

	/** Handle keyboard navigation on the trigger */
	function onTriggerKeyDown(e: KeyboardEvent) {
		if (is_disabled && !open) return;
		switch (e.key) {
			case 'ArrowDown': {
				e.preventDefault();
				if (!open) {
					if (arrowCyclesValue) {
						cycleValue(1);
					} else {
						openDropdown();
						highlightOnOpen(1);
					}
				} else {
					stepHighlight(1);
				}
				break;
			}
			case 'ArrowUp': {
				e.preventDefault();
				if (!open) {
					if (arrowCyclesValue) {
						cycleValue(-1);
					} else {
						openDropdown();
						highlightOnOpen(-1);
					}
				} else {
					stepHighlight(-1);
				}
				break;
			}
			case ' ':
			case 'Enter': {
				// Space opens and picks as Enter does, as on a native select (it
				// scrolled the page). While a type-ahead runs it is a typed space.
				if (e.key === ' ' && typeAheadBuffer && !open) {
					typeAhead(e);
					break;
				}
				e.preventDefault();
				if (!open) {
					openDropdown();
				} else if (
					showCreateOption &&
					(highlightedIndex === -1 || highlightedIndex >= flatSelectableOptions.length)
				) {
					handleCreate();
				} else if (
					highlightedIndex >= 0 &&
					highlightedIndex < flatSelectableOptions.length
				) {
					selectOption(flatSelectableOptions[highlightedIndex]);
				}
				break;
			}
			case 'Escape': {
				// Only an open panel consumes Escape; otherwise it belongs to
				// whatever surrounds the Select (a Modal, a Drawer).
				if (!open) break;
				e.preventDefault();
				e.stopPropagation();
				closeDropdown();
				triggerElement?.focus();
				break;
			}
			case 'Home': {
				if (open) {
					e.preventDefault();
					highlightedIndex = getNextIndex(-1, 1);
					scrollHighlightedIntoView();
				}
				break;
			}
			case 'End': {
				if (open) {
					e.preventDefault();
					highlightedIndex = getNextIndex(flatSelectableOptions.length, -1);
					scrollHighlightedIntoView();
				}
				break;
			}
			default: {
				typeAhead(e);
				break;
			}
		}
	}

	/** Type-ahead on the closed trigger of a non-searchable select */
	function typeAhead(e: KeyboardEvent) {
		if (searchable || open || e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey)
			return;
		// A space in a type-ahead ("United S") must not scroll the page either
		if (e.key === ' ') e.preventDefault();
		clearTimeout(typeAheadTimer);
		typeAheadBuffer += e.key.toLowerCase();
		typeAheadTimer = setTimeout(() => {
			typeAheadBuffer = '';
		}, 500);

		const match = options.find(
			(opt) => !opt.disabled && opt.label.toLowerCase().startsWith(typeAheadBuffer),
		);
		// In multi-select type-ahead doesn't auto-select
		if (match && !multiple) {
			value = match.value;
			commitToForm();
			commitChange({ value });
		}
	}

	/** Handle keyboard navigation within the search input */
	function onSearchKeyDown(e: KeyboardEvent) {
		// Keys an IME composes with (Enter confirms, arrows pick, Escape cancels) are
		// its own; Safari's confirming Enter comes after compositionend, so only
		// keyCode 229 shows it
		if (e.isComposing || e.keyCode === 229) return;
		switch (e.key) {
			case 'ArrowDown': {
				e.preventDefault();
				stepHighlight(1);
				break;
			}
			case 'ArrowUp': {
				e.preventDefault();
				stepHighlight(-1);
				break;
			}
			case 'Enter': {
				e.preventDefault();
				if (
					showCreateOption &&
					(highlightedIndex === -1 || highlightedIndex >= flatSelectableOptions.length)
				) {
					handleCreate();
				} else if (
					highlightedIndex >= 0 &&
					highlightedIndex < flatSelectableOptions.length
				) {
					selectOption(flatSelectableOptions[highlightedIndex]);
				} else if (searchQuery.trim()) {
					// Nothing highlighted (e.g. `onsearch` results arrived after the
					// last keystroke): Enter takes the top match.
					const top = getNextIndex(-1, 1);
					if (top !== -1) selectOption(flatSelectableOptions[top]);
				}
				break;
			}
			case 'Escape': {
				if (!open) break;
				e.preventDefault();
				e.stopPropagation();
				closeDropdown();
				triggerElement?.focus();
				break;
			}
			case 'Backspace': {
				if (multiple && searchQuery === '' && Array.isArray(value) && value.length > 0) {
					e.preventDefault();
					removeValue(value[value.length - 1], e);
				}
				break;
			}
			case 'Home': {
				e.preventDefault();
				highlightedIndex = getNextIndex(-1, 1);
				scrollHighlightedIntoView();
				break;
			}
			case 'End': {
				e.preventDefault();
				highlightedIndex = getNextIndex(flatSelectableOptions.length, -1);
				scrollHighlightedIntoView();
				break;
			}
		}
	}

	/** Whether the trigger has a value to display */
	const hasValue = $derived.by(() => {
		if (multiple) {
			return Array.isArray(value) && value.length > 0;
		}
		/* Treat empty string as "no value" so a `let value = $state('')`
		   binding leaves the label resting as the in-field placeholder (and
		   floating only on open/focus/selection), matching <Input>. */
		return value !== undefined && value !== null && value !== '';
	});

	/** A distinct placeholder is one that differs from the label. */
	const hasDistinctPlaceholder = $derived(!!placeholder && placeholder !== label);

	/** Whether the floating label sits in its raised (notched) position. */
	const labelFloated = $derived.by(() => {
		if (!label) return false;
		if (hasDistinctPlaceholder) return true;
		if (open || focused) return true;
		return hasValue;
	});

	/** Whether placeholder text should be shown inside the trigger. */
	const showPlaceholder = $derived(
		!hasValue && !!placeholder && (!label || hasDistinctPlaceholder),
	);

	/** A unique CSS anchor name, used for native anchor positioning. */
	const anchorName = $derived(`--ds-select-${String(id).replace(/[^a-zA-Z0-9_-]/g, '')}`);

	/** Run open/close side effects when the dropdown state changes. */
	let previousOpen = false;
	$effect(() => {
		if (open && !previousOpen) {
			onopen?.();
		} else if (!open && previousOpen) {
			searchQuery = '';
			highlightedIndex = -1;
			onclose?.();
		}
		previousOpen = open;
	});

	/* Set from the moment the panel starts closing until its close transition
	   ends, so the options stay in it while it collapses. */
	let closing = $state(false);

	/* Mirror `open` onto the native popover element, and detect whether the
	   browser flipped it above the trigger so the panel expands from the edge
	   nearest the control. */
	$effect(() => {
		const el = dropdownElement;
		if (!el) return;
		const shown = el.matches(':popover-open');
		if (open && !shown) {
			try {
				el.showPopover();
				/* Measure synchronously — `showPopover()` has already placed the
				   popover (incl. any `flip-block` fallback), and reading layout
				   here keeps the result in the same frame as the open
				   transition, so the expand origin is correct from frame one. */
				if (triggerElement) {
					const t = triggerElement.getBoundingClientRect();
					const d = el.getBoundingClientRect();
					dropdownAbove = d.top < t.top;
				}
			} catch {
				/* not connected yet */
			}
		} else if (!open && shown) {
			try {
				el.hidePopover();
			} catch {
				/* already hidden */
			}
			const transitions = el.getAnimations();
			if (transitions.length) {
				closing = true;
				Promise.allSettled(transitions.map((t) => t.finished)).then(() => {
					closing = false;
				});
			}
		}
	});

	/** The value the field started with, which a native form reset goes back to. */
	const default_value = untrack(() => value);

	/* A native reset of a plain <form> leaves hidden inputs alone, so the Select
	   kept its value: it goes back to the value it started with, as a native
	   select goes back to its default option. The hidden inputs follow. */
	$effect(() =>
		onFormReset(selectElement, () => {
			if (context_driven) return;
			value = default_value;
			parse_error = undefined;
		}),
	);

	/* Close when a pointer goes down outside the component while open. A finger or pen
	   press does nothing else, as with a native select's list. */
	$effect(() => {
		if (!open) return;
		function onPointerDown(e: PointerEvent) {
			if (selectElement && !selectElement.contains(e.target as Node)) {
				if (e.isPrimary && isTouchPress(e)) swallowPress(e);
				closeDropdown();
			}
		}
		window.addEventListener('pointerdown', onPointerDown, true);
		return () => window.removeEventListener('pointerdown', onPointerDown, true);
	});

	/** The id of the highlighted option, for aria-activedescendant */
	const activeDescendant = $derived.by(() => {
		if (!open) return undefined;
		if (
			showCreateOption &&
			(highlightedIndex === -1 || highlightedIndex >= flatSelectableOptions.length)
		) {
			return `${id}-option-create`;
		}
		if (highlightedIndex >= 0 && highlightedIndex < flatSelectableOptions.length) {
			return `${id}-option-${highlightedIndex}`;
		}
		return undefined;
	});

	const errorId = $derived(`${id}-error`);

	/** Get the flat index offset for options within a group */
	function getFlatGroupIndex(groupName: string, indexInGroup: number): number {
		let offset = 0;
		for (const [name, opts] of groupedOptions.groups) {
			if (name === groupName) return offset + indexInGroup;
			offset += opts.length;
		}
		return offset + indexInGroup;
	}
</script>

<div
	class={['select', `size-${size}`, class_name].filter(Boolean).join(' ')}
	style:width
	class:dense
	class:comfortable
	class:filled
	class:disabled={is_disabled}
	class:skeleton
	class:open
	class:has-label={!!label}
	class:has-error={!!resolved_error}
	bind:this={selectElement}
	style:--select-font={sizeMap[size] ?? sizeMap['1']}
	onfocusin={() => (focused = true)}
	onfocusout={handleFocusOut}
	{@attach tooltip_message ? tooltip(tooltip_message) : () => {}}>
	<!-- Trigger button -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		bind:this={triggerElement}
		{id}
		class="trigger"
		class:open
		class:error={!!resolved_error}
		class:disabled={is_disabled}
		role="combobox"
		aria-expanded={open}
		aria-haspopup="listbox"
		aria-busy={save.busy || undefined}
		aria-controls="{id}-listbox"
		aria-labelledby={label ? `${id}-label` : undefined}
		aria-activedescendant={activeDescendant}
		aria-invalid={!!resolved_error || undefined}
		aria-required={required || undefined}
		aria-describedby={resolved_error ? errorId : undefined}
		aria-disabled={is_disabled || undefined}
		tabindex={is_disabled ? -1 : 0}
		style:anchor-name={anchorName}
		onclick={toggleDropdown}
		onkeydown={onTriggerKeyDown}>
		<div class="value">
			{#if hasValue && render_value}
				{@render render_value(selectedOptions as SelectOption | SelectOption[])}
			{:else if multiple && Array.isArray(selectedOptions) && selectedOptions.length > 0}
				{#each selectedOptions as opt (opt.value)}
					<span
						class="chip"
						in:scale={{ duration: 200, start: 0.6, easing: backOut }}
						out:chipOut={{ duration: 150 }}
						animate:flip={{ duration: 150, easing: quintOut }}>
						<span>{opt.label}</span>
						<button
							type="button"
							class="chip-remove"
							aria-label="Remove {opt.label}"
							disabled={is_disabled}
							onclick={(e) => {
								removeValue(opt.value, e);
								refocusTriggerFrom(e.currentTarget);
							}}
							onkeydown={stopTriggerKeys}
							{@attach ripple({ enabled: !is_disabled, centered: true, opacity: 0.25 })}>
							<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
								<path
									d="M18 6L6 18M6 6l12 12"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									fill="none" />
							</svg>
						</button>
					</span>
				{/each}
			{:else if !multiple && hasValue && selectedOptions && !Array.isArray(selectedOptions)}
				<span class="single-value">{selectedOptions.label}</span>
			{:else if !multiple && !hasValue && selectedOptions && !Array.isArray(selectedOptions) && labelFloated}
				<!-- An "empty" option (value '', null, undefined) is selected: the
				     field reads as empty at rest (the resting label covers it), but
				     while the label is floated (focus/open/distinct placeholder) the
				     chosen option's own label shows placeholder-styled — so picking
				     "None" gives visible feedback instead of looking like a no-op. -->
				<span class="placeholder">{selectedOptions.label}</span>
			{:else if showPlaceholder}
				<span class="placeholder">{placeholder}</span>
			{/if}
		</div>

		<!-- Floating notched-outline label -->
		{#if label}
			<label id="{id}-label" class:floated={labelFloated} for={id}>
				<span class="label-text">
					{label}{#if required}<span class="required-mark" aria-hidden="true">
							*
						</span>{/if}
				</span>
			</label>
		{/if}

		{#if loading}
			<span class="spinner" aria-hidden="true"></span>
		{/if}

		{#if clearable && hasValue && !is_disabled}
			<button
				type="button"
				class="clear"
				aria-label="Clear selection"
				onclick={clearValue}
				onkeydown={stopTriggerKeys}
				{@attach ripple({ centered: true })}>
				<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
					<path
						d="M18 6L6 18M6 6l12 12"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						fill="none" />
				</svg>
			</button>
		{/if}

		<SaveStatus status={save} />

		<span class="chevron" class:open aria-hidden="true">
			<svg viewBox="0 0 24 24" width="18" height="18">
				<path
					d="M6 9l6 6 6-6"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					fill="none" />
			</svg>
		</span>

		<!-- Skeleton shimmer overlay — its own element so the sweep can be
		     clipped to the trigger's corners without overflow:hidden on the
		     trigger (which would clip the floating label). -->
		{#if skeleton}
			<span class="skeleton-sweep" aria-hidden="true"></span>
		{/if}
	</div>

	<!-- Dropdown — native popover, positioned with CSS anchor positioning -->
	<div
		class="dropdown"
		class:above={dropdownAbove}
		popover="manual"
		bind:this={dropdownElement}
		role="listbox"
		id="{id}-listbox"
		aria-multiselectable={multiple || undefined}
		style:position-anchor={anchorName}>
		{#if searchable}
			<!-- enterkeyhint: Enter picks the highlighted option. Without a hint,
			     Android shows "Next" when another field follows, and that key moves
			     focus without sending any keydown. -->
			<div class="search">
				<input
					bind:this={searchInputElement}
					type="text"
					placeholder="Search..."
					value={searchQuery}
					oninput={onSearchInput}
					onkeydown={onSearchKeyDown}
					aria-label="Search options"
					aria-controls="{id}-listbox"
					aria-activedescendant={activeDescendant}
					autocomplete="off"
					enterkeyhint="enter" />
			</div>
		{/if}

		<!-- Options only while the panel shows: a closed Select with thousands of
		     options would otherwise keep thousands of elements in the page. -->
		{#if open || closing}
			{#if loading}
				<div class="empty">Loading...</div>
			{:else}
				<!-- Ungrouped options -->
				{#each groupedOptions.ungrouped as opt, i (opt.value)}
					{@const flatIndex = i}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<div
						id="{id}-option-{flatIndex}"
						class="option"
						class:selected={isSelected(opt.value)}
						class:highlighted={highlightedIndex === flatIndex}
						class:disabled={opt.disabled}
						role="option"
						tabindex="-1"
						aria-selected={isSelected(opt.value)}
						aria-disabled={opt.disabled || undefined}
						onpointerdown={(e) => e.preventDefault()}
						onclick={() => selectOption(opt)}
						onpointerenter={(e) => {
							// Not for touch: a tap would leave the highlight on the tapped option
							if (e.pointerType !== 'touch' && !opt.disabled)
								highlightedIndex = flatIndex;
						}}
						{@attach ripple({ enabled: !opt.disabled, zIndex: 1 })}>
						{#if multiple}
							<span class="check" aria-hidden="true">
								{#if isSelected(opt.value)}
									<svg viewBox="0 0 24 24" width="16" height="16">
										<path
											d="M5 13l4 4L19 7"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round"
											fill="none" />
									</svg>
								{/if}
							</span>
						{/if}
						{#if optionSnippet}
							{@render optionSnippet(opt)}
						{:else}
							<span class="option-content">
								<span class="option-label">{opt.label}</span>
								{#if opt.description}
									<span class="option-desc">{opt.description}</span>
								{/if}
							</span>
						{/if}
						{#if !multiple && isSelected(opt.value)}
							<span class="check-single" aria-hidden="true">
								<svg viewBox="0 0 24 24" width="16" height="16">
									<path
										d="M5 13l4 4L19 7"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
										fill="none" />
								</svg>
							</span>
						{/if}
					</div>
				{/each}

				<!-- Grouped options -->
				{#each [...groupedOptions.groups] as [groupName, groupOpts] (groupName)}
					<div class="group-label">{groupName}</div>
					{#each groupOpts as opt, gi (opt.value)}
						{@const flatIndex =
							groupedOptions.ungrouped.length + getFlatGroupIndex(groupName, gi)}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<div
							id="{id}-option-{flatIndex}"
							class="option"
							class:selected={isSelected(opt.value)}
							class:highlighted={highlightedIndex === flatIndex}
							class:disabled={opt.disabled}
							role="option"
							tabindex="-1"
							aria-selected={isSelected(opt.value)}
							aria-disabled={opt.disabled || undefined}
							onpointerdown={(e) => e.preventDefault()}
							onclick={() => selectOption(opt)}
							onpointerenter={(e) => {
								// Not for touch: a tap would leave the highlight on the tapped option
								if (e.pointerType !== 'touch' && !opt.disabled)
									highlightedIndex = flatIndex;
							}}
							{@attach ripple({ enabled: !opt.disabled, zIndex: 1 })}>
							{#if multiple}
								<span class="check" aria-hidden="true">
									{#if isSelected(opt.value)}
										<svg viewBox="0 0 24 24" width="16" height="16">
											<path
												d="M5 13l4 4L19 7"
												stroke="currentColor"
												stroke-width="2"
												stroke-linecap="round"
												stroke-linejoin="round"
												fill="none" />
										</svg>
									{/if}
								</span>
							{/if}
							{#if optionSnippet}
								{@render optionSnippet(opt)}
							{:else}
								<span class="option-content">
									<span class="option-label">{opt.label}</span>
									{#if opt.description}
										<span class="option-desc">{opt.description}</span>
									{/if}
								</span>
							{/if}
							{#if !multiple && isSelected(opt.value)}
								<span class="check-single" aria-hidden="true">
									<svg viewBox="0 0 24 24" width="16" height="16">
										<path
											d="M5 13l4 4L19 7"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round"
											fill="none" />
									</svg>
								</span>
							{/if}
						</div>
					{/each}
				{/each}

				<!-- Creatable option -->
				{#if showCreateOption}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<div
						id="{id}-option-create"
						class="option create"
						class:highlighted={highlightedIndex === flatSelectableOptions.length ||
							highlightedIndex === -1}
						role="option"
						tabindex="-1"
						aria-selected={false}
						onpointerdown={(e) => e.preventDefault()}
						onclick={handleCreate}
						onpointerenter={(e) => {
							if (e.pointerType !== 'touch')
								highlightedIndex = flatSelectableOptions.length;
						}}
						{@attach ripple()}>
						Create '{searchQuery.trim()}'
					</div>
				{/if}

				<!-- Empty state -->
				{#if showEmpty}
					<div class="empty">No options</div>
				{/if}
			{/if}
		{/if}
	</div>

	<!-- Hidden input(s) for form submission -->
	{#if name}
		{#if multiple && Array.isArray(value)}
			{#each value as v (v)}
				<input type="hidden" {name} value={v} />
			{/each}
		{:else if value !== undefined && value !== null}
			<input type="hidden" {name} {value} />
		{/if}
	{/if}

	<!-- `required` as a native constraint: hidden inputs can't carry one, so an
	     invisible, unnamed text input does, filled while there is a value. A form
	     that checks it focuses it, and it hands focus to the trigger. -->
	{#if required}
		<input
			class="constraint"
			tabindex="-1"
			aria-hidden="true"
			required
			disabled={is_disabled}
			value={(
				multiple
					? Array.isArray(value) && value.length > 0
					: value !== undefined && value !== null && value !== ''
			)
				? 'filled'
				: ''}
			data-constraint-for={name}
			onfocus={() => triggerElement?.focus()} />
	{/if}

	<!-- Error message / description text. Inside the root so they inherit its
	     custom properties (--_border-error etc.) and sit at Input's spacing. -->
	{#if resolved_error}
		<span class="error-text" id={errorId} role="alert">{resolved_error}</span>
	{:else if description}
		<span class="description-text">{description}</span>
	{/if}
</div>

<style>
	/* A real length, worked out once on the root: the ratio can hold an `em` (the touch
	   floor in tokens.css), which would come out different on the smaller label.
	   Registering is document-wide, so no other component may use this name. */
	@property --_field-height {
		syntax: '<length>';
		inherits: true;
		initial-value: 0px;
	}

	/* ================================================================== */
	/*  ROOT                                                               */
	/* ================================================================== */

	.select {
		--_font: var(--select-font, var(--control-font-1, 1rem));
		/* Height scales off the font so the whole control scales from one
		   number. The ratio is the SHARED --control-height-ratio (tokens.css),
		   so Input, Select and Button land on the same height. */
		--_field-height: calc(var(--_font) * var(--control-height-ratio, 3));
		--_radius: var(--radius-lg, 10px);
		/* The control boundary must reach 3:1 against the page (WCAG 1.4.11);
		   the decorative --color-border is for dividers and doesn't. */
		--_border: var(
			--color-border-control,
			var(--color-border, light-dark(hsl(0 0% 60%), hsl(0 0% 40%)))
		);
		--_border-hover: var(--color-border-active, light-dark(hsl(0 0% 60%), hsl(0 0% 48%)));
		--_border-focus: var(--color-action-fg, var(--color-action, hsl(217 75% 52%)));
		--_border-error: var(--color-error, light-dark(#ef6262, #b04343));
		--_bg: var(--color-surface, light-dark(#fff, hsl(0 0% 9%)));
		--_panel: var(--color-surface, light-dark(#fff, hsl(0 0% 13%)));
		--_panel-hover: var(--color-bg-active, light-dark(hsl(0 0% 95%), hsl(0 0% 18%)));
		/* Row highlight — the same 6% text-color tint ListItem uses for its
		   hover/active fill (and its hairline separators), so this panel and the
		   Input autocomplete panel light up identically. */
		--_option-hover: color-mix(
			in oklch,
			var(--color-text, light-dark(#000, #fff)) 6%,
			transparent
		);
		/* The persistent selected tint — an action-color wash, so the current
		   selection is clearly visible at rest and reads as "selected" (matching
		   the row's accent text/checkmark) rather than as a weak gray hover. */
		--_option-selected: color-mix(in oklch, var(--_border-focus) 10%, transparent);
		/* A hovered/highlighted selected row deepens the same wash, so pointing
		   at the selection never makes it LESS prominent than its resting state. */
		--_option-selected-hover: color-mix(in oklch, var(--_border-focus) 16%, transparent);
		--_text: var(--color-text, inherit);
		--_text-muted: var(--color-text-muted, light-dark(hsl(0 0% 46%), hsl(0 0% 62%)));
		--_chip-bg: var(--color-action, hsl(217 75% 52%));
		--_chip-text: var(--color-action-text, #fff);
		--_duration: 150ms;
		--_ease: var(--ease-in-out, cubic-bezier(0.76, 0, 0.24, 1));
		--_ease-label: cubic-bezier(0, 0.54, 0.47, 1);
		/* Snappy ease-out for the dropdown's expand-in animation */
		--_ease-expand: var(--ease-out-strong, cubic-bezier(0.16, 1, 0.3, 1));
		/* Back-out easing — overshoots the target so the chevron flip has a
		   little bounce. */
		--_ease-back: var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

		position: relative;
		width: 100%;
		font-size: var(--_font);
		text-align: left;
	}

	.select.dense {
		--_field-height: calc(var(--_font) * var(--control-height-ratio-dense, 2.5));
	}
	.select.comfortable {
		--_field-height: calc(var(--_font) * var(--control-height-ratio-comfortable, 3.5));
	}

	.select.disabled {
		opacity: 0.55;
		pointer-events: none;
	}

	/* ================================================================== */
	/*  SKELETON / LOADING                                                 */
	/* ================================================================== */

	/* The skeleton renders the real trigger (non-interactive) with a soft
	   sweeping shimmer — no layout shift when it resolves. */
	.select.skeleton {
		pointer-events: none;
	}
	.skeleton-sweep {
		position: absolute;
		inset: 0;
		z-index: 1;
		border-radius: inherit;
		@supports (corner-shape: squircle) {
			corner-shape: inherit;
		}
		overflow: hidden;
		pointer-events: none;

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
		.skeleton-sweep::after {
			animation: none;
		}
		.chip-remove:active,
		.clear:active {
			scale: none;
		}
	}

	/* ================================================================== */
	/*  TRIGGER                                                            */
	/* ================================================================== */

	.trigger {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.5em;
		box-sizing: border-box;
		min-height: var(--_field-height);
		/* No top margin: the bordered box IS the control's layout height, so a
		   row of Input/Select/Button top-aligns. The floating label is
		   absolutely positioned and straddles the top border out of flow — it
		   overflows ~0.4em above the box without adding to the layout height.
		   Vertical padding keeps wrapped chips off the rounded outline; the
		   trigger grows past `min-height` when chips span multiple rows. */
		padding: 0.5em var(--control-pad-x, 1em);
		border-radius: var(--_radius);
		/* Squircle + a rounder radius. The notch shoulders (label ::before/::after)
		   draw the top corners, so the radius is doubled like elsewhere but CAPPED at the
		   label's left content offset (1em) — past that the corner would crowd the floated
		   label. --_cr is the shared corner radius; the shoulders scale to it (height +
		   floated width) so the squircle seam stays aligned with the side borders. */
		@supports (corner-shape: squircle) {
			--_cr: min(calc(var(--_radius) * var(--squircle-ratio, 2)), 1em);
			corner-shape: squircle;
			border-radius: var(--_cr);
		}
		/* Transparent (outlined) by default; the `filled` prop paints the surface. */
		background: transparent;
		cursor: pointer;
		width: 100%;
		font: inherit;
		font-size: var(--_font);
		color: var(--_text);
		text-align: left;
		outline: none;
	}

	/* Filled variant — paint the trigger surface behind the control. */
	.select.filled .trigger {
		background: var(--_bg);
	}

	.select.dense .trigger {
		padding: 0.4em var(--control-pad-x-dense, 0.75em);
	}
	.select.comfortable .trigger {
		padding: 0.6em var(--control-pad-x-comfortable, 1.25em);
	}

	/* The outline is painted by a pseudo-element so the 1px -> 2px focus
	   transition never nudges the trigger's contents. */
	.trigger::before {
		content: '';
		position: absolute;
		inset: 0;
		border: 1px solid var(--_border);
		border-radius: inherit;
		@supports (corner-shape: squircle) {
			corner-shape: inherit;
		}
		pointer-events: none;
		/* Width is NOT transitioned: the top edge (notch shoulders) thickens
		   instantly on focus, so the sides/bottom must snap too or the box
		   visibly thickens at two different rates. */
		transition: border-color var(--_duration) var(--_ease);
	}

	/* With a label present, the label paints the top edge (the notch) */
	.select.has-label .trigger::before {
		border-top-color: transparent;
	}

	/* Only where there is hover: a touch screen keeps :hover on what was tapped last. */
	@media (hover: hover) {
		.trigger:hover::before {
			border-color: var(--_border-hover);
			/* Snap the border color in on hover; the base rule eases it back out on leave. */
			transition: none;
		}
		.select.has-label .trigger:hover::before {
			border-top-color: transparent;
		}
	}

	.trigger.open::before,
	.trigger:focus-within::before {
		border-color: var(--_border-focus);
		border-width: 2px;
		/* Snap the border in on focus (matches the hover rule above); the base
		   rule eases it back out on blur. Without this, keyboard-focus eased the
		   color over --_duration while the width snapped — the same two-rate
		   mismatch the notch fix removed, just on focus instead of hover. */
		transition: none;
	}
	.select.has-label .trigger.open::before,
	.select.has-label .trigger:focus-within::before {
		border-top-color: transparent;
	}

	.select.has-error .trigger::before {
		border-color: var(--_border-error);
	}
	.select.has-error .trigger.open::before,
	.select.has-error .trigger:focus-within::before {
		border-color: var(--_border-error);
	}
	.select.has-error.has-label .trigger::before {
		border-top-color: transparent;
	}

	/* ================================================================== */
	/*  FLOATING LABEL  (notched outline, legacy-style)                    */
	/* ================================================================== */

	label {
		position: absolute;
		inset: 0 0 auto 0;
		display: flex;
		align-items: center;
		height: var(--_field-height);
		margin: 0;
		padding: 0;
		box-sizing: border-box;
		border-top: 1px solid var(--_border);
		/* Invisible counterweight to the top border: with border-box sizing the
		   1px top border alone would push the flex-centred resting text 0.5px
		   below the trigger's true centre. */
		border-bottom: 1px solid transparent;
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: var(--_cr);
		}
		color: var(--_text-muted);
		pointer-events: none;
		transition:
			border-color var(--_duration) var(--_ease),
			color var(--_duration) var(--_ease);
	}

	/* Notch shoulders — short border runs either side of the label text */
	label::before,
	label::after {
		content: '';
		display: block;
		box-sizing: border-box;
		flex: 0 0 auto;
		align-self: flex-start;
		width: 0;
		min-width: 1em;
		height: var(--_radius);
		@supports (corner-shape: squircle) {
			height: var(--_cr);
		}
		border-top: 1px solid transparent;
		transition:
			border-color var(--_duration) var(--_ease),
			min-width 200ms var(--_ease-label);
	}
	label::before {
		/* End the left border run 0.3em before the text so the notch has a small
		   gap on the left, matching the 0.3em the ::after leaves on the right.
		   The text's own margin-left keeps it aligned with the trigger value. */
		min-width: 0.7em;
		border-top-left-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-top-left-radius: var(--_cr);
		}
	}
	label::after {
		flex: 1 1 auto;
		min-width: 0.5em;
		margin-left: 0.3em;
		border-top-right-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-top-right-radius: var(--_cr);
			/* Room for the bigger corner when a long label squeezes the shoulder,
			   so the curve never gets scaled down (which would break the seam). */
			min-width: 1em;
		}
	}

	.label-text {
		display: flex;
		align-items: center;
		max-width: 100%;
		/* Small gap from the left notch shoulder (mirrors the ::after gap on the
		   right); the shoulder is shortened by the same amount so the text stays
		   aligned with the trigger value. */
		margin-left: 0.3em;
		font-size: var(--_font);
		/* Roomier than 1 so the line box contains descenders (g, y, p): with
		   line-height 1 the box is exactly the font size and overflow:hidden
		   clips them. Half-leading is symmetric, so the glyph stays centred on
		   the border when floated — nothing shifts. */
		line-height: 1.4;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition:
			font-size 200ms var(--_ease-label),
			transform 200ms var(--_ease-label),
			margin-left 200ms var(--_ease-label);
	}

	/* Floated: hide the label's own edge, light the notch shoulders, and
	   glide the shrunken text up onto the outline. */
	label.floated {
		border-top-color: transparent;
	}
	label.floated::before,
	label.floated::after {
		border-top-color: var(--_border);
	}
	label.floated .label-text {
		font-size: calc(var(--_font) * 0.8);
		transform: translateY(calc(var(--_field-height) / -2));
		@supports (corner-shape: squircle) {
			/* The floated left shoulder is widened to the 1em label offset below, so
			   drop the text's own gap to keep it landing at the same spot (the
			   ::before min-width and this margin animate together → no horizontal shift). */
			margin-left: 0;
		}
	}
	/* Floated: widen the left shoulder to the label's 1em content offset so the
	   (now larger, capped) squircle corner has room and its seam meets the side. */
	@supports (corner-shape: squircle) {
		label.floated::before {
			min-width: 1em;
			/* Trim the trailing 0.3em of the shoulder so the line stops short of
			   the text — the same gap the ::after's margin leaves on the right.
			   A squircle is dead flat over its last third, so only the straight
			   tail of the corner falls in the trimmed region; the curve itself
			   still reads complete. */
			mask-image: linear-gradient(to right, #000 calc(100% - 0.3em), #0000 0);
		}
	}

	@media (hover: hover) {
		.trigger:hover label {
			border-top-color: var(--_border-hover);
			/* Snap the notch color in on hover; the base rule eases it back out on leave. */
			transition: color var(--_duration) var(--_ease);
		}
		.trigger:hover label.floated {
			border-top-color: transparent;
		}
		.trigger:hover label.floated::before,
		.trigger:hover label.floated::after {
			border-top-color: var(--_border-hover);
			/* Snap the notch color in on hover; the base rule eases it back out.
			   Keep min-width animating — the label floats while hovered (opening is
			   a click), so dropping it here would snap the shoulder mid-float. */
			transition: min-width 200ms var(--_ease-label);
		}
	}

	/* The label's own border-top stays 1px on focus/open — an open/focused label
	   is always floated (its own border is then transparent), so thickening it
	   here was invisible yet grew the label's content box, nudging the notch
	   shoulders and centred text down ~1px. The focus emphasis comes from the
	   notch shoulders (::before/::after) below, which thicken without moving. */
	.trigger.open label,
	.trigger:focus-within label {
		border-top-color: var(--_border-focus);
		color: var(--_border-focus);
		/* Snap the notch color in on focus (mirrors the hover rule); the text
		   color still eases. The base rule eases both back out on blur. */
		transition: color var(--_duration) var(--_ease);
	}
	.trigger.open label.floated,
	.trigger:focus-within label.floated {
		border-top-color: transparent;
	}
	.trigger.open label::before,
	.trigger.open label::after,
	.trigger:focus-within label::before,
	.trigger:focus-within label::after {
		border-top-width: 2px;
	}
	.trigger.open label.floated::before,
	.trigger.open label.floated::after,
	.trigger:focus-within label.floated::before,
	.trigger:focus-within label.floated::after {
		border-top-color: var(--_border-focus);
		/* Snap the shoulder color in on focus (mirrors the hover rule); keep
		   min-width animating so the notch still opens smoothly. */
		transition: min-width 200ms var(--_ease-label);
	}

	.select.has-error label {
		border-top-color: var(--_border-error);
		color: var(--_border-error);
	}
	.select.has-error label.floated {
		border-top-color: transparent;
	}
	.select.has-error label.floated::before,
	.select.has-error label.floated::after {
		border-top-color: var(--_border-error);
	}

	.required-mark {
		color: var(--_border-error);
		margin-left: 0.15em;
	}

	/* ================================================================== */
	/*  VALUE / CHIPS                                                      */
	/* ================================================================== */

	.value {
		flex: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35em;
		min-width: 0;
		/* Kept visible so each chip's enlarged (overflowing) remove-button
		   touch target isn't clipped. Single value / placeholder truncate
		   themselves below. */
		overflow: visible;
	}

	.single-value,
	.placeholder {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Same treatment as Input's ::placeholder, so an empty Select can't be
	   mistaken for one holding a value. */
	.placeholder {
		color: var(--_text-muted);
		opacity: 0.85;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.3em;
		padding: 0.2em 0.3em 0.2em 0.7em;
		border-radius: var(--radius-full, 999px);
		background: var(--_chip-bg);
		color: var(--_chip-text);
		font-size: 0.82em;
		max-width: 100%;
		line-height: 1.45;
	}
	.chip > span:first-child {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chip-remove {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.35em;
		height: 1.35em;
		margin: 0;
		padding: 0;
		border: none;
		background: none;
		font: inherit;
		flex-shrink: 0;
		border-radius: var(--radius-full, 999px);
		color: inherit;
		cursor: pointer;
		opacity: 0.75;
		/* Keeps the ripple (z-index -1) above the chip's fill and under the icon */
		isolation: isolate;
		transition:
			opacity var(--_duration) var(--_ease),
			background var(--_duration) var(--_ease),
			scale var(--_duration) var(--_ease);
	}
	/* Invisible hit area extending ~10px past the icon on every side so the
	   button is easy to tap. The visible hover feedback stays the size of the
	   element itself (above), not the touch target. */
	.chip-remove::before {
		content: '';
		position: absolute;
		inset: -10px;
	}
	@media (hover: hover) {
		.chip-remove:hover {
			opacity: 1;
			background: color-mix(in oklch, currentColor 22%, transparent);
			/* Snap the tint in on hover; keep the opacity reveal and the press eased. */
			transition:
				opacity var(--_duration) var(--_ease),
				scale var(--_duration) var(--_ease);
		}
	}
	.chip-remove:active:not(:disabled) {
		scale: 0.88;
	}
	/* The chip is filled with the action colour, so the ring is drawn in the
	   chip's own text colour to stay visible against it. */
	.chip-remove:focus-visible {
		opacity: 1;
		outline: 2px solid currentColor;
		outline-offset: -2px;
	}

	/* Clear button */
	.clear {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		/* Its padding is hit area only: counted, it made a dense field taller once
		   something was picked */
		margin: -0.35em 0;
		padding: 0.35em;
		border: none;
		background: none;
		font: inherit;
		border-radius: var(--radius-full, 999px);
		color: var(--_text-muted);
		cursor: pointer;
		opacity: 0.7;
		/* Holds the ripple, under the icon */
		position: relative;
		isolation: isolate;
		transition:
			opacity var(--_duration) var(--_ease),
			background var(--_duration) var(--_ease),
			scale var(--_duration) var(--_ease);
	}
	@media (hover: hover) {
		.clear:hover {
			opacity: 1;
			background: var(--_panel-hover);
			/* Snap the tint in on hover; keep the opacity reveal and the press eased. */
			transition:
				opacity var(--_duration) var(--_ease),
				scale var(--_duration) var(--_ease);
		}
	}
	.clear:active {
		scale: 0.88;
	}
	.clear:focus-visible {
		opacity: 1;
		outline: 2px solid var(--focus-ring-color, var(--color-action));
		outline-offset: -2px;
	}

	/* Chevron */
	.chevron {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		/* Pull into the end padding so the 1.4em chevron box sits as far from
		   the right edge as from the top and bottom: (height − 1.4em) / 2 −
		   pad-x, which is −0.2em at every density. */
		margin-inline-end: -0.2em;
		color: var(--_text-muted);
		transition:
			transform 300ms var(--_ease-back),
			color var(--_duration) var(--_ease);
	}
	.chevron.open {
		transform: rotate(180deg);
	}
	.trigger.open .chevron,
	.trigger:focus-within .chevron {
		color: var(--_border-focus);
	}

	/* Spinner */
	.spinner {
		display: inline-block;
		width: 1.05em;
		height: 1.05em;
		border: 2px solid var(--_border);
		border-top-color: var(--_border-focus);
		border-radius: 50%;
		animation: spin 0.6s linear infinite;
		flex-shrink: 0;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* ================================================================== */
	/*  DROPDOWN  (native popover, CSS anchor positioned)                  */
	/* ================================================================== */

	/*
	 * The dropdown is a native `popover` element — it renders in the top
	 * layer (no clipping, no z-index juggling, no Portal) and is placed with
	 * CSS anchor positioning relative to the trigger. `position-anchor` is set
	 * inline to a per-instance anchor name.
	 */
	.dropdown {
		/* Inline-size container so the option press can compute a fixed-pixel
		   scale from 100cqi (see .option:active). Safe: width comes from
		   anchor-size(), so no intrinsic sizing is lost to the containment. */
		container-type: inline-size;
		position: fixed;
		top: anchor(bottom);
		bottom: auto;
		left: anchor(left);
		right: auto;
		width: anchor-size(width);
		margin: 0.4em 0 0 0;
		padding: 0.3em;
		box-sizing: border-box;
		max-height: 18em;
		overflow-y: auto;
		/* Border + shadow together: in light mode the shadow lifts the panel and
		   the border is a faint edge; in dark mode --shadow-md is transparent, so
		   the border is what separates the panel from the page. */
		border: 1px solid var(--_border);
		background: var(--_panel);
		color: var(--_text);
		border-radius: var(--radius-xl, 16px);
		/* Keep the native (baseline-styled) thumb clear of the rounded corners.
		   scrollbar-width/scrollbar-color must NOT be set here — they disable the
		   ::-webkit-scrollbar baseline styling in Chromium. */
		--scrollbar-track-inset: calc(var(--radius-xl, 16px) / 2);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-xl, 16px) * var(--squircle-ratio, 2));
			--scrollbar-track-inset: calc(
				var(--radius-xl, 16px) * var(--squircle-ratio, 2) / 2
			);
		}
		overscroll-behavior: contain;
		box-shadow: var(--shadow-md, 0 8px 28px -8px rgb(0 0 0 / 0.3));
		/* Flip above the trigger when there is no room below */
		position-try-fallbacks: flip-block;
		/* Expand-in from the edge closest to the trigger — origin flips to
		   `bottom` when the panel is placed above the control (`.above`). */
		transform-origin: center top;
		opacity: 1;
		transform: scaleY(1);
		transition:
			opacity 200ms var(--_ease-expand),
			transform 200ms var(--_ease-expand),
			display 200ms allow-discrete,
			overlay 200ms allow-discrete;
	}
	.dropdown.above {
		transform-origin: center bottom;
	}
	/* Collapsed state — drives both the open (@starting-style) and close
	   transitions, so the panel expands/collapses toward the trigger. */
	.dropdown:not(:popover-open) {
		opacity: 0;
		transform: scaleY(0.6);
	}
	@starting-style {
		.dropdown:popover-open {
			opacity: 0;
			transform: scaleY(0.6);
		}
	}

	/* Search */
	.search {
		padding: 0.25em 0.25em 0.4em;
	}
	.search input {
		width: 100%;
		padding: 0.6em 0.8em;
		border: 1px solid var(--_border);
		/* A larger radius than the default so it doesn't read as sharper than
		   the surrounding popover. */
		border-radius: var(--radius-lg, 10px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-lg, 10px) * var(--squircle-ratio, 2));
		}
		background: var(--_bg);
		color: var(--_text);
		font: inherit;
		outline: none;
		box-shadow: none;
		transition: border-color var(--_duration) var(--_ease);
	}
	.search input:focus {
		border-color: var(--_border-focus);
	}
	.search input::placeholder {
		color: var(--_text-muted);
	}

	/* Options */
	.option {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.6em;
		padding: 0.7em 0.85em;
		border-radius: var(--radius-md, 8px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 8px) * var(--squircle-ratio, 2));
		}
		cursor: pointer;
		/* Durations match ListItem: the highlight eases out over 300ms; the
		   corner merge (below) animates over 150ms. */
		transition:
			background 300ms ease,
			border-radius 150ms ease,
			translate 200ms ease,
			scale 200ms ease;
		user-select: none;
	}
	.option.highlighted {
		background: var(--_option-hover);
		/* Snap the highlight in on hover/keyboard nav; the base rule eases it out. */
		transition:
			border-radius 150ms ease,
			translate 200ms ease,
			scale 200ms ease;
	}
	@media (hover: hover) {
		.option:hover {
			background: var(--_option-hover);
			transition:
				border-radius 150ms ease,
				translate 200ms ease,
				scale 200ms ease;
		}
	}
	/* No hairline between options: a listbox is one set of choices and the
	   highlight already marks the row in play. Group labels keep their rule. */
	/* The first and last rows hug the panel's rounded corners (panel radius
	   minus its 0.3em padding) so a highlighted edge item nests cleanly. */
	.dropdown > .option:first-child,
	.dropdown > .group-label:first-child {
		border-top-left-radius: calc(var(--radius-xl, 16px) - 0.3em);
		border-top-right-radius: calc(var(--radius-xl, 16px) - 0.3em);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-top-left-radius: calc(
				(var(--radius-xl, 16px) - 0.3em) * var(--squircle-ratio, 2)
			);
			border-top-right-radius: calc(
				(var(--radius-xl, 16px) - 0.3em) * var(--squircle-ratio, 2)
			);
		}
	}
	.dropdown > .option:last-child,
	.dropdown > .empty:last-child {
		border-bottom-left-radius: calc(var(--radius-xl, 16px) - 0.3em);
		border-bottom-right-radius: calc(var(--radius-xl, 16px) - 0.3em);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-bottom-left-radius: calc(
				(var(--radius-xl, 16px) - 0.3em) * var(--squircle-ratio, 2)
			);
			border-bottom-right-radius: calc(
				(var(--radius-xl, 16px) - 0.3em) * var(--squircle-ratio, 2)
			);
		}
	}
	.option.selected {
		color: var(--_border-focus);
		font-weight: 600;
		background: var(--_option-selected);
	}
	/* A hovered/highlighted selected row deepens its action-color wash (rather
	   than switching to the gray hover fill, which would read as a downgrade).
	   These win over the resting .selected tint by specificity; the
	   snap-in/ease-out timing is still governed by the :hover rule above. */
	.option.selected.highlighted {
		background: var(--_option-selected-hover);
	}
	@media (hover: hover) {
		.option.selected:hover {
			background: var(--_option-selected-hover);
		}
	}
	/* Adjacent lit rows merge into one block (mirrors ListItem): when a
	   selected/highlighted row touches another, square off the corners where
	   they meet so the pair reads as one continuous selection instead of two
	   rounded pills. The border-radius transition above animates the merge. */
	.option:is(.selected, .highlighted):not(.disabled):has(
			+ .option:is(.selected, .highlighted):not(.disabled)
		) {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
	}
	.option:is(.selected, .highlighted):not(.disabled)
		+ .option:is(.selected, .highlighted):not(.disabled) {
		border-top-left-radius: 0;
		border-top-right-radius: 0;
	}
	.option.disabled {
		opacity: 0.5;
		pointer-events: none;
	}
	/* Pressed feedback — the same two-axis dip as ListItem: x gives up
	 * --press-shrink of width regardless of option width (tan∘atan2 divides
	 * the two lengths; 100cqi is the .dropdown container); y squashes by
	 * Button's press ratio, which is what makes the press read as a press.
	 * `scale` recedes toward the option's own center, which is what the old
	 * baked-in perspective bought us. Plain fallback first for engines
	 * without trig/cqi. */
	.option:active:not(.disabled) {
		translate: 0 2px;
		scale: 0.98 var(--press-scale-y, 0.85);
		scale: clamp(0.9, 1 - tan(atan2(var(--press-shrink, 20px), 100cqi)), 1)
			var(--press-scale-y, 0.85);
	}

	.option-content {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1;
	}
	.option-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.option-desc {
		font-size: 0.8em;
		color: var(--_text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Checkmarks */
	.check {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 1.1em;
		height: 1.1em;
		flex-shrink: 0;
		color: var(--_border-focus);
	}
	.check-single {
		display: flex;
		align-items: center;
		margin-left: auto;
		flex-shrink: 0;
		color: var(--_border-focus);
	}

	/* Group label — set off from the preceding group with space and a rule */
	.group-label {
		margin-top: 0.5em;
		padding: 0.7em 0.85em 0.3em;
		border-top: 1px solid color-mix(in oklch, var(--_text) 9%, transparent);
		font-size: 0.72em;
		font-weight: 700;
		letter-spacing: 0.06em;
		color: var(--_text-muted);
		text-transform: uppercase;
		user-select: none;
	}
	/* No rule above the first group when nothing precedes it in the panel */
	.group-label:first-child {
		margin-top: 0;
		border-top: none;
		padding-top: 0.4em;
	}

	/* Create option */
	.create {
		font-style: italic;
		color: var(--_text-muted);
	}

	/* Empty / loading state — same metrics as Input's .status row */
	.empty {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5em;
		padding: 0.85em;
		color: var(--_text-muted);
		font-size: 0.9em;
	}

	/* Error message */
	.error-text {
		display: block;
		font-size: 0.78em;
		color: var(--color-error-fg, var(--_border-error));
		margin-top: 0.35em;
		padding: 0 0.5em;
	}

	.description-text {
		display: block;
		font-size: 0.78em;
		color: var(--_text-muted, light-dark(hsl(0 0% 46%), hsl(0 0% 62%)));
		margin-top: 0.35em;
		padding: 0 0.5em;
	}

	/* The invisible input that carries `required` as a native constraint. It covers
	   the field, so the browser's message points at it. */
	.constraint {
		position: absolute;
		inset: 0;
		z-index: -1;
		width: 100%;
		height: var(--_field-height);
		margin: 0;
		padding: 0;
		border: 0;
		opacity: 0;
		pointer-events: none;
	}

	/* Icons scale with the control's font size */
	.chevron svg {
		width: 1.4em;
		height: 1.4em;
	}
	.clear svg {
		width: 1.35em;
		height: 1.35em;
	}
	.chip-remove svg {
		width: 0.85em;
		height: 0.85em;
	}
	.check svg,
	.check-single svg {
		width: 100%;
		height: 100%;
	}
</style>

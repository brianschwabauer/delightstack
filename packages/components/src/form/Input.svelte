<script lang="ts" module>
	export type InputType =
		| 'text'
		| 'email'
		| 'password'
		| 'url'
		| 'tel'
		| 'search'
		| 'number'
		| 'textarea'
		| 'date'
		| 'time'
		| 'datetime-local'
		| 'color'
		| 'file';

	export interface InputOption {
		/** The value inserted into the input when this option is chosen */
		value: string;
		/** The text shown for this option in the suggestion list */
		label: string;
		/** Whether this option cannot be selected */
		disabled?: boolean;
		/** Secondary descriptive text shown under the label */
		description?: string;
	}

	/** What ends a chip: a comma, or the full-width comma of Chinese and Japanese keyboards. */
	const CHIP_SEPARATOR = /[,\uFF0C]/;
</script>

<script lang="ts">
	import { ripple, tooltip } from '@delightstack/utilities';
	import {
		flushSync,
		getContext,
		onMount,
		untrack,
		type Component,
		type Snippet,
	} from 'svelte';
	import { scale } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { onFormReset } from './form-reset.js';
	import { backOut, quintOut } from 'svelte/easing';
	import type { FormContext } from './Form.svelte';
	import type { FieldsetContext } from './Fieldset.svelte';
	import type { HTMLInputAttributes } from 'svelte/elements';
	import Button from '../actions/Button.svelte';
	import { AsyncChange } from './async-change.svelte.js';
	import SaveStatus from './SaveStatus.svelte';
	import List from '../display/List.svelte';
	import ListItem from '../display/ListItem.svelte';

	type InputValue =
		| string
		| number
		| boolean
		| string[]
		| File
		| File[]
		| null
		| undefined;

	const propId = $props.id();
	let {
		/* ---- Core ---- */
		/** Input type */
		type = 'text' as InputType,

		/** Current value (bindable) */
		value = $bindable() as InputValue,

		/** Floating label text */
		label = undefined as string | undefined,

		/** Placeholder text */
		placeholder = undefined as string | undefined,

		/** How the label coexists with a distinct placeholder.
		 *  'float'  — label rests in the field; on focus it floats up and the placeholder fades in
		 *  'pinned' — label is always pinned to the top; placeholder always visible in the field */
		label_display = 'float' as 'float' | 'pinned',

		/** Whether the input is disabled */
		disabled = false,

		/** Whether the input is read-only */
		readonly = false,

		/** Whether the input is required */
		required = false,

		/** Form field name (used for Form context registration) */
		name = undefined as string | undefined,

		/** Show skeleton loading state */
		skeleton = false,

		/** Tooltip text */
		tooltip: tooltip_message = undefined as string | undefined,

		/* ---- Validation ---- */
		/** Error message or boolean error state */
		error = undefined as string | boolean | undefined,

		/** Parses & validates the value (e.g. a database table form field's `parse`).
		 *  Throws an error whose message is shown below the input.
		 *  Standalone, it runs when the input is blurred (and re-runs on every
		 *  change while the input is errored, so the error clears immediately).
		 *  Inside a Form, it is registered with the form instead — the form runs
		 *  it alongside the form-level schema, so the two never conflict. */
		parse = undefined as ((value: unknown) => unknown) | undefined,

		/** Regex pattern for validation */
		pattern = undefined as string | undefined,

		/** Minimum length */
		minlength = undefined as number | undefined,

		/** Maximum length */
		maxlength = undefined as number | undefined,

		/** Native autofill hint ('email', 'one-time-code', 'off', …). A field
		 *  with suggestions (`options`/`onfilter`) always uses 'off'. */
		autocomplete = undefined as HTMLInputAttributes['autocomplete'],

		/** Virtual keyboard hint ('numeric', 'decimal', 'email', 'tel', …) */
		inputmode = undefined as HTMLInputAttributes['inputmode'],

		/** Native auto-capitalization ('off', 'characters', 'words', 'sentences') */
		autocapitalize = undefined as HTMLInputAttributes['autocapitalize'],

		/** Native spellcheck; undefined leaves the browser's default */
		spellcheck = undefined as boolean | undefined,

		/** Minimum value (number/date) */
		min = undefined as number | string | undefined,

		/** Maximum value (number/date) */
		max = undefined as number | string | undefined,

		/** Step value for number inputs */
		step = undefined as number | undefined,

		/* ---- Visual Options ---- */
		/** Input size */
		size = '1' as '0' | '1' | '2' | '3',

		/** Text displayed before the input */
		prefix = undefined as string | undefined,

		/** Text displayed after the input */
		suffix = undefined as string | undefined,

		/** Leading icon component */
		icon = undefined as Component | undefined,

		/** Show clear button when value is present */
		clearable = false,

		/** Show character count */
		show_counter = false,

		/** Description text displayed below the input */
		description = undefined as string | undefined,

		/** Tighter internal spacing */
		dense = false,

		/** More internal spacing */
		comfortable = false,

		/** Paint a filled surface background behind the control (vs the default
		 *  transparent/outlined look) */
		filled = false,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** The css width (@example '16rem') of the field, which otherwise fills its container.
		 * In a flex row it still shrinks when there is less room */
		width = undefined as string | undefined,

		/* ---- Autocomplete ---- */
		/** Suggestion options for autocomplete */
		options = undefined as InputOption[] | undefined,

		/** Async filter callback for loading suggestions */
		onfilter = undefined as ((query: string) => Promise<InputOption[]>) | undefined,

		/* ---- Multiple/Chips ---- */
		/** Enable chips/tags mode (value becomes string[]) */
		multiple = false,

		/* ---- Textarea ---- */
		/** Initial rows for textarea */
		rows = 3,

		/** Auto-grow textarea to fit content */
		auto_resize = false,

		/* ---- Password ---- */
		/** Show password visibility toggle */
		show_toggle = false,

		/** Show password strength meter */
		strength_indicator = false,

		/**
		 * An outside verdict for the strength meter, replacing its own score:
		 * `level` 0–4 fills that many segments in the matching colour (1 is
		 * red, 2 amber, 3–4 green) and `label` replaces the text beside them.
		 * Use it when the app knows more than the meter can, e.g.
		 * `{ level: 1, label: 'Found in a data breach' }`.
		 */
		strength = undefined as { level: number; label?: string } | undefined,

		/* ---- Mask ---- */
		/** Input mask pattern (#=digit, A=letter, *=any) */
		mask = undefined as string | undefined,

		/* ---- File ---- */
		/** Accepted file types */
		accept = undefined as string | undefined,

		/* ---- Autocomplete option snippet ---- */
		/** Custom snippet for rendering an autocomplete option */
		option: option_snippet = undefined as Snippet<[InputOption]> | undefined,

		/* ---- Events ---- */
		/** Called when value is changing */
		oninput = undefined as ((detail: { value: InputValue }) => void) | undefined,

		/**
		 * Called when the value is committed (Enter or blur for text). Return a
		 * promise to save on commit: the field shows a spinner while it runs, a
		 * checkmark when it resolves, and the rejection's message as its error
		 * when it fails.
		 */
		onchange = undefined as
			| ((detail: { value: InputValue }) => void | Promise<unknown>)
			| undefined,

		/** Called when the field takes focus */
		onfocus = undefined as ((e: FocusEvent) => void) | undefined,

		/** Called when the field loses focus */
		onblur = undefined as ((e: FocusEvent) => void) | undefined,

		/**
		 * Called on a key press in the field, after the Input's own handling
		 * (autocomplete, chips): `e.defaultPrevented` says the Input used the key.
		 */
		onkeydown = undefined as ((e: KeyboardEvent) => void) | undefined,

		/** Called when a key is released in the field */
		onkeyup = undefined as ((e: KeyboardEvent) => void) | undefined,

		/** Focus the field once it mounts, inside a modal as well as on page load */
		autofocus = false,

		/** The focusable field: the input, the textarea, or the file and picker triggers */
		input_element = $bindable() as
			| HTMLInputElement
			| HTMLTextAreaElement
			| HTMLButtonElement
			| undefined,
	} = $props();

	/* ------------------------------------------------------------------ */
	/*  Form context integration                                           */
	/* ------------------------------------------------------------------ */

	const form_ctx = getContext<FormContext | undefined>('form');

	$effect(() => {
		if (!form_ctx || !name) return;
		const el = field_element ?? textarea_element ?? file_input_element;
		if (el) form_ctx.register(name, el, parse);
		return () => {
			if (name) form_ctx.unregister(name);
		};
	});

	/**
	 * Context-driven mode: inside a Form, with a name, and no value passed,
	 * the input mirrors the form data (e.g. an entity's draft) instead of a
	 * local binding — `<Input {...field.email} />` needs no bind:value.
	 * Decided once at mount so an explicit (initially-undefined) binding
	 * isn't hijacked after its first write.
	 */
	const context_driven = untrack(() => !!(form_ctx && name && value === undefined));

	function pullFormValue() {
		if (!context_driven || !form_ctx || !name) return;
		const ctx_value = form_ctx.getValue(name);
		if (ctx_value !== value) value = ctx_value as InputValue;
	}
	// Read now as well, so the first render (and the server's HTML) already
	// holds the form's value: read in the effect alone, a filled field's label
	// glided up from its resting spot once the page showed
	untrack(pullFormValue);
	$effect(pullFormValue);

	/* ------------------------------------------------------------------ */
	/*  Standalone parse validation (outside a Form)                       */
	/* ------------------------------------------------------------------ */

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

	/** Re-validate as the user types, but only while already errored — the
	 *  error clears the moment the value is fixed without nagging beforehand. */
	function reparseIfErrored() {
		if (parse_error) runParse();
	}

	/** Save-on-commit state, for an `onchange` that returns a promise */
	const save = new AsyncChange();
	$effect(() => () => save.destroy());

	function commitChange(detail: { value: InputValue }) {
		save.track(onchange?.(detail));
	}

	/** Error from local prop, a failed save, standalone parse, or form context */
	const resolved_error = $derived.by(() => {
		if (error !== undefined) return error;
		if (save.error) return save.error;
		if (parse_error) return parse_error;
		if (form_ctx && name && form_ctx.errors[name]) return form_ctx.errors[name];
		return undefined;
	});

	const fieldset_ctx = getContext<FieldsetContext | undefined>('fieldset');

	/**
	 * While the Form submits, the field is locked but must stay focusable: a
	 * `disabled` attribute would blur the field the user just pressed Enter in.
	 * So submitting maps to `readonly` + `aria-disabled` instead, and only a
	 * real disable (prop, skeleton, a disabled Form or Fieldset) sets `disabled`.
	 */
	const form_submitting = $derived(form_ctx?.is_submitting ?? false);

	/** Disabled in a way that sets the native `disabled` attribute */
	const hard_disabled = $derived(
		disabled ||
			skeleton ||
			(fieldset_ctx?.disabled ?? false) ||
			(!!form_ctx?.disabled && !form_submitting),
	);

	/** Whether the input is effectively disabled (loading skeleton and submitting count) */
	const effectively_disabled = $derived(hard_disabled || form_submitting);

	const native_readonly = $derived(readonly || (form_submitting && !hard_disabled));
	const submitting_aria_disabled = $derived(
		form_submitting && !hard_disabled ? ('true' as const) : undefined,
	);

	/* ------------------------------------------------------------------ */
	/*  Internal state                                                     */
	/* ------------------------------------------------------------------ */

	let field_element = $state<HTMLInputElement | HTMLButtonElement | undefined>(undefined);
	let textarea_element = $state<HTMLTextAreaElement | undefined>(undefined);

	/* The field the app binds to: whichever one this Input shows */
	$effect(() => {
		input_element = textarea_element ?? field_element;
	});

	onMount(() => {
		if (autofocus) (textarea_element ?? field_element)?.focus();
	});
	let wrapper_element = $state<HTMLElement | undefined>(undefined);
	let focused = $state(false);
	let password_visible = $state(false);
	let chip_input_value = $state('');

	/* Autocomplete state */
	let ac_open = $state(false);
	let ac_highlighted = $state(-1);
	let ac_loading = $state(false);
	let ac_filtered = $state<InputOption[]>([]);
	let ac_debounce_timer: ReturnType<typeof setTimeout> | undefined;
	/** Set when the latest `onfilter` call rejected; shown as a row in the panel */
	let ac_failed = $state(false);
	/** Bumped per `onfilter` call so a slower, older response can't overwrite a newer one */
	let ac_request = 0;
	$effect(() => () => clearTimeout(ac_debounce_timer));
	let dropdown_element = $state<HTMLElement | undefined>(undefined);
	/* Whether the panel flipped above the field, so it can expand from the edge
	   nearest the control (matching Select's panel). */
	let ac_above = $state(false);

	/* File state */
	let file_input_element = $state<HTMLInputElement | undefined>(undefined);

	/* ------------------------------------------------------------------ */
	/*  Derived values                                                     */
	/* ------------------------------------------------------------------ */

	const is_textarea = $derived(type === 'textarea');
	const is_password = $derived(type === 'password');
	const is_number = $derived(type === 'number');
	const is_search = $derived(type === 'search');
	const is_file = $derived(type === 'file');
	const is_color = $derived(type === 'color');
	const is_datelike = $derived(
		type === 'date' || type === 'time' || type === 'datetime-local',
	);
	const has_autocomplete = $derived(!!(options || onfilter));

	/** A mask that takes only digits (`#`) brings up the number pad unless the app picks a keyboard. */
	const field_inputmode = $derived(
		inputmode ?? (mask && !/[A*]/.test(mask) ? ('numeric' as const) : undefined),
	);

	/** A unique CSS anchor name for native anchor positioning of the panel. */
	const ac_anchor_name = $derived(
		`--ds-input-${String(id).replace(/[^a-zA-Z0-9_-]/g, '')}`,
	);

	/** Resolved HTML input type */
	const html_type = $derived.by(() => {
		if (is_password) return password_visible ? 'text' : 'password';
		if (type === 'datetime-local') return 'datetime-local';
		if (is_textarea || is_file || is_color) return 'text';
		return type;
	});

	/**
	 * Types that render their own intrinsic content — a colour swatch, the
	 * browser's native date format, a file button — and therefore can't use the
	 * label as an in-field placeholder. Their label stays pinned to the top.
	 */
	const always_float_type = $derived(is_color || is_file || is_datelike);

	/**
	 * A placeholder is "distinct" only when it differs from the label. Without
	 * one, the label animates and doubles as the placeholder (the legacy
	 * behaviour). With one, `label_display` decides: 'pinned' keeps the label at
	 * the top with the placeholder always visible; 'float' (default) lets the
	 * label rest in the field and fades the placeholder in once it floats.
	 */
	const has_distinct_placeholder = $derived(!!placeholder && placeholder !== label);

	/**
	 * Whether the label is permanently pinned to the top: an always-visible
	 * prefix, a type that can't host the label as a placeholder, or a distinct
	 * placeholder in 'pinned' mode.
	 */
	const label_pinned = $derived(
		!!label &&
			(always_float_type ||
				!!prefix ||
				(has_distinct_placeholder && label_display === 'pinned')),
	);

	/**
	 * Whether the placeholder is deferred: rendered on the native control but
	 * kept invisible (CSS) until the label floats out of its way on focus.
	 */
	const placeholder_deferred = $derived(
		!!label && has_distinct_placeholder && !label_pinned,
	);

	/**
	 * The placeholder handed to the native control. Suppressed while the label is
	 * acting as the in-field placeholder, so the two never overlap. A deferred
	 * placeholder is still passed through — CSS hides it until the label floats.
	 */
	const native_placeholder = $derived.by(() => {
		if (!label) return placeholder;
		if (has_distinct_placeholder) return placeholder;
		return undefined;
	});

	/** Whether the label should float (up position) */
	const label_floated = $derived.by(() => {
		if (!label) return false;
		if (label_pinned) return true;
		/* Otherwise the label animates up on focus or once there's a value. */
		if (focused) return true;
		/* In chips mode `value` is an array; an empty array is "no content", so
		   float only with at least one chip or an uncommitted draft (don't fall
		   through to the scalar check below, where `[] !== ''` would wrongly
		   count as content). */
		if (multiple) {
			return (Array.isArray(value) && value.length > 0) || chip_input_value !== '';
		}
		if (value !== undefined && value !== null && value !== '') return true;
		return false;
	});

	let suffix_element = $state<HTMLElement | undefined>(undefined);

	/**
	 * How far the suffix's leading edge sits from the field's trailing edge, in
	 * px (the suffix plus the steppers after it). The resting label spans the
	 * whole field, so without this its text ran under the suffix in a narrow
	 * field; the label's right shoulder widens by this much to stop it short.
	 */
	let suffix_inset = $state<number | undefined>(undefined);
	$effect(() => {
		const wrapper = wrapper_element;
		const suffix_el = suffix_element;
		const field = textarea_element ?? field_element;
		if (!label || !wrapper || !suffix_el) {
			suffix_inset = undefined;
			return;
		}
		/* offsetLeft, not getBoundingClientRect: a scale transform on an ancestor
		   (a dialog opening) must not skew the distance. Any change on the row
		   (the wrapper resizing, the suffix, something appearing beside it)
		   resizes one of these three. */
		const measure = () => {
			suffix_inset = wrapper.clientWidth - suffix_el.offsetLeft;
		};
		const observer = new ResizeObserver(measure);
		observer.observe(wrapper);
		observer.observe(suffix_el);
		if (field) observer.observe(field);
		return () => observer.disconnect();
	});

	/** Whether there is a displayable error */
	const has_error = $derived(!!resolved_error);
	const error_message = $derived(
		typeof resolved_error === 'string' ? resolved_error : '',
	);

	/** Display string for value length (the chip draft in multiple mode,
	 *  since maxlength constrains the text being typed, not the array) */
	const value_length = $derived.by(() => {
		if (multiple && !is_file) return chip_input_value.length;
		if (typeof value === 'string') return value.length;
		return 0;
	});

	/** The chips currently in the value (multiple mode), normalised to an
	 *  array so an undefined/uninitialised value still renders chips mode. */
	const chip_list = $derived.by((): string[] => {
		if (!multiple || is_file) return [];
		return Array.isArray(value) ? (value as string[]) : [];
	});

	/** The text driving autocomplete filtering/highlighting — the chip draft
	 *  in multiple mode, the (stringified) value otherwise. */
	const ac_query = $derived.by((): string => {
		if (multiple && !is_file) return chip_input_value;
		if (typeof value === 'string') return value;
		if (typeof value === 'number') return String(value);
		return '';
	});

	/** Visible autocomplete options */
	const ac_options = $derived.by((): InputOption[] => {
		let opts: InputOption[];
		if (onfilter) {
			opts = ac_filtered;
		} else if (options) {
			const q = ac_query.toLowerCase().trim();
			opts = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
		} else {
			return [];
		}
		/* Chips mode: hide options that are already chips (chips store labels),
		   so the panel only ever offers additions. */
		if (multiple && !is_file) {
			return opts.filter((o) => !chip_list.includes(o.label));
		}
		return opts;
	});

	/** Whether the panel is on screen: open, and holding a spinner, an error
	 *  or options. The field takes free text, so an empty result has nothing to
	 *  offer and the panel stays out of the way (and out of the keyboard's way). */
	const ac_shown = $derived(
		has_autocomplete && ac_open && (ac_loading || ac_failed || ac_options.length > 0),
	);

	/** The highlighted option's id, only while that option is rendered in the open panel */
	const ac_active_id = $derived(
		ac_shown && !ac_loading && !ac_failed && ac_options[ac_highlighted]
			? `${id}-option-${ac_highlighted}`
			: undefined,
	);

	/** Password strength (0-4) */
	const password_strength = $derived.by((): number => {
		if (!strength_indicator || type !== 'password' || typeof value !== 'string' || !value)
			return 0;
		if (strength) return Math.max(0, Math.min(4, Math.round(strength.level)));
		let score = 0;
		if (value.length >= 8) score++;
		if (value.length >= 12) score++;
		if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score++;
		if (/[0-9]/.test(value)) score++;
		if (/[^A-Za-z0-9]/.test(value)) score++;
		return Math.min(score, 4);
	});

	const strength_label = $derived.by(() => {
		// A password too weak to score still reads "Weak", not a blank meter
		const labels = ['Weak', 'Weak', 'Fair', 'Strong', 'Very strong'];
		return strength?.label ?? labels[password_strength] ?? '';
	});

	const strength_color = $derived.by(() => {
		const colors = [
			'var(--color-error, #d32f2f)',
			'var(--color-error, #d32f2f)',
			'var(--color-warning, #f59e0b)',
			'var(--color-success, #16a34a)',
			'var(--color-success, #16a34a)',
		];
		return colors[password_strength] ?? colors[0];
	});

	/** Size config */
	const size_config = $derived.by(() => {
		/* The font drives the whole control's scale (see CSS --_field-height). The
		   per-size font comes from the shared --control-font-* tokens so Input,
		   Select and Button line up at the same height for a given size. */
		const configs: Record<string, { font: string; icon_size: number }> = {
			'0': { font: 'var(--control-font-0, 0.875rem)', icon_size: 15 },
			'1': { font: 'var(--control-font-1, 1rem)', icon_size: 17 },
			'2': { font: 'var(--control-font-2, 1.125rem)', icon_size: 19 },
			'3': { font: 'var(--control-font-3, 1.25rem)', icon_size: 21 },
		};
		return configs[size] ?? configs['1'];
	});

	/* ------------------------------------------------------------------ */
	/*  Mask logic                                                         */
	/* ------------------------------------------------------------------ */

	function applyMask(raw: string): string {
		if (!mask) return raw;
		let result = '';
		let raw_idx = 0;
		for (let i = 0; i < mask.length && raw_idx < raw.length; i++) {
			const m = mask[i];
			if (m === '#') {
				/* digit */
				while (raw_idx < raw.length && !/\d/.test(raw[raw_idx])) raw_idx++;
				if (raw_idx < raw.length) {
					result += raw[raw_idx];
					raw_idx++;
				} else break;
			} else if (m === 'A') {
				/* letter */
				while (raw_idx < raw.length && !/[a-zA-Z]/.test(raw[raw_idx])) raw_idx++;
				if (raw_idx < raw.length) {
					result += raw[raw_idx];
					raw_idx++;
				} else break;
			} else if (m === '*') {
				/* any */
				result += raw[raw_idx];
				raw_idx++;
			} else {
				/* literal */
				result += m;
			}
		}
		return result;
	}

	/** Whether the mask takes a typed character at position `i` (not a literal). */
	function isMaskSlot(i: number) {
		const m = mask?.[i];
		return m === '#' || m === 'A' || m === '*';
	}

	/**
	 * The characters a user typed into masked text: a character is dropped where it is
	 * the literal the mask has at its position, then any separator left over. Works
	 * wherever in the field the edit was made.
	 */
	function typedChars(masked: string): string {
		let result = '';
		for (let i = 0; i < masked.length; i++) {
			if (mask?.[i] !== undefined && !isMaskSlot(i) && masked[i] === mask[i]) continue;
			result += masked[i];
		}
		return result.replace(/[^a-zA-Z0-9]/g, '');
	}

	/**
	 * Formats an edited masked field again and keeps the caret after the typed character
	 * it followed (writing the value alone sends it to the end, so a fix in the middle of
	 * a phone number sent the next keys to the end). A Backspace or Delete that removed
	 * only a literal of the mask removes the typed character beyond it instead; otherwise
	 * the literal comes straight back and the key does nothing.
	 */
	function remask(
		field: HTMLInputElement | HTMLTextAreaElement,
		previous: string,
		input_type: string | undefined,
	): string {
		const text = field.value;
		const caret = field.selectionStart ?? text.length;
		let typed = typedChars(text);
		let before = typedChars(text.slice(0, caret)).length;
		if (typed === typedChars(previous)) {
			if (input_type === 'deleteContentBackward' && before > 0) {
				typed = typed.slice(0, before - 1) + typed.slice(before);
				before--;
			} else if (input_type === 'deleteContentForward') {
				typed = typed.slice(0, before) + typed.slice(before + 1);
			}
		}
		const masked = applyMask(typed);
		field.value = masked;
		// applyMask writes one character per mask position, so the caret goes after
		// the position holding the `before`-th typed character
		let position = 0;
		for (let i = 0, seen = 0; i < masked.length && seen < before; i++) {
			if (isMaskSlot(i)) seen++;
			position = i + 1;
		}
		// Nothing typed before it: past the mask's leading literals, as "(" in "(###)"
		if (before === 0)
			while (position < masked.length && !isMaskSlot(position)) position++;
		if (field === document.activeElement) field.setSelectionRange(position, position);
		return masked;
	}

	/* ------------------------------------------------------------------ */
	/*  Textarea auto-resize                                               */
	/* ------------------------------------------------------------------ */

	function autoResizeTextarea() {
		if (!auto_resize || !textarea_element) return;
		textarea_element.style.height = 'auto';
		textarea_element.style.height = textarea_element.scrollHeight + 'px';
	}

	$effect(() => {
		if (auto_resize && textarea_element && value !== undefined) {
			autoResizeTextarea();
		}
	});

	/* Manual resize via the custom corner handle (native grip is hidden so the
	   handle can sit on the wrapper's corner instead of the inset textarea's). */
	let resizing = $state(false);
	let resize_start_y = 0;
	let resize_start_height = 0;

	function handleResizeStart(event: PointerEvent) {
		if (!textarea_element) return;
		event.preventDefault();
		resizing = true;
		resize_start_y = event.clientY;
		resize_start_height = textarea_element.offsetHeight;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	}

	function handleResizeMove(event: PointerEvent) {
		if (!resizing || !textarea_element) return;
		const height = resize_start_height + event.clientY - resize_start_y;
		textarea_element.style.height = `${height}px`;
	}

	function handleResizeEnd(event: PointerEvent) {
		if (!resizing) return;
		resizing = false;
		const handle = event.currentTarget as HTMLElement;
		if (handle.hasPointerCapture(event.pointerId)) {
			handle.releasePointerCapture(event.pointerId);
		}
	}

	/** Double-click snaps the textarea back to its natural (rows-based) height */
	function handleResizeReset() {
		if (textarea_element) textarea_element.style.height = '';
	}

	/* ------------------------------------------------------------------ */
	/*  Autocomplete                                                       */
	/* ------------------------------------------------------------------ */

	/* Mirror `ac_shown` onto the native popover element, and detect whether the
	   browser flipped it above the field so the panel expands from the edge
	   nearest the control (matching Select's panel behaviour). */
	$effect(() => {
		const el = dropdown_element;
		if (!el) return;
		const shown = el.matches(':popover-open');
		if (ac_shown && !shown) {
			try {
				el.showPopover();
				/* Measure synchronously — showPopover() has already placed the
				   popover (incl. any flip-block fallback), so the expand origin is
				   correct from the first frame. */
				if (wrapper_element) {
					const t = wrapper_element.getBoundingClientRect();
					const d = el.getBoundingClientRect();
					ac_above = d.top < t.top;
				}
			} catch {
				/* not connected yet */
			}
		} else if (!ac_shown && shown) {
			try {
				el.hidePopover();
			} catch {
				/* already hidden */
			}
		}
	});

	function openAutocomplete() {
		if (!has_autocomplete || effectively_disabled || readonly) return;
		ac_open = true;
		// `ac_highlighted` is parked on the first selectable option by the effect
		// below, so pressing Enter selects the top match without arrowing first.
	}

	function closeAutocomplete() {
		ac_open = false;
		ac_highlighted = -1;
	}

	/* Keep the first selectable option highlighted whenever the panel opens or
	   the filtered list changes — one option is always active, so focusing the
	   field and pressing Enter selects the top match. */
	$effect(() => {
		const opts = ac_options;
		if (!ac_open) return;
		ac_highlighted = opts.findIndex((o) => !o.disabled);
	});

	/* The option rows are <button>s (ListItem), which would otherwise land in
	   the tab order — tabbing out of the field would dive into the panel and
	   lose focus when it closes. Pull them out so Tab moves to the next field;
	   they stay clickable (pointerdown is prevented, so a click never focuses
	   them). Re-runs when the rendered rows change. */
	$effect(() => {
		if (!dropdown_element || ac_options.length === 0) return;
		dropdown_element.querySelectorAll('button').forEach((btn) => {
			btn.tabIndex = -1;
		});
	});

	async function filterAutocomplete(query: string) {
		if (!onfilter) return;
		const request = ++ac_request;
		ac_loading = true;
		ac_failed = false;
		try {
			const results = await onfilter(query);
			if (request !== ac_request) return;
			ac_filtered = results;
		} catch {
			if (request !== ac_request) return;
			ac_filtered = [];
			ac_failed = true;
		} finally {
			if (request === ac_request) ac_loading = false;
		}
	}

	function selectAutocompleteOption(opt: InputOption) {
		if (opt.disabled) return;
		if (multiple && !is_file) {
			/* Chips mode: the picked option becomes a chip. The panel stays open
			   (focus never leaves the field) with the draft cleared, so several
			   options can be picked in a row. */
			chip_input_value = '';
			if (onfilter) {
				clearTimeout(ac_debounce_timer);
				filterAutocomplete('');
			}
			if (!chip_list.includes(opt.label)) {
				value = [...chip_list, opt.label];
				if (form_ctx && name) form_ctx.setValue(name, value);
				reparseIfErrored();
				oninput?.({ value });
				commitChange({ value });
			}
			return;
		}
		if (is_number) {
			const n = Number(opt.value);
			value = Number.isFinite(n) ? n : null;
		} else {
			value = opt.value;
		}
		if (form_ctx && name) form_ctx.setValue(name, value);
		closeAutocomplete();
		commitChange({ value });
	}

	function scrollAcHighlightedIntoView() {
		requestAnimationFrame(() => {
			if (!dropdown_element) return;
			const items = dropdown_element.querySelectorAll('.list-item');
			const item = items[ac_highlighted];
			if (item) item.scrollIntoView({ block: 'nearest' });
		});
	}

	/* ------------------------------------------------------------------ */
	/*  Event handlers                                                     */
	/* ------------------------------------------------------------------ */

	function handleFocus(e: FocusEvent) {
		focused = true;
		if (has_autocomplete) openAutocomplete();
		onfocus?.(e);
	}

	function handleBlur(e: FocusEvent) {
		focused = false;
		if (form_ctx && name) form_ctx.setTouched(name);
		runParse();
		/* Delay close so click on option registers */
		setTimeout(() => {
			if (!focused) closeAutocomplete();
		}, 200);
		onblur?.(e);
	}

	function handleInput(e: Event) {
		const target = e.target as HTMLInputElement | HTMLTextAreaElement;
		save.clearError();
		let new_value: string | number | null = target.value;

		if (mask) {
			new_value = remask(target, String(value ?? ''), (e as InputEvent).inputType);
		}

		if (is_number) {
			new_value = target.value === '' ? null : Number(target.value);
		}

		value = new_value;

		if (form_ctx && name) form_ctx.setValue(name, value);
		reparseIfErrored();
		oninput?.({ value });

		if (is_textarea && auto_resize) autoResizeTextarea();

		/* Autocomplete filtering — filter on the raw text so number inputs
		   (whose value is coerced above) still drive the panel. */
		if (has_autocomplete) {
			openAutocomplete();
			if (onfilter) {
				const query = target.value;
				clearTimeout(ac_debounce_timer);
				ac_debounce_timer = setTimeout(() => filterAutocomplete(query), 300);
			}
		}
	}

	function handleChange(e: Event) {
		const target = e.target as HTMLInputElement;
		if (is_number) {
			value = target.value === '' ? null : Number(target.value);
		}
		if (form_ctx && name) form_ctx.setValue(name, value);
		commitChange({ value });
	}

	function handleClear() {
		if (multiple) {
			value = [];
			chip_input_value = '';
		} else if (is_number) {
			value = null;
		} else if (is_file) {
			value = null;
			if (file_input_element) file_input_element.value = '';
		} else {
			value = '';
		}
		if (form_ctx && name) form_ctx.setValue(name, value);
		reparseIfErrored();
		oninput?.({ value });
		commitChange({ value });

		const el = field_element ?? textarea_element;
		el?.focus();
	}

	function stepNumber(delta: number, commit = true) {
		if (effectively_disabled || readonly) return;
		const current = typeof value === 'number' ? value : 0;
		const s = step ?? 1;
		let next = current + delta * s;
		if (min !== undefined && typeof min === 'number') next = Math.max(min, next);
		if (max !== undefined && typeof max === 'number') next = Math.min(max, next);
		/* Round to step precision to avoid float issues */
		const precision = String(s).includes('.') ? String(s).split('.')[1].length : 0;
		value = Number(next.toFixed(precision));
		if (form_ctx && name) form_ctx.setValue(name, value);
		oninput?.({ value });
		if (commit) commitChange({ value });
	}

	/* ---- Stepper hold-to-repeat ----
	   Pressing a stepper steps once immediately; holding it starts auto-repeat
	   after an initial delay, accelerating gently while held. Each tick fires
	   `oninput`; `onchange` fires once on release (the committed value). */
	let repeat_timer: ReturnType<typeof setTimeout> | undefined;
	let repeat_delay = 0;
	let repeat_pressed = false;

	function numberAtLimit(delta: number): boolean {
		if (typeof value !== 'number') return false;
		if (delta > 0) return typeof max === 'number' && value >= max;
		return typeof min === 'number' && value <= min;
	}

	function startNumberRepeat(e: PointerEvent, delta: number) {
		if (effectively_disabled || readonly) return;
		if (e.button !== 0) return;
		/* Keep focus where it is and suppress text selection during the hold. */
		e.preventDefault();
		stopNumberRepeat(false);
		repeat_pressed = true;
		stepNumber(delta, false);
		repeat_delay = 80;
		repeat_timer = setTimeout(() => repeatStep(delta), 450);
		/* The release can land anywhere (drag off the button, or the button
		   disables itself at min/max mid-hold), so listen on window. */
		window.addEventListener('pointerup', handleRepeatRelease);
		window.addEventListener('pointercancel', handleRepeatRelease);
	}

	function repeatStep(delta: number) {
		/* Stop ticking at min/max; the commit still fires on release. */
		if (numberAtLimit(delta)) return;
		stepNumber(delta, false);
		repeat_delay = Math.max(40, repeat_delay * 0.92);
		repeat_timer = setTimeout(() => repeatStep(delta), repeat_delay);
	}

	function handleRepeatRelease() {
		stopNumberRepeat(true);
	}

	function stopNumberRepeat(commit: boolean) {
		clearTimeout(repeat_timer);
		repeat_timer = undefined;
		window.removeEventListener('pointerup', handleRepeatRelease);
		window.removeEventListener('pointercancel', handleRepeatRelease);
		if (commit && repeat_pressed) commitChange({ value });
		repeat_pressed = false;
	}

	$effect(() => () => stopNumberRepeat(false));

	function handlePasswordToggle(e: MouseEvent) {
		password_visible = !password_visible;
		// A pointer click took focus from the field, so hand it back. A keyboard
		// press (detail 0) keeps focus on the toggle, where its new state is read out.
		if (e.detail !== 0) field_element?.focus();
	}

	/**
	 * Open the native date/time picker from our own icon button. The native
	 * ::-webkit-calendar-picker-indicator is hidden (its fixed black glyph
	 * ignores the design tokens), so this restores click-to-open behind a
	 * token-tinted icon that matches the field's other icons. Falls back to
	 * focusing the field where showPicker() isn't available.
	 */
	function openDatePicker() {
		if (effectively_disabled || readonly) return;
		const el = field_element as HTMLInputElement | undefined;
		try {
			el?.showPicker?.();
		} catch {
			el?.focus();
		}
	}

	function handleFileClick() {
		file_input_element?.click();
	}

	/**
	 * Mirror the component's file value back onto the native <input> via a
	 * DataTransfer, so dropped files and per-file removals still submit
	 * correctly when the input is inside a form.
	 */
	function syncFileInput(files: File[]) {
		if (!file_input_element || typeof DataTransfer === 'undefined') return;
		const dt = new DataTransfer();
		for (const f of files) dt.items.add(f);
		file_input_element.files = dt.files;
	}

	function commitFiles(next: File | File[] | null) {
		value = next;
		if (form_ctx && name) form_ctx.setValue(name, value);
		oninput?.({ value });
		commitChange({ value });
	}

	function handleFileChange(e: Event) {
		const picked = (e.target as HTMLInputElement).files;
		if (!picked || picked.length === 0) return;
		if (multiple) {
			const merged = [...file_list, ...Array.from(picked)];
			syncFileInput(merged);
			commitFiles(merged);
		} else {
			commitFiles(picked[0]);
		}
	}

	function handleFileDrop(e: DragEvent) {
		e.preventDefault();
		if (effectively_disabled || readonly) return;
		const dropped = e.dataTransfer?.files;
		if (!dropped || dropped.length === 0) return;
		if (multiple) {
			const merged = [...file_list, ...Array.from(dropped)];
			syncFileInput(merged);
			commitFiles(merged);
		} else {
			syncFileInput([dropped[0]]);
			commitFiles(dropped[0]);
		}
	}

	function handleFileDragOver(e: DragEvent) {
		e.preventDefault();
	}

	/** Remove a single selected file by index. */
	function removeFile(index: number) {
		if (multiple) {
			const next = file_list.filter((_, i) => i !== index);
			syncFileInput(next);
			commitFiles(next);
		} else {
			if (file_input_element) file_input_element.value = '';
			commitFiles(null);
		}
	}

	/**
	 * A file's remove button. Its row goes away (and the rows after it are
	 * rebuilt), so when it had focus, focus moves to the remove button now in
	 * its place, the last one, "Add files", or the "Choose file" field, instead
	 * of falling to the page.
	 */
	function removeFileFrom(index: number, e: MouseEvent) {
		const button = e.currentTarget as HTMLElement;
		const had_focus = button.contains(document.activeElement);
		removeFile(index);
		if (!had_focus) return;
		flushSync();
		if (button.isConnected) return;
		const removes = wrapper_element?.querySelectorAll<HTMLElement>('.file-item button');
		const target =
			removes?.[index] ??
			removes?.[removes.length - 1] ??
			wrapper_element?.querySelector<HTMLElement>('.file-add-row button') ??
			field_element;
		target?.focus();
	}

	/* ---- Chips / Multiple ---- */
	function handleChipInput(e: Event) {
		const target = e.target as HTMLInputElement;
		let text = target.value;
		/* A comma that got into the draft anyway (its beforeinput couldn't be cancelled,
		   or it came without one, as a paste) still ends a chip. Text an IME is still
		   composing waits for compositionend. */
		if (!(e as InputEvent).isComposing && CHIP_SEPARATOR.test(text)) {
			splitDraft(text, target.selectionStart ?? text.length);
			return;
		}
		if (mask) text = remask(target, chip_input_value, (e as InputEvent).inputType);
		chip_input_value = text;
		filterForDraft(text);
	}

	/** The draft text drives the autocomplete panel, same as a plain field. */
	function filterForDraft(text: string) {
		if (!has_autocomplete) return;
		openAutocomplete();
		if (onfilter) {
			clearTimeout(ac_debounce_timer);
			ac_debounce_timer = setTimeout(() => filterAutocomplete(text), 300);
		}
	}

	/**
	 * A comma typed or pasted ends a chip. It is read from the text being inserted, not
	 * from keydown: Android keyboards report most keys to keydown as "Unidentified"
	 * (keyCode 229), so a `,` there was never seen. Handled before the insertion, so a
	 * draft at `maxlength` still takes the comma. Text an IME is still composing is left
	 * alone until compositionend.
	 */
	function handleChipBeforeInput(e: InputEvent) {
		const data = e.data;
		if (e.isComposing || !data || !CHIP_SEPARATOR.test(data)) return;
		const el = e.currentTarget as HTMLInputElement;
		const text = el.value;
		const start = el.selectionStart ?? text.length;
		const end = el.selectionEnd ?? text.length;
		e.preventDefault();
		splitDraft(text.slice(0, start) + data + text.slice(end), start + data.length);
	}

	function handleChipCompositionEnd(e: CompositionEvent) {
		const el = e.currentTarget as HTMLInputElement;
		if (CHIP_SEPARATOR.test(el.value))
			splitDraft(el.value, el.selectionStart ?? el.value.length);
	}

	/** A chip's text as the field would hold it: masked, and cut to `maxlength`. */
	function fitChipText(text: string) {
		const fitted = mask ? applyMask(typedChars(text)) : text;
		return maxlength ? fitted.slice(0, maxlength) : fitted;
	}

	/**
	 * Every comma-ended piece of `text` becomes a chip; the text after the last comma
	 * stays as the draft, with the caret where it was in it (`caret` is its index in
	 * `text`).
	 */
	function splitDraft(text: string, caret: number) {
		const pieces = text.split(CHIP_SEPARATOR);
		const rest = pieces.pop() ?? '';
		addChips(pieces.map((piece) => fitChipText(piece.trim())));
		const trimmed = rest.trimStart();
		const draft = fitChipText(trimmed);
		const caret_in_rest = caret - (text.length - trimmed.length);
		chip_input_value = draft;
		// Written to the field as well: the draft state may not have changed (a comma
		// typed into an empty draft), and then the field would keep the comma
		if (field_element instanceof HTMLInputElement) {
			field_element.value = draft;
			if (field_element === document.activeElement) {
				const at = mask
					? draft.length
					: Math.max(0, Math.min(caret_in_rest, draft.length));
				field_element.setSelectionRange(at, at);
			}
		}
		filterForDraft(draft);
	}

	function handleChipKeyDown(e: KeyboardEvent) {
		/* Enter that only confirms an IME composition belongs to the IME. Safari sends
		   that keydown after compositionend, so only its keyCode (229) gives it away. */
		if (e.isComposing || e.keyCode === 229) return;
		if (reopenSuggestions(e)) return;
		/* With the autocomplete panel showing, navigation keys go to the panel and
		   Enter picks the highlighted suggestion; text matching no suggestion
		   falls back to a raw chip. */
		if (ac_shown) {
			if (e.key === 'Enter') {
				e.preventDefault();
				const opt = ac_options[ac_highlighted];
				if (ac_highlighted >= 0 && opt) {
					selectAutocompleteOption(opt);
				} else {
					addChip();
				}
				return;
			}
			if (['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(e.key)) {
				handleKeyDown(e);
				return;
			}
		}
		if (e.key === 'Enter') {
			e.preventDefault();
			addChip();
		} else if (e.key === 'Backspace' && chip_input_value === '' && chip_list.length > 0) {
			removeChip(chip_list.length - 1);
		}
	}

	/** Adds each piece as a chip, skipping empty ones and chips already there, as one change. */
	function addChips(pieces: string[]) {
		if (effectively_disabled || readonly) return;
		const next = [...chip_list];
		for (const piece of pieces) {
			const chip = piece.trim();
			if (chip && !next.includes(chip)) next.push(chip);
		}
		if (next.length === chip_list.length) return;
		value = next;
		if (form_ctx && name) form_ctx.setValue(name, value);
		reparseIfErrored();
		oninput?.({ value });
		commitChange({ value });
	}

	/** Leaving the field turns a half-typed draft into a chip, so it isn't lost. */
	function handleChipBlur(e: FocusEvent) {
		addChip();
		handleBlur(e);
	}

	function addChip() {
		if (effectively_disabled || readonly) return;
		if (!chip_input_value.trim()) return;
		addChips([chip_input_value]);
		chip_input_value = '';
	}

	function removeChip(index: number) {
		if (effectively_disabled || readonly) return;
		value = chip_list.filter((_, i) => i !== index);
		if (form_ctx && name) form_ctx.setValue(name, value);
		reparseIfErrored();
		oninput?.({ value });
		commitChange({ value });
	}

	/** A chip's remove button. When it had keyboard focus, focus moves to the
	 *  next chip's remove button, or to the text field after the last chip. */
	function removeChipFrom(index: number, e: MouseEvent) {
		const button = e.currentTarget as HTMLElement;
		const had_focus = button === document.activeElement;
		removeChip(index);
		if (!had_focus) return;
		const buttons = Array.from(
			button.closest('.chips')?.querySelectorAll<HTMLButtonElement>('.chip-remove') ?? [],
		);
		const next = buttons[buttons.indexOf(button as HTMLButtonElement) + 1];
		(next ?? field_element)?.focus();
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

	/* ---- Autocomplete keyboard ---- */
	/** ArrowDown brings back suggestions closed with Escape (the ARIA combobox pattern). */
	function reopenSuggestions(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' || ac_open || !has_autocomplete) return false;
		if (e.isComposing || e.keyCode === 229) return false;
		e.preventDefault();
		openAutocomplete();
		return true;
	}

	function handleKeyDown(e: KeyboardEvent) {
		if (reopenSuggestions(e) || !ac_shown) return;
		/* Keys an IME is using to compose (Enter to confirm, arrows through candidates,
		   Escape to cancel) are its own. Safari's confirming Enter comes after
		   compositionend, so only keyCode 229 gives it away. */
		if (e.isComposing || e.keyCode === 229) return;

		switch (e.key) {
			case 'ArrowDown': {
				e.preventDefault();
				const opts = ac_options;
				if (opts.length === 0) break;
				ac_highlighted = ac_highlighted < opts.length - 1 ? ac_highlighted + 1 : 0;
				/* Skip disabled */
				let attempts = 0;
				while (opts[ac_highlighted]?.disabled && attempts < opts.length) {
					ac_highlighted = ac_highlighted < opts.length - 1 ? ac_highlighted + 1 : 0;
					attempts++;
				}
				scrollAcHighlightedIntoView();
				break;
			}
			case 'ArrowUp': {
				e.preventDefault();
				const opts = ac_options;
				if (opts.length === 0) break;
				ac_highlighted = ac_highlighted > 0 ? ac_highlighted - 1 : opts.length - 1;
				let attempts = 0;
				while (opts[ac_highlighted]?.disabled && attempts < opts.length) {
					ac_highlighted = ac_highlighted > 0 ? ac_highlighted - 1 : opts.length - 1;
					attempts++;
				}
				scrollAcHighlightedIntoView();
				break;
			}
			case 'Enter': {
				// Only a highlighted suggestion takes Enter. With none (still
				// loading, a failed load, every option disabled) it goes on to
				// the form and any keydown listener around the field.
				if (ac_active_id) {
					e.preventDefault();
					selectAutocompleteOption(ac_options[ac_highlighted]);
				}
				break;
			}
			case 'Escape': {
				// The panel is open (checked above): Escape closes it and goes no
				// further, so a surrounding Modal doesn't close too.
				e.preventDefault();
				e.stopPropagation();
				closeAutocomplete();
				break;
			}
			case 'Tab': {
				/* Don't let the open panel capture Tab focus. Hide it
				   synchronously (so it leaves the top layer before the browser
				   resolves Tab navigation) and let the default Tab move focus on
				   to the next field — no preventDefault. */
				closeAutocomplete();
				try {
					dropdown_element?.hidePopover();
				} catch {
					/* already hidden */
				}
				break;
			}
		}
	}

	/* ---- File previews ---- */
	/** The selected files, normalised to an array regardless of `multiple`. */
	const file_list = $derived.by((): File[] => {
		if (!is_file) return [];
		if (Array.isArray(value)) return value.filter((f): f is File => f instanceof File);
		if (value instanceof File) return [value];
		return [];
	});

	/** Object-URL thumbnails for image files, revoked on change/unmount. */
	let file_previews = $state<{ name: string; url: string | null }[]>([]);
	$effect(() => {
		const created: string[] = [];
		file_previews = file_list.map((f) => {
			if (f.type.startsWith('image/')) {
				const url = URL.createObjectURL(f);
				created.push(url);
				return { name: f.name, url };
			}
			return { name: f.name, url: null };
		});
		return () => created.forEach((u) => URL.revokeObjectURL(u));
	});

	/** The value the field started with, which a native form reset goes back to. */
	const default_value = untrack(() => value);

	/* A native reset of a plain <form> puts each native field back to its default
	   attribute, which Svelte never writes: the field showed (and submitted) ''
	   while the value stayed. Go back to the starting value instead, the way a
	   native field goes back to its default, then put the native fields back in
	   step with what shows. */
	$effect(() =>
		onFormReset(wrapper_element, () => {
			if (!context_driven) {
				value = default_value;
				parse_error = undefined;
			}
			ac_open = false;
			flushSync();
			if (multiple && !is_file && !is_color) {
				chip_input_value = '';
				if (field_element instanceof HTMLInputElement) field_element.value = '';
			} else if (is_file) {
				syncFileInput(file_list);
			} else {
				const field = textarea_element ?? field_element;
				if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
					field.value = String(value ?? '');
			}
			const picker =
				wrapper_element?.querySelector<HTMLInputElement>('input[type="color"]');
			if (picker) picker.value = typeof value === 'string' && value ? value : '#000000';
		}),
	);

	/** Whether the clear button should show */
	const show_clear = $derived.by(() => {
		if (!clearable || effectively_disabled || readonly) return false;
		if (multiple) return Array.isArray(value) && value.length > 0;
		/* File inputs carry their own per-file remove buttons. */
		if (is_file) return false;
		if (is_number) return value !== null && value !== undefined;
		return value !== undefined && value !== null && value !== '';
	});

	/** Split an option label into before / match / after, so the match can be
	 *  emphasised. Rendered as text nodes: labels are often server data. */
	function highlightMatch(text: string): { text: string; match: boolean }[] {
		const q = ac_query.trim();
		const idx = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
		if (idx === -1) return [{ text, match: false }];
		return [
			{ text: text.slice(0, idx), match: false },
			{ text: text.slice(idx, idx + q.length), match: true },
			{ text: text.slice(idx + q.length), match: false },
		].filter((part) => part.text);
	}

	/** Counter warning state */
	const counter_state = $derived.by((): 'normal' | 'warning' | 'error' => {
		if (!show_counter || !maxlength) return 'normal';
		const ratio = value_length / maxlength;
		if (ratio >= 1) return 'error';
		if (ratio >= 0.8) return 'warning';
		return 'normal';
	});
</script>

<!-- ================================================================== -->
<!--  TEMPLATE                                                           -->
<!-- ================================================================== -->

<div
	class={['input', `size-${size}`, class_name].filter(Boolean).join(' ')}
	style:width
	class:focused
	class:disabled={effectively_disabled}
	class:readonly
	class:has-error={has_error}
	class:skeleton
	class:dense
	class:comfortable
	class:filled
	class:has-label={!!label}
	class:placeholder-deferred={placeholder_deferred}
	class:has-prefix={!!prefix}
	class:has-suffix={!!suffix}
	class:has-icon={!!icon || is_search}
	class:is-textarea={is_textarea}
	class:is-file={is_file}
	class:is-color={is_color}
	class:multiple
	style:--input-font={size_config.font}
	style:--input-icon-size="{size_config.icon_size}px"
	{@attach tooltip_message ? tooltip(tooltip_message) : () => {}}>
	<!-- Main input wrapper -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="wrapper"
		class:focused
		class:has-error={has_error}
		bind:this={wrapper_element}
		style:anchor-name={has_autocomplete ? ac_anchor_name : undefined}
		ondrop={is_file ? handleFileDrop : undefined}
		ondragover={is_file ? handleFileDragOver : undefined}>
		<!-- Leading icon -->
		{#if icon}
			<span class="icon" aria-hidden="true">
				{@render iconRender(icon)}
			</span>
		{/if}

		<!-- Prefix -->
		{#if prefix}
			<span class="prefix" aria-hidden="true">{prefix}</span>
		{/if}

		<!-- Multiple chips (color keeps its own control; file has its own list) -->
		{#if multiple && !is_file && !is_color}
			<div class="chips">
				{#each chip_list as chip, i (chip)}
					<span
						class="chip"
						in:scale={{ duration: 200, start: 0.6, easing: backOut }}
						out:chipOut={{ duration: 150 }}
						animate:flip={{ duration: 150, easing: quintOut }}>
						<span class="chip-text">{chip}</span>
						<button
							type="button"
							class="chip-remove"
							aria-label="Remove {chip}"
							disabled={effectively_disabled || readonly}
							onpointerdown={(e) => e.preventDefault()}
							onclick={(e) => removeChipFrom(i, e)}
							{@attach ripple({
								enabled: !effectively_disabled && !readonly,
								centered: true,
								opacity: 0.25,
							})}>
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
				<!-- enterkeyhint: Enter adds a chip. Without a hint, Android shows "Next"
				     when another field follows, and that key moves focus without sending
				     any keydown. A tag is not a sentence: no capital at the start of each
				     chip and no autocorrect rewriting it as it ends, unless the app asks. -->
				<input
					type="text"
					class="chip-input"
					bind:this={field_element}
					{id}
					placeholder={native_placeholder}
					disabled={hard_disabled}
					readonly={native_readonly}
					aria-disabled={submitting_aria_disabled}
					{maxlength}
					value={chip_input_value}
					autocomplete={has_autocomplete ? 'off' : undefined}
					role={has_autocomplete ? 'combobox' : undefined}
					aria-expanded={has_autocomplete ? ac_shown : undefined}
					aria-autocomplete={has_autocomplete ? 'list' : undefined}
					aria-controls={has_autocomplete ? `${id}-listbox` : undefined}
					aria-activedescendant={ac_active_id}
					aria-label={label || placeholder || 'Add tag'}
					aria-invalid={has_error || undefined}
					aria-required={required || undefined}
					aria-busy={save.busy || undefined}
					aria-describedby={has_error
						? `${id}-error`
						: description
							? `${id}-description`
							: undefined}
					enterkeyhint="enter"
					inputmode={field_inputmode}
					autocapitalize={autocapitalize ?? 'off'}
					autocorrect="off"
					spellcheck={spellcheck ?? false}
					onfocus={handleFocus}
					onblur={handleChipBlur}
					onbeforeinput={handleChipBeforeInput}
					oninput={handleChipInput}
					oncompositionend={handleChipCompositionEnd}
					onkeydown={(e) => {
						handleChipKeyDown(e);
						onkeydown?.(e);
					}}
					{onkeyup} />
				<!-- `required` as a native constraint: hidden inputs can't carry one, so an
				     invisible, unnamed text input does, filled while there are chips. A form
				     that checks it focuses it, and it hands focus to the field. -->
				{#if required}
					<input
						class="constraint"
						tabindex="-1"
						aria-hidden="true"
						required
						disabled={hard_disabled}
						value={chip_list.length > 0 ? 'filled' : ''}
						data-constraint-for={name}
						onfocus={() => field_element?.focus()} />
				{/if}
			</div>
		{:else if is_textarea}
			<!-- Textarea -->
			<!-- svelte-ignore element_invalid_self_closing_tag -->
			<textarea
				bind:this={textarea_element}
				{id}
				{name}
				class="field"
				placeholder={native_placeholder}
				disabled={hard_disabled}
				readonly={native_readonly}
				aria-disabled={submitting_aria_disabled}
				{required}
				{rows}
				{maxlength}
				{minlength}
				{autocomplete}
				inputmode={field_inputmode}
				{autocapitalize}
				{spellcheck}
				aria-invalid={has_error || undefined}
				aria-required={required || undefined}
				aria-busy={save.busy || undefined}
				aria-describedby={has_error
					? `${id}-error`
					: description
						? `${id}-description`
						: undefined}
				onfocus={handleFocus}
				onblur={handleBlur}
				oninput={handleInput}
				onchange={handleChange}
				{onkeydown}
				{onkeyup}
				value={(value ?? '') as string} />
			{#if !auto_resize}
				<!-- Custom resize handle: sits on the wrapper's corner (the native
				     grip would be inset by the wrapper padding) and draws arcs that
				     follow the wrapper's own corner curve. -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<span
					class="resize-handle"
					class:dragging={resizing}
					aria-hidden="true"
					onpointerdown={handleResizeStart}
					onpointermove={handleResizeMove}
					onpointerup={handleResizeEnd}
					onpointercancel={handleResizeEnd}
					ondblclick={handleResizeReset}>
				</span>
			{/if}
		{:else if is_file}
			<!-- File: hidden native input + visible preview list -->
			<input
				bind:this={file_input_element}
				type="file"
				{name}
				{accept}
				{multiple}
				disabled={effectively_disabled}
				class="file-native"
				aria-hidden="true"
				tabindex={-1}
				onchange={handleFileChange} />
			{#if file_list.length === 0}
				<button
					type="button"
					bind:this={field_element}
					{id}
					class="field file-trigger"
					disabled={effectively_disabled}
					aria-describedby={has_error
						? `${id}-error`
						: description
							? `${id}-description`
							: undefined}
					onfocus={handleFocus}
					onblur={handleBlur}
					onclick={handleFileClick}>
					<span class="file-placeholder">
						{native_placeholder ?? (multiple ? 'Choose files…' : 'Choose file…')}
					</span>
				</button>
			{:else}
				<div class="file-items">
					{#each file_previews as preview, i (preview.name + '-' + i)}
						<span class="file-item">
							<span class="file-thumb">
								{#if preview.url}
									<img src={preview.url} alt="" />
								{:else}
									<svg
										viewBox="0 0 24 24"
										width="100%"
										height="100%"
										fill="none"
										aria-hidden="true">
										<path
											d="M14 3v4a1 1 0 0 0 1 1h4"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round" />
										<path
											d="M5 3h9l5 5v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"
											stroke="currentColor"
											stroke-width="2"
											stroke-linejoin="round" />
									</svg>
								{/if}
							</span>
							<span class="file-item-name">{preview.name}</span>
							<Button
								icon
								dense
								transparent
								class="input-pill-btn"
								aria-label="Remove {preview.name}"
								disabled={effectively_disabled}
								onclick={(e) => removeFileFrom(i, e)}>
								<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
									<path
										d="M18 6L6 18M6 6l12 12"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round" />
								</svg>
							</Button>
						</span>
					{/each}
					{#if multiple}
						<div class="file-add-row">
							<Button
								translucent
								dense
								full_width
								disabled={effectively_disabled}
								onclick={handleFileClick}>
								<svg
									viewBox="0 0 24 24"
									width="15"
									height="15"
									fill="none"
									aria-hidden="true">
									<path
										d="M12 5v14M5 12h14"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round" />
								</svg>
								Add files
							</Button>
						</div>
					{/if}
				</div>
			{/if}
		{:else if is_color}
			<!-- Colour: the swatch overlays the native picker; text shows the value -->
			<span class="color-control">
				<span
					class="color-swatch"
					style:background={typeof value === 'string' && value ? value : '#000000'}
					aria-hidden="true">
				</span>
				<input
					type="color"
					class="color-native"
					value={typeof value === 'string' && value ? value : '#000000'}
					disabled={effectively_disabled}
					aria-label={label || 'Choose colour'}
					oninput={(e) => {
						value = (e.target as HTMLInputElement).value;
						if (form_ctx && name) form_ctx.setValue(name, value);
						oninput?.({ value });
					}}
					onchange={(e) => {
						value = (e.target as HTMLInputElement).value;
						commitChange({ value });
					}}
					onfocus={handleFocus}
					onblur={handleBlur} />
			</span>
			<input
				bind:this={field_element}
				{id}
				{name}
				type="text"
				class="field"
				placeholder={native_placeholder}
				disabled={hard_disabled}
				readonly={native_readonly}
				aria-disabled={submitting_aria_disabled}
				{required}
				value={value ?? ''}
				aria-invalid={has_error || undefined}
				aria-required={required || undefined}
				aria-busy={save.busy || undefined}
				aria-describedby={has_error
					? `${id}-error`
					: description
						? `${id}-description`
						: undefined}
				onfocus={handleFocus}
				onblur={handleBlur}
				oninput={handleInput}
				onchange={handleChange}
				{onkeydown}
				{onkeyup} />
		{:else}
			<!-- Standard input. enterkeyhint: Enter picks the highlighted suggestion.
			     Without a hint, Android shows "Next" when another field follows, and
			     that key sends no keydown. -->
			<input
				bind:this={field_element}
				{id}
				{name}
				type={html_type}
				class="field"
				class:has-autocomplete={has_autocomplete}
				placeholder={native_placeholder}
				disabled={hard_disabled}
				readonly={native_readonly}
				aria-disabled={submitting_aria_disabled}
				{required}
				{maxlength}
				{minlength}
				{pattern}
				{min}
				{max}
				step={is_number ? step : undefined}
				autocomplete={has_autocomplete ? 'off' : autocomplete}
				enterkeyhint={has_autocomplete ? 'enter' : undefined}
				inputmode={field_inputmode}
				{autocapitalize}
				{spellcheck}
				role={has_autocomplete ? 'combobox' : undefined}
				aria-expanded={has_autocomplete ? ac_shown : undefined}
				aria-autocomplete={has_autocomplete ? 'list' : undefined}
				aria-controls={has_autocomplete ? `${id}-listbox` : undefined}
				aria-activedescendant={ac_active_id}
				aria-invalid={has_error || undefined}
				aria-required={required || undefined}
				aria-busy={save.busy || undefined}
				aria-describedby={has_error
					? `${id}-error`
					: description
						? `${id}-description`
						: undefined}
				value={is_number ? (value ?? '') : (value ?? '')}
				onfocus={handleFocus}
				onblur={handleBlur}
				oninput={handleInput}
				onchange={handleChange}
				onkeydown={(e) => {
					if (has_autocomplete) handleKeyDown(e);
					onkeydown?.(e);
				}}
				{onkeyup} />
		{/if}

		<!-- Floating label (notched-outline style) -->
		{#if label}
			<label
				class:floated={label_floated}
				for={id}
				style:--_suffix-inset={suffix_inset === undefined
					? undefined
					: `${suffix_inset}px`}>
				<span class="label-text">
					{label}{#if required}<span class="required-mark" aria-hidden="true">
							*
						</span>{/if}
				</span>
			</label>
		{/if}

		<!-- Suffix -->
		{#if suffix}
			<span class="suffix" aria-hidden="true" bind:this={suffix_element}>{suffix}</span>
		{/if}

		<!-- Number steppers -->
		{#if is_number}
			<div class="steppers">
				<Button
					icon
					transparent
					class="input-icon-btn"
					tabindex={-1}
					aria-label="Decrease"
					disabled={effectively_disabled ||
						(min !== undefined &&
							typeof min === 'number' &&
							typeof value === 'number' &&
							value <= min)}
					onpointerdown={(e: PointerEvent) => startNumberRepeat(e, -1)}
					onclick={(e: MouseEvent) => {
						/* Pointer presses are handled by pointerdown; this catches
						   synthesized clicks (assistive tech), which have detail 0. */
						if (e.detail === 0) stepNumber(-1);
					}}>
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<path
							d="M5 12h14"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round" />
					</svg>
				</Button>
				<Button
					icon
					transparent
					class="input-icon-btn"
					tabindex={-1}
					aria-label="Increase"
					disabled={effectively_disabled ||
						(max !== undefined &&
							typeof max === 'number' &&
							typeof value === 'number' &&
							value >= max)}
					onpointerdown={(e: PointerEvent) => startNumberRepeat(e, 1)}
					onclick={(e: MouseEvent) => {
						if (e.detail === 0) stepNumber(1);
					}}>
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<path
							d="M12 5v14M5 12h14"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round" />
					</svg>
				</Button>
			</div>
		{/if}

		<!-- Password toggle -->
		{#if is_password && show_toggle}
			<Button
				icon
				transparent
				class="input-icon-btn"
				aria-label={password_visible ? 'Hide password' : 'Show password'}
				onclick={handlePasswordToggle}>
				{#if password_visible}
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<path
							d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round" />
						<line
							x1="1"
							y1="1"
							x2="23"
							y2="23"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round" />
					</svg>
				{:else}
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<path
							d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round" />
						<circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2" />
					</svg>
				{/if}
			</Button>
		{/if}

		<!-- Search icon -->
		{#if is_search && !icon}
			<span class="icon search-icon" aria-hidden="true">
				<svg viewBox="0 0 24 24" width="16" height="16" fill="none">
					<circle cx="11" cy="11" r="8" stroke="currentColor" stroke-width="2" />
					<path
						d="M21 21l-4.35-4.35"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round" />
				</svg>
			</span>
		{/if}

		<!-- Clear button -->
		{#if show_clear}
			<Button
				icon
				dense
				transparent
				class="input-icon-btn input-clear-btn"
				tabindex={-1}
				aria-label="Clear"
				onclick={handleClear}>
				<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
					<path
						d="M18 6L6 18M6 6l12 12"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round" />
				</svg>
			</Button>
		{/if}

		<!-- Saving spinner / saved checkmark, for an onchange that returns a promise -->
		<SaveStatus status={save} />

		<!-- Date / time / datetime-local picker icon: replaces the native black
		     ::-webkit-calendar-picker-indicator with a token-tinted icon (a clock
		     for time, a calendar otherwise) that matches the field's other icons.
		     Clicking it reopens the native picker via showPicker(). -->
		{#if is_datelike}
			<Button
				icon
				transparent
				class="input-icon-btn"
				tabindex={-1}
				aria-label="Open picker"
				disabled={effectively_disabled || readonly}
				onclick={openDatePicker}>
				{#if type === 'time'}
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" />
						<path
							d="M12 7.5V12l3 2"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round" />
					</svg>
				{:else}
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<rect
							x="3"
							y="4.5"
							width="18"
							height="16"
							rx="2"
							stroke="currentColor"
							stroke-width="2" />
						<path
							d="M3 9.5h18M8 3v3M16 3v3"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round" />
					</svg>
				{/if}
			</Button>
		{/if}

		<!-- Skeleton shimmer overlay — its own element so the sweep can be
		     clipped to the field's corners without overflow:hidden on the
		     wrapper (which would clip the floating label). -->
		{#if skeleton}
			<span class="skeleton-sweep" aria-hidden="true"></span>
		{/if}
	</div>

	<!-- Password strength indicator -->
	{#if is_password && strength_indicator && typeof value === 'string' && value.length > 0}
		<div class="strength-meter" aria-label="Password strength: {strength_label}">
			<div class="strength-track">
				{#each [1, 2, 3, 4] as segment}
					<div
						class="strength-segment"
						class:active={password_strength >= segment}
						style:background={password_strength >= segment ? strength_color : undefined}>
					</div>
				{/each}
			</div>
			<span class="strength-label" style:color={strength_color}>{strength_label}</span>
		</div>
	{/if}

	<!-- Footer row: error, description, counter -->
	{#if has_error || description || (show_counter && maxlength)}
		<div class="footer">
			{#if has_error && error_message}
				<span class="error" id="{id}-error" role="alert">{error_message}</span>
			{:else if description}
				<span class="description" id="{id}-description">{description}</span>
			{:else}
				<span></span>
			{/if}

			{#if show_counter && maxlength}
				<span
					class="counter"
					class:counter-warning={counter_state === 'warning'}
					class:counter-error={counter_state === 'error'}>
					{value_length}/{maxlength}
				</span>
			{/if}
		</div>
	{/if}

	<!-- Autocomplete dropdown — native popover, CSS anchor positioned (matches Select) -->
	{#if has_autocomplete}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="dropdown"
			class:above={ac_above}
			popover="manual"
			bind:this={dropdown_element}
			role="listbox"
			tabindex="-1"
			id="{id}-listbox"
			style:position-anchor={ac_anchor_name}
			onpointerdown={(e) => e.preventDefault()}>
			{#if ac_loading}
				<div class="status">
					<span class="spinner" aria-hidden="true"></span>
					Loading...
				</div>
			{:else if ac_failed}
				<div class="status failed" role="alert">
					Couldn't load suggestions. Keep typing to try again.
				</div>
			{:else if ac_options.length > 0}
				<List role="none">
					{#each ac_options as opt, i (opt.value)}
						<ListItem
							active={ac_highlighted === i}
							item_role="option"
							item_id="{id}-option-{i}"
							item_selected={ac_highlighted === i}
							disabled={opt.disabled}
							onclick={() => selectAutocompleteOption(opt)}>
							{#if option_snippet}
								{@render option_snippet(opt)}
							{:else}
								<span class="option">
									<span class="option-label">
										{#each highlightMatch(opt.label) as part, p (p)}
											{#if part.match}
												<strong>{part.text}</strong>
											{:else}
												{part.text}
											{/if}
										{/each}
									</span>
									{#if opt.description}
										<span class="option-desc">{opt.description}</span>
									{/if}
								</span>
							{/if}
						</ListItem>
					{/each}
				</List>
			{/if}
		</div>
	{/if}
</div>

<!-- Hidden native inputs for chips-mode form submission (the visible chip
     input has no name; single-value types submit via the named control itself) -->
{#if name && multiple && !is_file}
	{#each chip_list as v (v)}
		<input type="hidden" {name} value={v} />
	{/each}
{/if}

{#snippet iconRender(IconComponent: Component)}
	<IconComponent />
{/snippet}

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

	.input {
		--_font: var(--input-font, var(--control-font-1, 1rem));
		--_icon-size: var(--input-icon-size, 17px);
		/* Height scales off --_font, so the whole control scales from one
		   number. The ratio is the SHARED --control-height-ratio (tokens.css),
		   so a row of controls — Input, Select, Button — lands on the same
		   height. --_font is a length the floated-label maths can divide by. */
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
		--_text: var(--color-text, inherit);
		--_text-muted: var(--color-text-muted, light-dark(hsl(0 0% 46%), hsl(0 0% 62%)));
		--_chip-bg: var(--color-action, hsl(217 75% 52%));
		--_chip-bg-hover: var(--color-action-active, hsl(217 80% 46%));
		--_chip-text: var(--color-action-text, #fff);
		--_duration: 150ms;
		--_ease: var(--ease-in-out, cubic-bezier(0.76, 0, 0.24, 1));
		/* The legacy label glide easing */
		--_ease-label: cubic-bezier(0, 0.54, 0.47, 1);
		/* Snappy ease-out for the panel's expand-in animation (matches Select) */
		--_ease-expand: var(--ease-out-strong, cubic-bezier(0.16, 1, 0.3, 1));

		position: relative;
		width: 100%;
		font-size: var(--_font);
		text-align: left;
	}

	.input.disabled {
		opacity: 0.55;
		pointer-events: none;
	}

	/* Density modifiers swap the shared height ratio (see tokens.css), so a
	   dense Input/Select/Button row also lands on a single height. */
	.input.dense {
		--_field-height: calc(var(--_font) * var(--control-height-ratio-dense, 2.5));
	}
	.input.comfortable {
		--_field-height: calc(var(--_font) * var(--control-height-ratio-comfortable, 3.5));
	}

	/* ================================================================== */
	/*  SKELETON / LOADING                                                 */
	/* ================================================================== */

	/*
	 * The skeleton/loading state renders the real field (label and placeholder
	 * are known up front) so there's no layout shift when it resolves. It is
	 * disabled via `effectively_disabled`; a soft sweeping shimmer signals that
	 * the page isn't ready yet.
	 */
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
	}

	/* ================================================================== */
	/*  WRAPPER                                                            */
	/* ================================================================== */

	.wrapper {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.5em;
		min-height: var(--_field-height);
		/* No top margin: the bordered box IS the control's layout height, so a
		   row of Input/Select/Button top-aligns. The floating label is
		   absolutely positioned and straddles the top border out of flow — it
		   overflows ~0.4em above the box without adding to the layout height. */
		padding: 0 var(--control-pad-x, 1em);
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
		cursor: text;
	}

	/* Filled variant — paint the control surface behind the field. */
	.input.filled .wrapper {
		background: var(--_bg);
	}

	.input.dense .wrapper {
		padding: 0 var(--control-pad-x-dense, 0.75em);
	}
	.input.comfortable .wrapper {
		padding: 0 var(--control-pad-x-comfortable, 1.25em);
	}

	/* The outline is painted by a pseudo-element so the 1px -> 2px focus
	   transition never nudges the field's contents. */
	.wrapper::before {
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

	/* With a label present, the label itself paints the top edge (the notch) */
	.input.has-label .wrapper::before {
		border-top-color: transparent;
	}

	/* Only where there is hover: a touch screen keeps :hover on what was tapped last. */
	@media (hover: hover) {
		.wrapper:hover::before {
			border-color: var(--_border-hover);
			/* Snap the border color in on hover; the base rule eases it back out on leave. */
			transition: none;
		}
		.input.has-label .wrapper:hover::before {
			border-top-color: transparent;
		}
	}

	.wrapper.focused::before {
		border-color: var(--_border-focus);
		border-width: 2px;
		/* Snap the border in on focus (matches the hover rule above); the base
		   rule eases it back out on blur. Without this, keyboard-focus eased the
		   color over --_duration while the width snapped — the same two-rate
		   mismatch the notch fix removed, just on focus instead of hover. */
		transition: none;
	}
	.input.has-label .wrapper.focused::before {
		border-top-color: transparent;
	}

	.wrapper.has-error::before {
		border-color: var(--_border-error);
	}
	.input.has-label .wrapper.has-error::before {
		border-top-color: transparent;
	}

	.input.is-textarea .wrapper {
		align-items: stretch;
		min-height: auto;
	}

	/* ================================================================== */
	/*  INPUT FIELD                                                        */
	/* ================================================================== */

	.field {
		flex: 1;
		min-width: 0;
		border: none;
		outline: none;
		/* The wrapper outline is the focus indicator — neutralise any focus
		   ring a host app applies to bare controls, whichever property it uses:
		   a global `*:focus-visible { box-shadow }` rule, or an `outline` one.
		   Restated on :focus-visible because `.field` beats `*:focus-visible` on
		   specificity today and would stop doing so if either selector moved. */
		box-shadow: none;
		&:focus-visible {
			outline: none;
			box-shadow: none;
		}
		background: transparent;
		font: inherit;
		font-size: var(--_font);
		color: var(--_text);
		padding: 0;
		height: var(--_field-height);
		line-height: var(--_field-height);
	}

	.field::placeholder {
		color: var(--_text-muted);
		opacity: 0.85;
	}

	/* Deferred placeholder: hidden while the label rests in the field, fading
	   in once focus floats the label out of the way. The fade-in is delayed so
	   the label's 200ms glide mostly clears before the placeholder appears;
	   the fade-out is quick and immediate so the two never overlap while the
	   label glides back down on blur. */
	.input.placeholder-deferred :is(.field, .chip-input)::placeholder {
		opacity: 0;
		transition: opacity 80ms ease;
	}
	.input.placeholder-deferred.focused :is(.field, .chip-input)::placeholder {
		opacity: 0.85;
		transition: opacity 150ms ease 100ms;
	}

	/* Textarea specifics. Resizing is handled by the custom .resize-handle —
	   the native grip sits at the textarea's corner, which the wrapper padding
	   pushes ~4px in from the wrapper's actual corner. */
	textarea.field {
		height: auto;
		min-height: var(--_field-height);
		line-height: 1.5;
		resize: none;
		padding: 0.9em 0;
	}

	/*
	 * The handle's grip is two concentric arcs that parallel the wrapper's
	 * bottom-right corner: each pseudo is a box whose bottom-right radius is
	 * the wrapper radius minus its inset, with only the right/bottom borders
	 * painted — so the stroke follows the exact curve of the outline (squircle
	 * included) with short straight tails, like a curved take on the classic
	 * diagonal grip.
	 */
	.resize-handle {
		--_grip: var(--_border-hover);
		position: absolute;
		right: 0;
		bottom: 0;
		width: 20px;
		height: 20px;
		cursor: ns-resize;
		touch-action: none;

		&::before,
		&::after {
			content: '';
			position: absolute;
			right: var(--_inset);
			bottom: var(--_inset);
			border-right: 2.5px solid var(--_grip);
			border-bottom: 2.5px solid var(--_grip);
			border-bottom-right-radius: max(calc(var(--_radius) - var(--_inset)), 2px);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-bottom-right-radius: max(calc(var(--_cr) - var(--_inset)), 2px);
			}
			/* OUT transitions — colors ease away, shapes ease home */
			transition:
				border-color 250ms ease,
				opacity 250ms ease,
				translate 250ms var(--_ease);
		}

		/* Outer arc — always visible */
		&::before {
			--_inset: 3.5px;
			width: 13px;
			height: 13px;
		}

		/* Inner arc — tucked into the corner at rest, fans in on hover */
		&::after {
			--_inset: 7.5px;
			width: 7px;
			height: 7px;
			opacity: 0;
			translate: 3px 3px;
		}

		&.dragging {
			--_grip: var(--_text);

			&::before {
				/* color snaps in; nothing else moves on the outer arc */
				transition: none;
			}
			&::after {
				opacity: 1;
				translate: 0 0;
				/* color snaps in; the fan-in reveal eases in */
				transition:
					opacity 150ms ease,
					translate 150ms var(--_ease);
			}
		}
		@media (hover: hover) {
			&:hover {
				--_grip: var(--_text);

				&::before {
					transition: none;
				}
				&::after {
					opacity: 1;
					translate: 0 0;
					transition:
						opacity 150ms ease,
						translate 150ms var(--_ease);
				}
			}
		}

		&.dragging {
			--_grip: var(--_border-focus);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.resize-handle::before,
		.resize-handle::after {
			transition: none;
		}
	}

	/* Number: hide native spinner */
	input[type='number'].field {
		appearance: textfield;
		-moz-appearance: textfield;
	}
	input[type='number'].field::-webkit-outer-spin-button,
	input[type='number'].field::-webkit-inner-spin-button {
		-webkit-appearance: none;
		margin: 0;
	}

	/* Search: hide native clear */
	input[type='search'].field::-webkit-search-cancel-button {
		-webkit-appearance: none;
	}

	/* Date / time / datetime-local: hide the native picker affordances. The
	   ::-webkit-calendar-picker-indicator is a fixed black glyph that ignores
	   the design tokens, so we render our own token-tinted icon (see the
	   template) and reopen the picker via showPicker(). The inner spinner and
	   clear button are dropped too — the field carries its own clear button and
	   stays keyboard-editable. */
	input[type='date'].field::-webkit-calendar-picker-indicator,
	input[type='time'].field::-webkit-calendar-picker-indicator,
	input[type='datetime-local'].field::-webkit-calendar-picker-indicator {
		display: none;
	}
	input[type='date'].field::-webkit-inner-spin-button,
	input[type='time'].field::-webkit-inner-spin-button,
	input[type='datetime-local'].field::-webkit-inner-spin-button,
	input[type='date'].field::-webkit-clear-button,
	input[type='time'].field::-webkit-clear-button,
	input[type='datetime-local'].field::-webkit-clear-button {
		-webkit-appearance: none;
		display: none;
	}

	/* ================================================================== */
	/*  FLOATING LABEL  (notched outline, legacy-style)                    */
	/* ================================================================== */

	/*
	 * The label spans the full width of the wrapper and paints the top edge
	 * of the outline itself. At rest it is a single continuous border with the
	 * label text centred inside (acting as the placeholder). When floated, the
	 * label's own border disappears and two short "shoulder" segments
	 * (::before / ::after) light up instead, leaving a gap — the notch —
	 * exactly the width of the shrunken label text.
	 */
	label {
		position: absolute;
		inset: 0 0 auto 0;
		display: flex;
		align-items: center;
		/* Fixed to the field's base height so the notch stays pinned to the
		   top edge even when the wrapper grows (wrapping chips, textarea). */
		height: var(--_field-height);
		margin: 0;
		padding: 0;
		box-sizing: border-box;
		border-top: 1px solid var(--_border);
		/* Invisible counterweight to the top border: with border-box sizing the
		   1px top border alone would push the flex-centred resting text 0.5px
		   below the field's true centre. */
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

	/* Notch shoulders — short border runs either side of the label text,
	   pinned to the top edge regardless of where the label text sits. */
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
		   The text's own margin-left keeps it aligned with the field contents. */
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

	/* While resting, a leading icon widens the left shoulder so the label text
	   (acting as the placeholder) clears the icon. Once floated, the shoulder
	   returns to its base width so the notch always sits in the top-left
	   corner — even with an icon or prefix. */
	.input.has-icon label:not(.floated)::before {
		min-width: calc(1em + var(--_icon-size) + 0.5em);
	}
	/* Likewise a suffix widens the right shoulder while resting, so in a narrow
	   field the label text is cut off the field's gap (0.5em) before the suffix
	   instead of running under it. The shoulder's own 0.3em margin is part of that
	   gap. Once floated, the label sits on the top edge, clear of the suffix.
	   Until the suffix is measured (server render), the shoulder keeps 0.5em.
	   The width snaps: eased, the text was visibly cut back after each mount and
	   lagged behind a resize. Floating still eases it (the floated rule's
	   transition governs that way). */
	.input.has-suffix label:not(.floated)::after {
		min-width: calc(var(--_suffix-inset, 0.3em) + 0.2em);
		transition: border-color var(--_duration) var(--_ease);
	}

	.label-text {
		display: flex;
		align-items: center;
		max-width: 100%;
		padding: 0;
		/* Small gap from the left notch shoulder (mirrors the ::after gap on the
		   right); the shoulder is shortened by the same amount so the text stays
		   aligned with the field contents. */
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
			padding 200ms var(--_ease-label),
			margin-left 200ms var(--_ease-label);
	}

	/* --- Floated state ------------------------------------------------- */
	label.floated {
		border-top-color: transparent;
	}
	label.floated::before,
	label.floated::after {
		border-top-color: var(--_border);
	}
	/* Glide from the vertically-centred resting spot up onto the top edge.
	   --_field-height is a plain length, so half of it lands the text exactly on
	   the outline — and transform + font-size both animate smoothly. */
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

	/* --- Textarea: rest the label at the top, straddle the edge on float - */
	.input.is-textarea label {
		align-items: flex-start;
	}
	.input.is-textarea .label-text {
		padding-top: 0.9em;
	}
	.input.is-textarea label.floated .label-text {
		padding-top: 0;
		transform: translateY(-50%);
	}

	/* --- Hover ---------------------------------------------------------- */
	@media (hover: hover) {
		.wrapper:hover label {
			border-top-color: var(--_border-hover);
			/* Snap the notch color in on hover; the base rule eases it back out on leave. */
			transition: color var(--_duration) var(--_ease);
		}
		.wrapper:hover label.floated {
			border-top-color: transparent;
		}
		.wrapper:hover label.floated::before,
		.wrapper:hover label.floated::after {
			border-top-color: var(--_border-hover);
			/* Snap the notch shoulders in on hover; the base rule eases them back out. */
			transition: min-width 200ms var(--_ease-label);
		}
	}

	/* --- Focused -------------------------------------------------------- */
	/* The label's own border-top stays 1px on focus. A focused label is always
	   floated (its own border is then transparent), so thickening it here was
	   invisible yet still grew the label's content box — nudging the notch
	   shoulders and centred text down ~1px. The focus emphasis comes from the
	   notch shoulders (::before/::after) below, which thicken without moving. */
	.wrapper.focused label {
		border-top-color: var(--_border-focus);
		color: var(--_border-focus);
		/* Snap the notch color in on focus (mirrors the hover rule); the text
		   color still eases. The base rule eases both back out on blur. */
		transition: color var(--_duration) var(--_ease);
	}
	.wrapper.focused label.floated {
		border-top-color: transparent;
	}
	.wrapper.focused label::before,
	.wrapper.focused label::after {
		border-top-width: 2px;
	}
	.wrapper.focused label.floated::before,
	.wrapper.focused label.floated::after {
		border-top-color: var(--_border-focus);
		/* Snap the shoulder color in on focus (mirrors the hover rule); keep
		   min-width animating so the notch still opens smoothly. */
		transition: min-width 200ms var(--_ease-label);
	}

	/* --- Error ---------------------------------------------------------- */
	.wrapper.has-error label {
		border-top-color: var(--_border-error);
		color: var(--_border-error);
	}
	.wrapper.has-error label.floated {
		border-top-color: transparent;
	}
	.wrapper.has-error label.floated::before,
	.wrapper.has-error label.floated::after {
		border-top-color: var(--_border-error);
	}

	.required-mark {
		color: var(--_border-error);
		margin-left: 0.1em;
	}

	/* ================================================================== */
	/*  ICONS & PREFIX / SUFFIX                                            */
	/* ================================================================== */

	.icon {
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--_text-muted);
		flex-shrink: 0;
		width: var(--_icon-size);
		height: var(--_icon-size);
		transition: color var(--_duration) var(--_ease);
	}

	.wrapper.focused .icon {
		color: var(--_border-focus);
	}
	.wrapper.has-error .icon {
		color: var(--_border-error);
	}

	.search-icon {
		order: -1;
	}

	.prefix,
	.suffix {
		flex-shrink: 0;
		color: var(--_text-muted);
		font-size: 0.92em;
		user-select: none;
		white-space: nowrap;
	}

	.suffix {
		order: 1;
	}

	/* The save spinner/checkmark sits last, at the field's trailing edge */
	.wrapper :global(.save-status) {
		order: 3;
	}

	/* ================================================================== */
	/*  IN-FIELD BUTTONS  (@delightstack Button, scaled to fit)            */
	/* ================================================================== */

	/*
	 * The clear, password-toggle, stepper and remove controls are all
	 * <Button> instances. Button's icon mode is sized in `em` (4em square),
	 * so a font-size keyed off --_font scales them to fit the field without
	 * reaching into Button's internals.
	 */
	.input :global(.button.input-icon-btn) {
		font-size: calc(var(--_font) * 0.5);
		flex-shrink: 0;
		/* Pin to the legacy 4em square (relative to the reduced font above) so
		   the in-field buttons stay sized to the field, independent of the
		   control-height-based default for standalone icon buttons. */
		width: 4em;
		height: 4em;
	}
	.input :global(.button.input-pill-btn) {
		font-size: calc(var(--_font) * 0.35);
		flex-shrink: 0;
		width: 4em;
		height: 4em;
	}

	/* The trailing icon button pulls into the end padding so its icon sits as
	   far from the right edge as from the top and bottom: the 4em button is
	   2× the field font, so its icon is (height − 2em) / 2 from the top and
	   bottom edges but pad-x + that from the right edge. Half the field font
	   evens it out at every density (each pads 0.5em more than it insets
	   vertically). Not when a suffix, the steppers or the save status
	   follow it (the screen-reader-only text after it doesn't count). */
	.wrapper:not(:has(> .suffix, > .steppers))
		> :global(
			.button.input-icon-btn:nth-last-child(1 of :not(.visually-hidden, .skeleton-sweep))
		) {
		margin-inline-end: calc(var(--_font) * -0.5);
	}

	/* The clear button fades in on hover/focus of the field. */
	.input :global(.button.input-clear-btn) {
		opacity: 0;
		transition: opacity var(--_duration) var(--_ease);
	}
	.wrapper.focused :global(.button.input-clear-btn) {
		opacity: 1;
	}
	@media (hover: hover) {
		.wrapper:hover :global(.button.input-clear-btn) {
			opacity: 1;
		}
	}

	/* ================================================================== */
	/*  NUMBER STEPPERS                                                    */
	/* ================================================================== */

	/* The stepper pair sits after the suffix. The buttons keep their full-size
	   (4em, ~field-height) touch targets but pull together and into the field's
	   end padding with negative margins, so the pair's visual footprint stays
	   compact. */
	.steppers {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 0;
		flex-shrink: 0;
		order: 2;
		/* Leaves the last arrow as far from the right edge as from the top and
		   bottom (the buttons' own -0.5em inline margins pull it the rest of
		   the way). */
		margin-right: -0.25em;
	}
	.steppers :global(.button.input-icon-btn) {
		margin-inline: -0.5em;
	}
	/* The leading edge backs off only slightly — a strong pull there would
	   drag the hit target over the field's text/clear button. */
	.steppers :global(.button.input-icon-btn:first-child) {
		margin-inline-start: -0.2em;
	}

	/* A thin divider sets the steppers off from the suffix — only needed when
	   a suffix is present; without one the field reads cleaner divider-free. */
	.input.has-suffix .steppers::before {
		content: '';
		align-self: center;
		width: 1px;
		height: 1.5em;
		/* Clears the first stepper's negative leading margin (-0.2em at half
		   font = 0.1em here) plus the original 0.35em breathing room */
		margin-right: 0.45em;
		background: var(--_border);
	}

	/* ================================================================== */
	/*  COLOR INPUT                                                        */
	/* ================================================================== */

	.color-control {
		position: relative;
		display: inline-flex;
		flex-shrink: 0;
		width: 1.6em;
		height: 1.6em;
	}

	.color-swatch {
		width: 100%;
		height: 100%;
		border-radius: var(--radius-md, 5px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 5px) * var(--squircle-ratio, 2));
		}
		border: 1px solid var(--_border);
		pointer-events: none;
	}

	/* The real <input type=color> sits invisibly over the swatch, so a click
	   anywhere on it opens the native picker anchored at the swatch. */
	.color-native {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		padding: 0;
		border: none;
		opacity: 0;
		cursor: pointer;
	}
	.color-native:disabled {
		cursor: not-allowed;
	}

	/* ================================================================== */
	/*  FILE INPUT                                                         */
	/* ================================================================== */

	.file-native {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		border: 0;
		padding: 0;
		margin: -1px;
	}

	.file-trigger {
		cursor: pointer;
		text-align: left;
	}

	.file-placeholder {
		color: var(--_text-muted);
		opacity: 0.85;
	}

	.file-items {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4em;
		flex: 1;
		min-width: 0;
		padding: 0.4em 0;
	}
	.input.has-label .file-items {
		padding-top: 0.6em;
	}

	.file-item {
		display: inline-flex;
		align-items: center;
		gap: 0.5em;
		max-width: 100%;
		padding: 0.25em 0.3em;
		border-radius: var(--radius-md, 6px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 6px) * var(--squircle-ratio, 2));
		}
		background: var(--_panel-hover);
	}

	.file-thumb {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 2em;
		height: 2em;
		flex-shrink: 0;
		overflow: hidden;
		border-radius: var(--radius-sm, 4px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-sm, 4px) * var(--squircle-ratio, 2));
		}
		background: var(--_bg);
		color: var(--_text-muted);
	}
	.file-thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.file-thumb svg {
		width: 62%;
		height: 62%;
	}

	.file-item-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.92em;
	}

	/* The "Add files" Button takes a full-width row of its own. */
	.file-add-row {
		flex-basis: 100%;
		width: 100%;
		margin-top: 0.1em;
	}

	/* ================================================================== */
	/*  CHIPS (Multiple mode)                                              */
	/* ================================================================== */

	/* The invisible input that carries `required` as a native constraint. It covers
	   the field, so the browser's message points at it. */
	.constraint {
		position: absolute;
		inset: 0;
		z-index: -1;
		width: 100%;
		height: 100%;
		margin: 0;
		padding: 0;
		border: 0;
		opacity: 0;
		pointer-events: none;
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4em;
		flex: 1;
		min-width: 0;
		/* A one-row field is exactly --_field-height in every density, with the row
		   centered in it, so the resting label, a leading icon and the typed
		   text share one center line (and a dense Input/Select/Button row still
		   lands on one height). Every row is one chip tall (--_chip-height), the
		   text input's too, so wrapped rows sit as far apart as chips do side by
		   side. The padding centers that row; the floor keeps some air at very
		   small height ratios. */
		--_chip-height: calc(var(--_font) * 1.53);
		box-sizing: border-box;
		min-height: var(--_field-height);
		padding-block: max(
			calc(var(--_font) * 1.2 - var(--_chip-height) / 2),
			calc((var(--_field-height) - var(--_chip-height)) / 2)
		);
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.35em;
		box-sizing: border-box;
		height: var(--_chip-height);
		padding: 0 0.3em 0 0.7em;
		border-radius: var(--radius-full, 999px);
		background: var(--_chip-bg);
		color: var(--_chip-text);
		font-size: 0.85em;
		max-width: 100%;
		line-height: 1.4;
		transition:
			background var(--_duration) var(--_ease),
			scale 150ms var(--_ease);
	}

	/* Dense leaves the least room above the row, so slim the chip to keep it
	   clear of the floated label's descenders straddling the top edge. */
	.input.dense .chips {
		--_chip-height: calc(var(--_font) * 1.36);
	}

	.chip:active {
		scale: 0.96;
	}

	.chip-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chip-remove {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.3em;
		height: 1.3em;
		margin: 0;
		padding: 0;
		font: inherit;
		border: none;
		border-radius: var(--radius-full, 999px);
		background: none;
		color: inherit;
		cursor: pointer;
		opacity: 0.75;
		flex-shrink: 0;
		/* Keeps the ripple (z-index -1) above the chip's fill and under the icon */
		isolation: isolate;
		transition:
			opacity var(--_duration) var(--_ease),
			background var(--_duration) var(--_ease);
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
			/* Snap the tint in on hover; keep the opacity reveal eased both ways. */
			transition: opacity var(--_duration) var(--_ease);
		}
	}

	/* The chip is filled with the action colour, so the ring is drawn in the
	   chip's own text colour to stay visible against it. */
	.chip-remove:focus-visible {
		opacity: 1;
		outline: 2px solid currentColor;
		outline-offset: -2px;
	}

	.chip-remove svg {
		width: 0.85em;
		height: 0.85em;
	}

	.chip-input {
		flex: 1;
		min-width: 5em;
		border: none;
		outline: none;
		box-shadow: none;
		background: transparent;
		font: inherit;
		font-size: var(--_font);
		color: var(--_text);
		padding: 0;
		height: 1.9em;
		/* Taller than a chip, for an easy target: what's over hangs into the gaps
		   above and below, which keeps its row one chip tall. */
		margin-block: calc((var(--_chip-height) - 1.9em) / 2);
	}

	.chip-input::placeholder {
		color: var(--_text-muted);
		opacity: 0.85;
	}

	/* ================================================================== */
	/*  PASSWORD STRENGTH                                                  */
	/* ================================================================== */

	.strength-meter {
		display: flex;
		align-items: center;
		gap: 0.5em;
		margin-top: 0.4em;
		padding: 0 0.4em;
	}

	.strength-track {
		display: flex;
		gap: 3px;
		flex: 1;
	}

	.strength-segment {
		height: 3px;
		flex: 1;
		border-radius: 2px;
		background: var(--_border);
		transition: background 300ms var(--_ease);
	}

	.strength-label {
		font-size: 0.75em;
		white-space: nowrap;
		transition: color 300ms var(--_ease);
	}

	/* ================================================================== */
	/*  FOOTER (error, description, counter)                               */
	/* ================================================================== */

	.footer {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.5em;
		margin-top: 0.35em;
		padding: 0 0.5em;
		min-height: 1.2em;
	}

	.error {
		font-size: 0.78em;
		color: var(--color-error-fg, var(--_border-error));
		animation: error-in 200ms var(--_ease);
	}

	@keyframes error-in {
		from {
			opacity: 0;
			transform: translateY(-3px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.description {
		font-size: 0.78em;
		color: var(--_text-muted);
	}

	.counter {
		font-size: 0.74em;
		color: var(--_text-muted);
		margin-left: auto;
		font-variant-numeric: tabular-nums;
		transition: color var(--_duration) var(--_ease);
	}

	.counter.counter-warning {
		color: var(--color-warning, #f59e0b);
	}

	.counter.counter-error {
		color: var(--_border-error);
		font-weight: 600;
	}

	/* ================================================================== */
	/*  AUTOCOMPLETE DROPDOWN  (native popover, CSS anchor positioned)     */
	/* ================================================================== */

	/*
	 * The panel is a native `popover` element placed with CSS anchor
	 * positioning relative to the field — it renders in the top layer (no
	 * clipping, no z-index juggling, no Portal) and matches the Select
	 * component's panel: same width as the field, the same expand-from-the-edge
	 * animation, and the same flip-when-no-room-below behaviour. The rows
	 * themselves are List/ListItem.
	 */
	.dropdown {
		position: fixed;
		top: anchor(bottom);
		bottom: auto;
		left: anchor(left);
		right: auto;
		width: anchor-size(width);
		margin: 0.4em 0 0 0;
		padding: 0;
		box-sizing: border-box;
		max-height: 18em;
		overflow-y: auto;
		/* Border + shadow together: in light mode the shadow lifts the panel and
		   the border is a faint edge; in dark mode --shadow-md is transparent, so
		   the border is what separates the panel from the page. */
		border: 1px solid var(--_border);
		background: var(--_panel);
		color: var(--_text);
		border-radius: calc(var(--radius-lg, 10px) * 1.5);
		/* Keep the native (baseline-styled) thumb clear of the rounded corners.
		   scrollbar-width/scrollbar-color must NOT be set here — they disable the
		   ::-webkit-scrollbar baseline styling in Chromium. */
		--scrollbar-track-inset: calc(var(--radius-xl, 16px) / 2);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-lg, 10px) * 1.5 * var(--squircle-ratio, 2));
			--scrollbar-track-inset: calc(
				var(--radius-lg, 10px) * 1.5 * var(--squircle-ratio, 2) / 2
			);
		}
		overscroll-behavior: contain;
		box-shadow: var(--shadow-md, 0 8px 28px -8px rgb(0 0 0 / 0.3));
		/* Flip above the field when there is no room below */
		position-try-fallbacks: flip-block;
		/* Expand-in from the edge closest to the field — origin flips to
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
	   transitions, so the panel expands/collapses toward the field. */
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

	/* Option content rendered inside each ListItem. ListItem renders a native
	   <button>, whose UA `text-align: center` would otherwise centre the label
	   once `.option` fills the row — pin it back to the start. */
	.option {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1;
		text-align: left;
	}
	.option-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* Emphasise the matched substring (from highlightMatch) */
	.option-label strong {
		color: var(--_border-focus);
		font-weight: 700;
	}
	.option-desc {
		font-size: 0.8em;
		color: var(--_text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Loading / empty status row */
	.status {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5em;
		padding: 0.85em;
		color: var(--_text-muted);
		font-size: 0.9em;
	}

	.status.failed {
		color: var(--color-error-fg, var(--_border-error));
	}

	.spinner {
		display: inline-block;
		width: 14px;
		height: 14px;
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
	/*  SIZE                                                               */
	/* ================================================================== */

	/*
	 * Sizes 0–3 only set --input-font (inline, from size_config). Because the
	 * field height, padding, icon gap and label are all em-based, the whole
	 * component scales from that single font-size — no per-size overrides
	 * needed.
	 */

	/* ================================================================== */
	/*  READONLY                                                           */
	/* ================================================================== */

	.input.readonly .wrapper {
		background: var(--color-bg-disabled, light-dark(hsl(0 0% 96%), hsl(0 0% 13%)));
		cursor: default;
	}
</style>

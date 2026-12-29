<script lang="ts" module>
	/**
	 * Standard Schema interface (v1) — inlined to avoid a hard dependency
	 * on `@standard-schema/spec`. Any Zod, Valibot, or ArkType schema
	 * satisfies this interface.
	 */
	export interface StandardSchema<Input = unknown, Output = Input> {
		readonly '~standard': {
			readonly version: 1;
			readonly vendor: string;
			readonly validate: (
				value: unknown,
			) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
			readonly types?: { readonly input: Input; readonly output: Output } | undefined;
		};
	}

	type StandardSchemaResult<Output> =
		| { readonly value: Output; readonly issues?: undefined }
		| { readonly issues: ReadonlyArray<StandardSchemaIssue> };

	interface StandardSchemaIssue {
		readonly message: string;
		readonly path?:
			| ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>
			| undefined;
	}

	/**
	 * The minimal entity shape the Form's `entity` prop accepts. `EntityState`
	 * from `@delightstack/database` satisfies it, but any object with an
	 * editable `value` and a `save()` works — the interface is structural, so
	 * the components package has no dependency on the database package.
	 */
	export interface FormEntity {
		/** The editable draft the form reads & writes (field names may be dot-notation paths) */
		value: Record<string, unknown>;
		/** Persists the draft; called on submit after validation passes */
		save: () => Promise<unknown>;
		/** Whether a save is in flight (drives the form's submitting state) */
		readonly saving?: boolean;
		/** Whether the draft differs from the persisted state (drives is_dirty) */
		readonly has_changes?: boolean;
		/** Restores the draft to the persisted state (used by form reset) */
		reset?: () => void;
		/** Last save/load error, if the entity tracks one */
		readonly error?: unknown;
	}

	export interface FormContext {
		/** The current form data keyed by field name */
		data: Record<string, unknown>;
		/** Current validation error messages keyed by field name */
		errors: Record<string, string>;
		/** Which fields have been touched (blurred/edited) keyed by field name */
		touched: Record<string, boolean>;
		/** Whether any field has been changed from its initial value */
		is_dirty: boolean;
		/** Whether the form is currently submitting */
		is_submitting: boolean;
		/** Whether the form currently has no validation errors */
		is_valid: boolean;
		/** Whether the whole form is disabled */
		disabled: boolean;
		/** When fields run validation */
		validate_on: 'change' | 'blur' | 'submit';
		/**
		 * Registers a field's element with the form (for focus-on-error).
		 * A field may also register a validator (like the `parse` function from a
		 * database table's form props) — the form runs it alongside the form-level
		 * schema. When both produce an error for the same field, the schema wins.
		 */
		register: (
			name: string,
			element: HTMLElement,
			validator?: (value: unknown) => unknown,
		) => void;
		/** Removes a field from the form when it unmounts */
		unregister: (name: string) => void;
		/** Updates a field's value in the form data */
		setValue: (name: string, value: unknown) => void;
		/**
		 * Reads a field's value from the form data. Resolves dot-notation
		 * names against nested data (a literal flat key wins), so fields work
		 * over both flat data records and nested entity values.
		 */
		getValue: (name: string) => unknown;
		/** Marks a field as touched */
		setTouched: (name: string) => void;
		/** Runs validation for a single field */
		validateField: (name: string) => void;
	}
</script>

<script lang="ts">
	import { setContext, type Snippet } from 'svelte';
	import { resetFormControls } from './form-reset.js';

	const propId = $props.id();

	let {
		/** The form data object (bindable). Ignored when `entity` is set. */
		data = $bindable({}) as Record<string, unknown>,

		/**
		 * An entity to bind the form to (e.g. `db.entity('person', id)` from
		 * `@delightstack/database`). The form edits `entity.value` directly,
		 * derives dirty/submitting state from it, and calls `entity.save()` on
		 * submit once validation passes. Fields spread from `entity.form.field`
		 * need no `bind:value` — values flow through the form context.
		 */
		entity = undefined as FormEntity | undefined,

		/** Any Standard Schema compatible validator (Zod, Valibot, ArkType, etc.) */
		schema = undefined as StandardSchema | undefined,

		/** When to validate fields: 'change', 'blur', or 'submit' */
		validate_on = 'blur' as 'change' | 'blur' | 'submit',

		/** Whether the entire form is disabled */
		disabled = false,

		/** Reset form to initial values after successful submission */
		reset_on_submit = false,

		/** Use compact spacing between child fields */
		dense = false,

		/** Use relaxed spacing between child fields */
		comfortable = false,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Child content */
		children = undefined as Snippet | undefined,

		/** Called on form submission. May return a Promise for automatic loading state */
		onsubmit = undefined as
			| ((detail: {
					data: Record<string, unknown>;
					is_valid: boolean;
			  }) => void | Promise<void>)
			| undefined,

		/** Called when form data changes */
		onchange = undefined as
			| ((detail: {
					data: Record<string, unknown>;
					errors: Record<string, string>;
			  }) => void)
			| undefined,

		/** Called when validation fails on submit, or when `onsubmit` or an entity save rejects */
		onerror = undefined as
			| ((detail: { errors: Record<string, string>; error?: unknown }) => void)
			| undefined,

		/** Called after an entity-backed form saves successfully */
		onsaved = undefined as ((detail: { entity: FormEntity }) => void) | undefined,

		/** Called when the form is reset */
		onreset = undefined as (() => void) | undefined,

		/**
		 * Where a valid submit goes: a SvelteKit form action (`'?/save'`) or any URL.
		 * The form validates first, then submits natively, or through `use:enhance`
		 * when it's attached (`{@attach fromAction(enhance)}`); `onsubmit` isn't
		 * called. For a page's default action, set only `method="post"`.
		 */
		action = undefined as string | undefined,

		/** The submit method; `'post'` when `action` is set */
		method = undefined as 'get' | 'post' | undefined,

		/**
		 * Field errors to show, keyed by field name: those a form action returns
		 * with `fail()`. Each new object replaces the shown errors.
		 */
		errors: errors_prop = undefined as Record<string, string> | undefined,

		/** Other attributes and attachments for the `<form>` element */
		...rest
	} = $props();

	/** The form submits to a URL (an action) instead of calling `onsubmit` */
	const submits_natively = $derived(action !== undefined || method !== undefined);

	/* ------------------------------------------------------------------ */
	/*  Data access                                                        */
	/* ------------------------------------------------------------------ */

	/**
	 * The data prop as state. Bound `$state` comes through as itself; a plain
	 * object (passed without `$state`) is proxied, since field writes into it
	 * would update nothing: no field reading it, no dirty state.
	 */
	// svelte-ignore state_referenced_locally
	let data_state = $state(data);
	$effect.pre(() => {
		data_state = data;
	});

	/** The record the form reads & writes: the entity's draft, or the data prop */
	const form_data = $derived(entity ? entity.value : data_state);

	/**
	 * Reads a (possibly dot-notation) field name from the form data. A literal
	 * flat key wins, then the nested path is walked — so the same field names
	 * work over a flat data record or a nested entity value.
	 */
	function getValueAtPath(record: Record<string, unknown>, name: string): unknown {
		if (name in record) return record[name];
		if (!name.includes('.')) return undefined;
		let current: unknown = record;
		for (const part of name.split('.')) {
			if (!current || typeof current !== 'object') return undefined;
			current = (current as Record<string, unknown>)[part];
		}
		return current;
	}

	/** Writes a (possibly dot-notation) field name, creating nested objects as needed */
	function setValueAtPath(
		record: Record<string, unknown>,
		name: string,
		value: unknown,
	): void {
		if (!name.includes('.') || name in record) {
			record[name] = value;
			return;
		}
		const parts = name.split('.');
		let current = record;
		for (let i = 0; i < parts.length - 1; i++) {
			const part = parts[i];
			if (!current[part] || typeof current[part] !== 'object') {
				current[part] = {};
			}
			current = current[part] as Record<string, unknown>;
		}
		current[parts[parts.length - 1]] = value;
	}

	/* ------------------------------------------------------------------ */
	/*  Internal state                                                     */
	/* ------------------------------------------------------------------ */

	/**
	 * Copies plain objects and arrays all the way down and Dates by their time,
	 * and keeps everything else (Files, Blobs, functions, class instances) by
	 * reference. Neither `structuredClone` nor `$state.snapshot` fits: both make
	 * new File objects, which never equal the originals, and `structuredClone`
	 * throws on a function.
	 */
	function cloneFormValue<T>(value: T): T {
		if (value instanceof Date) return new Date(value.getTime()) as T;
		if (Array.isArray(value)) return value.map((item) => cloneFormValue(item)) as T;
		if (
			value &&
			typeof value === 'object' &&
			Object.getPrototypeOf(value) === Object.prototype
		) {
			const copy: Record<string, unknown> = {};
			for (const [key, item] of Object.entries(value)) copy[key] = cloneFormValue(item);
			return copy as T;
		}
		return value;
	}

	/**
	 * Snapshot of the initial data for dirty tracking and reset (data-prop mode
	 * only). Walks the state itself rather than `$state.snapshot`, so a File in
	 * the data stays the same File and the form starts clean.
	 */
	// svelte-ignore state_referenced_locally
	const initial_snapshot = cloneFormValue(data);

	/**
	 * Whether two form values hold the same data: plain objects and arrays by
	 * their contents, Dates by their time, Files and Blobs by identity, and
	 * everything else with `Object.is`.
	 */
	function isEqual(a: unknown, b: unknown): boolean {
		if (Object.is(a, b)) return true;
		if (a instanceof Date || b instanceof Date) {
			return (
				a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
			);
		}
		if (a instanceof Blob || b instanceof Blob) return false;
		if (Array.isArray(a) || Array.isArray(b)) {
			if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
			return a.every((item, i) => isEqual(item, b[i]));
		}
		if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
		const a_record = a as Record<string, unknown>;
		const b_record = b as Record<string, unknown>;
		// A key set to undefined matches a missing key, as it did in the JSON snapshot
		const keys = new Set([...Object.keys(a_record), ...Object.keys(b_record)]);
		for (const key of keys) {
			if (!isEqual(a_record[key], b_record[key])) return false;
		}
		return true;
	}

	/** Registry of field elements by name */
	let field_elements = new Map<string, HTMLElement>();

	let form_element = $state<HTMLFormElement>();

	/** Registry of field-level validators by name (e.g. table form props' parse) */
	let field_validators = new Map<string, (value: unknown) => unknown>();

	/** Validation errors keyed by field name */
	// svelte-ignore state_referenced_locally
	let errors = $state<Record<string, string>>({ ...errors_prop });
	// A form action's errors arrive as a new object after each submit
	// svelte-ignore state_referenced_locally
	let last_errors_prop = errors_prop;
	$effect.pre(() => {
		if (errors_prop === last_errors_prop) return;
		last_errors_prop = errors_prop;
		errors = { ...errors_prop };
		if (errors_prop) focusFirstError(errors_prop);
	});

	/** Touched state keyed by field name */
	let touched = $state<Record<string, boolean>>({});

	/** Whether the form is currently submitting */
	let is_submitting = $state(false);

	/** Whether the form data has changed (entity dirty state, or snapshot diff) */
	let is_dirty = $derived(
		entity ? (entity.has_changes ?? false) : !isEqual(data_state, initial_snapshot),
	);

	/** Whether the form currently has no validation errors */
	let is_valid = $derived(Object.keys(errors).length === 0);

	/** Whether a submit is in flight (locally tracked, or the entity is saving) */
	let effectively_submitting = $derived(is_submitting || (entity?.saving ?? false));

	/** Whether the form should be effectively disabled (explicit or submitting) */
	let effectively_disabled = $derived(disabled || effectively_submitting);

	/* ------------------------------------------------------------------ */
	/*  Standard Schema validation                                         */
	/* ------------------------------------------------------------------ */

	async function validate(
		values: Record<string, unknown>,
	): Promise<Record<string, string>> {
		const field_errors: Record<string, string> = {};

		// `novalidate` turns off the browser's popup, not its constraints: a
		// `required` or `type="email"` field still reports, as the form's own
		// message. Field validators and the schema below overwrite these.
		for (const element of Array.from(form_element?.elements ?? [])) {
			if (
				(element instanceof HTMLInputElement ||
					element instanceof HTMLSelectElement ||
					element instanceof HTMLTextAreaElement) &&
				(element.name || element.dataset.constraintFor) &&
				element.willValidate &&
				!element.validity.valid
			) {
				// A Select or chips Input carries `required` on an unnamed input that names
				// its field in `data-constraint-for`
				const field = element.name || element.dataset.constraintFor!;
				field_errors[field] ??= element.validationMessage;
			}
		}

		// Field-level validators run next; the form-level schema overwrites any
		// error for the same field below, so the two never conflict — fields the
		// schema doesn't cover keep their field-level error.
		for (const [name, validator] of field_validators) {
			try {
				validator(getValueAtPath(values, name));
			} catch (error) {
				field_errors[name] = error instanceof Error ? error.message : 'Invalid value';
			}
		}

		if (schema) {
			const result = await schema['~standard'].validate(values);
			if (result.issues) {
				for (const issue of result.issues) {
					const path = issue.path
						?.map((p) => (typeof p === 'object' && p !== null && 'key' in p ? p.key : p))
						.join('.');
					if (path) field_errors[path] = issue.message;
				}
			}
		}
		return field_errors;
	}

	async function validateSingleField(name: string): Promise<void> {
		const all_errors = await validate(form_data);
		if (all_errors[name]) {
			errors[name] = all_errors[name];
		} else {
			delete errors[name];
			// Force reactivity by re-assigning
			errors = { ...errors };
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Context methods                                                    */
	/* ------------------------------------------------------------------ */

	function register(
		name: string,
		element: HTMLElement,
		validator?: (value: unknown) => unknown,
	) {
		field_elements.set(name, element);
		if (validator) field_validators.set(name, validator);
	}

	function unregister(name: string) {
		field_elements.delete(name);
		field_validators.delete(name);
		delete errors[name];
		delete touched[name];
	}

	function setValue(name: string, value: unknown) {
		setValueAtPath(form_data, name, value);

		// In 'change' mode, validate on every edit — including the first
		// keystroke, before the field has been blurred. Error display keys off
		// errors[name] (not touched), so this surfaces feedback live as you type.
		if (validate_on === 'change') {
			validateSingleField(name);
		}

		onchange?.({ data: form_data, errors });
	}

	function getValue(name: string): unknown {
		return getValueAtPath(form_data, name);
	}

	function setTouched(name: string) {
		touched[name] = true;

		if (validate_on === 'blur') {
			validateSingleField(name);
		}
	}

	function validateField(name: string) {
		validateSingleField(name);
	}

	/* ------------------------------------------------------------------ */
	/*  Context                                                            */
	/* ------------------------------------------------------------------ */

	// svelte-ignore state_referenced_locally
	const ctx = $state<FormContext>({
		data,
		errors,
		touched,
		is_dirty: false,
		is_submitting: false,
		is_valid: true,
		disabled: false,
		validate_on,
		register,
		unregister,
		setValue,
		getValue,
		setTouched,
		validateField,
	});
	setContext<FormContext>('form', ctx);

	// Keep context in sync with reactive state
	$effect(() => {
		ctx.data = form_data;
		ctx.errors = errors;
		ctx.touched = touched;
		ctx.is_dirty = is_dirty;
		ctx.is_submitting = effectively_submitting;
		ctx.is_valid = is_valid;
		ctx.disabled = effectively_disabled;
		ctx.validate_on = validate_on;
	});

	/* ------------------------------------------------------------------ */
	/*  Auto-focus first error field                                       */
	/* ------------------------------------------------------------------ */

	function focusFirstError(field_errors: Record<string, string>) {
		for (const [name] of field_elements) {
			if (field_errors[name]) {
				const el = field_elements.get(name);
				if (el) {
					el.focus();
					el.scrollIntoView({ behavior: 'smooth', block: 'center' });
				}
				break;
			}
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Form reset                                                         */
	/* ------------------------------------------------------------------ */

	function resetForm() {
		if (entity) {
			entity.reset?.();
		} else {
			data = cloneFormValue(initial_snapshot);
		}
		errors = {};
		touched = {};
		resetFormControls(form_element);
		onreset?.();
	}

	/* ------------------------------------------------------------------ */
	/*  Form submission                                                    */
	/* ------------------------------------------------------------------ */

	/**
	 * Set from the moment a submit starts until it ends, validation included.
	 * `is_submitting` only turns on once `onsubmit` runs, so a second submit
	 * while an async schema still validated (a double click, Enter twice)
	 * validated and submitted again.
	 */
	let submit_in_flight = false;

	/** Set while a validated submit is dispatched again for the action to take */
	let passing_to_action = false;

	/**
	 * Listens in the capture phase so it runs before `use:enhance` (a bubble
	 * listener on the same form): a submit is held back for validation, and only
	 * the validated one, dispatched again, reaches the browser or `enhance`.
	 */
	async function handleSubmit(event: SubmitEvent) {
		if (passing_to_action) return;
		event.preventDefault();
		if (submits_natively) event.stopImmediatePropagation();

		if (submit_in_flight || effectively_submitting) return;
		submit_in_flight = true;
		try {
			await submit(event.submitter);
		} finally {
			submit_in_flight = false;
		}
	}

	/** Submits the validated form to its action, keeping the button that was pressed */
	function submitToAction(submitter: HTMLElement | null) {
		if (!form_element) return;
		passing_to_action = true;
		try {
			// A submitter removed, or no longer this form's, can't be passed on;
			// the form still submits, without its name/value.
			const owner = (submitter as HTMLButtonElement | HTMLInputElement | null)?.form;
			if (submitter?.isConnected && owner === form_element) {
				form_element.requestSubmit(submitter);
			} else {
				form_element.requestSubmit();
			}
		} finally {
			passing_to_action = false;
		}
	}

	async function submit(submitter: HTMLElement | null = null) {
		// Validate all fields
		const field_errors = await validate(form_data);
		errors = field_errors;

		// Mark all registered fields as touched
		for (const [name] of field_elements) {
			touched[name] = true;
		}

		const valid = Object.keys(field_errors).length === 0;

		if (!valid) {
			onerror?.({ errors: field_errors });
			focusFirstError(field_errors);
			return;
		}

		if (submits_natively) {
			// Validation can settle while the first submit event is still being
			// dispatched (its listeners run between microtasks), and the browser
			// ignores a submit requested during that: wait for the next task.
			await new Promise((resolve) => setTimeout(resolve));
			submitToAction(submitter);
			return;
		}

		// Entity-backed submission: optional onsubmit hook (e.g. to massage the
		// draft), then save. The saved entity carries its id (create or update).
		if (entity) {
			// Write each field's PARSED value back into the draft first — parse()
			// normalizes ('' becomes undefined, schema transforms apply), so the
			// entity saves clean data instead of raw input strings.
			for (const [field_name, validator] of field_validators) {
				try {
					setValueAtPath(
						form_data,
						field_name,
						validator(getValueAtPath(form_data, field_name)),
					);
				} catch {
					// Validation above passed; leave the raw value if a validator
					// is non-deterministic
				}
			}
			is_submitting = true;
			try {
				await onsubmit?.({ data: form_data, is_valid: valid });
				await entity.save();
				if (reset_on_submit) resetForm();
				onsaved?.({ entity });
			} catch (error) {
				// The entity tracks the failure on entity.error too (when supported)
				onerror?.({ errors: {}, error });
			} finally {
				is_submitting = false;
			}
			return;
		}

		if (!onsubmit) return;

		let result: void | Promise<void>;
		try {
			result = onsubmit({ data: data_state, is_valid: valid });
		} catch (error) {
			onerror?.({ errors: {}, error });
			return;
		}

		// Promise-aware submission
		if (result && typeof result === 'object' && 'then' in result) {
			is_submitting = true;
			try {
				await result;
				if (reset_on_submit) {
					resetForm();
				}
			} catch (error) {
				onerror?.({ errors: {}, error });
			} finally {
				is_submitting = false;
			}
		} else {
			if (reset_on_submit) {
				resetForm();
			}
		}
	}

	function handleReset(event: Event) {
		event.preventDefault();
		resetForm();
	}
</script>

<!-- novalidate: errors show as the form's own messages (validate reads the
     native constraints), not as the browser's popup, which would also cancel
     the submit before they could show -->
<form
	bind:this={form_element}
	novalidate
	{id}
	class={['form', class_name].filter(Boolean).join(' ')}
	class:dense
	class:comfortable
	class:disabled={effectively_disabled}
	data-disabled={effectively_disabled || undefined}
	{action}
	method={method ?? (action !== undefined ? 'post' : undefined)}
	{...rest}
	onsubmitcapture={handleSubmit}
	onreset={handleReset}>
	{#if children}
		{@render children()}
	{/if}
</form>

<style>
	/* The `.form` class is part of the public surface (consumers target
	   `form.form` via :global) — keep it even though the element is unique. */
	.form {
		display: flex;
		flex-direction: column;
		gap: 1rem;

		&.dense {
			gap: 0.5rem;
		}
		&.comfortable {
			gap: 1.5rem;
		}
		&.disabled {
			opacity: 0.6;
			pointer-events: none;
		}
	}
</style>

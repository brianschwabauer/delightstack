/**
 * Runs `reset` after a native reset of the `<form>` that `element` sits in.
 *
 * A native control goes back to its default when its form resets, but the
 * form controls draw their state from Svelte, not from their native inputs:
 * the browser reset the inputs while the control kept showing (and its hidden
 * inputs kept submitting) the old state. `reset` puts the control back to its
 * default and its native inputs back in step with what it shows.
 *
 * The reset event fires before the browser resets the inputs, so `reset` runs
 * a task later, once the browser is done. A reset the app cancels changes
 * nothing, so `reset` does not run then. Delightstack's `<Form>` cancels the
 * native reset too, resets its own data, then calls `resetFormControls()`, so
 * `reset` runs after that: a control bound to the app's own state goes back
 * to its default, and one bound to the form's data shows that data.
 *
 * Call it from an `$effect` and return what it returns, the cleanup.
 */
export function onFormReset(
	element: HTMLElement | undefined,
	reset: () => void,
): (() => void) | undefined {
	const form =
		element instanceof HTMLInputElement ||
		element instanceof HTMLTextAreaElement ||
		element instanceof HTMLSelectElement ||
		element instanceof HTMLButtonElement
			? element.form
			: element?.closest('form');
	if (!form) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// `<Form>` handles the native reset first, so its controls reset comes
	// before this control hears the (cancelled) native one: it must still run.
	let forced = false;
	const schedule = (run: () => boolean) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			const should_reset = forced || run();
			forced = false;
			if (should_reset) reset();
		});
	};
	const onReset = (e: Event) => schedule(() => !e.defaultPrevented);
	const onControlsReset = () => {
		forced = true;
		schedule(() => true);
	};
	form.addEventListener('reset', onReset);
	form.addEventListener(CONTROLS_RESET_EVENT, onControlsReset);
	return () => {
		clearTimeout(timer);
		form.removeEventListener('reset', onReset);
		form.removeEventListener(CONTROLS_RESET_EVENT, onControlsReset);
	};
}

const CONTROLS_RESET_EVENT = 'delight:reset';

/** Resets every control in `form` that resets through `onFormReset`. */
export function resetFormControls(form: HTMLFormElement | undefined): void {
	form?.dispatchEvent(new Event(CONTROLS_RESET_EVENT));
}

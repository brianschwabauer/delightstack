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
 * a task later, once the browser is done. Delightstack's `<Form>` cancels the
 * reset event and resets its own data, and a cancelled reset changes nothing,
 * so `reset` does not run then.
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
	const onReset = (e: Event) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (!e.defaultPrevented) reset();
		});
	};
	form.addEventListener('reset', onReset);
	return () => {
		clearTimeout(timer);
		form.removeEventListener('reset', onReset);
	};
}

<script lang="ts">
	import Form, { type StandardSchema } from './Form.svelte';
	import Input from './Input.svelte';

	// happy-dom leaves `validationMessage` empty, so `required` alone shows no text
	const schema: StandardSchema = {
		'~standard': {
			version: 1,
			vendor: 'test',
			validate: (value) => {
				const title = (value as { title?: string }).title;
				return title
					? { value }
					: { issues: [{ message: 'Add a title', path: ['title'] }] };
			},
		},
	};

	let {
		errors = undefined,
		onenhancedsubmit,
		onsubmit = undefined,
	}: {
		errors?: Record<string, string>;
		/** Stands in for `use:enhance`: a bubble listener on the form */
		onenhancedsubmit: (event: SubmitEvent) => void;
		onsubmit?: () => void;
	} = $props();

	function enhanceLike(form: HTMLFormElement) {
		form.addEventListener('submit', onenhancedsubmit);
		return () => form.removeEventListener('submit', onenhancedsubmit);
	}
</script>

<Form action="?/save" {schema} {errors} {onsubmit} {@attach enhanceLike}>
	<Input label="Title" name="title" required />
	<button type="submit" name="intent" value="publish">Publish</button>
</Form>

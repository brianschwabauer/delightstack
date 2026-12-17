<script lang="ts">
	import Form from './Form.svelte';
	import FormProbe from './FormProbe.test.svelte';

	let {
		data = undefined,
		onsubmit = undefined,
		onerror = undefined,
		with_required = false,
	}: {
		data?: Record<string, unknown>;
		onerror?: (detail: { errors: Record<string, string> }) => void;
		with_required?: boolean;
		onsubmit?: (detail: {
			data: Record<string, unknown>;
			is_valid: boolean;
		}) => void | Promise<void>;
	} = $props();
</script>

<Form {data} {onsubmit} {onerror}>
	<FormProbe />
	{#if with_required}
		<input name="title" required />
	{/if}
	<button type="submit">Save</button>
</Form>

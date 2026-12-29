<script lang="ts">
	import Form from './Form.svelte';
	import FormProbe from './FormProbe.test.svelte';

	let { due }: { due: Date } = $props();
	// svelte-ignore state_referenced_locally
	let data = $state<Record<string, unknown>>({ due });
	export const read = () => data.due;
	export const setDue = (value: Date) => (data.due = value);
</script>

<Form bind:data>
	<FormProbe />
	<button type="reset">Reset</button>
</Form>

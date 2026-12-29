<script lang="ts">
	import Form from './Form.svelte';
	import FormProbe from './FormProbe.test.svelte';
	import Input, { type InputOption } from './Input.svelte';

	let {
		options,
		onchange,
	}: {
		options: InputOption[];
		onchange: (detail: { value: unknown }) => void;
	} = $props();
	let email = $state('');
	export const read = () => email;
</script>

<Form>
	<FormProbe />
	<Input name="email" label="Email" {options} {onchange} bind:value={email} />
</Form>

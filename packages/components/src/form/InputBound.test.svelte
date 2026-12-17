<script lang="ts">
	import Input from './Input.svelte';

	let { props = {} }: { props?: Record<string, unknown> } = $props();
	let element = $state<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>();
	export const getElement = () => element;
</script>

<Input label="Name" {...props} bind:input_element={element} />

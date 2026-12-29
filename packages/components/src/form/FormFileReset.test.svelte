<script lang="ts">
	import Form from './Form.svelte';
	import FormProbe from './FormProbe.test.svelte';

	let { attachment, extra = {} }: { attachment: File; extra?: Record<string, unknown> } =
		$props();
	// svelte-ignore state_referenced_locally
	let data = $state<Record<string, unknown>>({ attachment, ...extra });
	export const read = () => data.attachment;
	export const setAttachment = (value: File) => (data.attachment = value);
</script>

<Form bind:data>
	<FormProbe />
	<button type="reset">Reset</button>
</Form>

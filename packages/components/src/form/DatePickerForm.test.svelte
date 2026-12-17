<script lang="ts">
	import Form from './Form.svelte';
	import DatePicker from './DatePicker.svelte';

	let { onsubmit }: { onsubmit: (detail: { data: Record<string, unknown> }) => void } =
		$props();
</script>

<Form {onsubmit}>
	<DatePicker label="Start" name="start" required />
	<button type="submit">Save</button>
</Form>

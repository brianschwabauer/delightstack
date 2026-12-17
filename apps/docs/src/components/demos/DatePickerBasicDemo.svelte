<script>
	import { DatePicker } from '@delightstack/components/form';

	let due = $state();
</script>

<div style="width: min(100%, 20rem);">
	<DatePicker label="Due date" bind:value={due} clearable />
</div>

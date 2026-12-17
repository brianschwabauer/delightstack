<script>
	import { DatePicker } from '@delightstack/components/form';

	let stay = $state();
	const today = new Date();
	today.setHours(0, 0, 0, 0);
</script>

<div style="width: min(100%, 20rem);">
	<DatePicker
		label="Check-in – check-out"
		range
		bind:value={stay}
		min={today}
		clearable />
</div>

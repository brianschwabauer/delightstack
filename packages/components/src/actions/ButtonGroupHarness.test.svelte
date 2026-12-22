<!-- Test fixture: a ButtonGroup with three options (excluded from the package) -->
<script lang="ts">
	import Button from './Button.svelte';
	import ButtonGroup from './ButtonGroup.svelte';

	let {
		selectable = false,
		value = undefined as string | undefined,
		onchange = undefined as undefined | ((detail: { value: string | number }) => void),
		label = undefined as string | undefined,
	} = $props();
</script>

<ButtonGroup {selectable} {value} {onchange} aria-label={label}>
	<Button value="day">Day</Button>
	<Button value="week">Week</Button>
	<Button value="month">Month</Button>
</ButtonGroup>

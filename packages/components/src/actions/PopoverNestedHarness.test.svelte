<!-- Test fixture: a Popover opened from inside another (excluded from the package) -->
<script lang="ts">
	import Popover from './Popover.svelte';

	let {
		outer = $bindable(false),
		inner = $bindable(false),
		close_on_escape_key = true,
	} = $props();
	let outer_trigger = $state<HTMLElement>();
	let inner_trigger = $state<HTMLElement>();
</script>

<button class="outer" bind:this={outer_trigger}>Outer</button>
<Popover
	ref_element={outer_trigger}
	open_on_click
	{close_on_escape_key}
	bind:opened={outer}>
	<button class="inner" bind:this={inner_trigger}>Inner</button>
	<Popover ref_element={inner_trigger} open_on_click bind:opened={inner}>Text</Popover>
</Popover>

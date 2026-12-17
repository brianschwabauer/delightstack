<!-- Test fixture: two possible triggers and a click-opened Popover (excluded from the package) -->
<script lang="ts">
	import Popover from './Popover.svelte';

	let {
		opened = $bindable(false),
		close_on_escape_key = true,
		open_on_focus = false,
		trigger = 'first' as 'first' | 'second',
	} = $props();
	let first = $state<HTMLElement>();
	let second = $state<HTMLElement>();
</script>

<button class="first" bind:this={first}>First</button>
<button class="second" bind:this={second}>Second</button>
<Popover
	ref_element={trigger === 'first' ? first : second}
	open_on_click={!open_on_focus}
	{open_on_focus}
	{close_on_escape_key}
	bind:opened>
	<button class="inside">Inside</button>
</Popover>

<!-- Test fixture: a selection List whose rows have values and can be reordered (excluded from the package) -->
<script lang="ts">
	import List from './List.svelte';
	import ListItem from './ListItem.svelte';

	let {
		rows,
		value = $bindable([]),
		onchange = undefined,
	}: {
		rows: string[];
		value?: (string | number)[];
		onchange?: (detail: { value: (string | number)[] }) => void;
	} = $props();
</script>

<List type="checkbox" bind:value {onchange}>
	{#each rows as row (row)}
		<ListItem value={row} description="About {row}">{row}</ListItem>
	{/each}
</List>

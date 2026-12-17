<script lang="ts">
	import Table from './Table.svelte';

	type Row = Record<string, unknown>;
	let { data, row_key }: { data: Row[]; row_key?: string } = $props();
	let selected = $state<Row[]>([]);
</script>

<Table
	{data}
	{row_key}
	columns={[{ key: 'name', label: 'Name' }]}
	selectable
	bind:selected />

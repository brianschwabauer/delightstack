<script>
	import { Tree } from '@delightstack/components/display';

	const flatData = [
		{ id: '1', parent_id: null, label: 'Root' },
		{ id: '2', parent_id: '1', label: 'Child 1' },
		{ id: '3', parent_id: '1', label: 'Child 2' },
		{ id: '4', parent_id: '2', label: 'Grandchild 1' },
		{ id: '5', parent_id: '2', label: 'Grandchild 2' },
		{ id: '6', parent_id: '3', label: 'Grandchild 3' },
	];

	let selected = $state([]);
	let expanded = $state(['1', '2']);
</script>

<Tree data={flatData} selectable bind:selected bind:expanded />

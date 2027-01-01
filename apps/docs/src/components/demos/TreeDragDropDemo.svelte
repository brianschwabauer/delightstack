<script>
	import { Tree } from '@delightstack/components/display';

	let data = $state([
		{
			id: 'documents',
			label: 'Documents',
			allow_children: true,
			children: [
				{ id: 'report', label: 'report.pdf' },
				{ id: 'notes', label: 'notes.txt' },
			],
		},
		{
			id: 'images',
			label: 'Images',
			allow_children: true,
			children: [
				{ id: 'photo1', label: 'photo1.png' },
				{ id: 'photo2', label: 'photo2.jpg' },
			],
		},
		{ id: 'readme', label: 'README.md' },
	]);

	let expanded = $state(['documents', 'images']);
	let lastDrop = $state('');

	/** `nodes` without the ones in `ids` */
	function without(nodes, ids) {
		return nodes
			.filter((n) => !ids.includes(n.id))
			.map((n) => (n.children ? { ...n, children: without(n.children, ids) } : n));
	}

	/** `nodes` with `moved` put before, after or inside the node `target_id` */
	function put(nodes, moved, target_id, position) {
		return nodes.flatMap((n) => {
			if (n.id === target_id) {
				if (position === 'before') return [...moved, n];
				if (position === 'after') return [n, ...moved];
				return [{ ...n, children: [...(n.children ?? []), ...moved] }];
			}
			return n.children
				? [{ ...n, children: put(n.children, moved, target_id, position) }]
				: [n];
		});
	}

	/** A node like `n`, under ids of its own */
	function copyOf(n) {
		const id = crypto.randomUUID();
		return n.children ? { ...n, id, children: n.children.map(copyOf) } : { ...n, id };
	}

	// The tree reports the drop; the app moves (or copies) the nodes in its data.
	function handleDrop({ nodes, target, position, copy }) {
		const ids = nodes.map((n) => n.id);
		data = copy
			? put(data, nodes.map(copyOf), target.id, position)
			: put(without(data, ids), nodes, target.id, position);
		if (position === 'inside' && !expanded.includes(target.id)) {
			expanded = [...expanded, target.id];
		}
		const what = nodes.length === 1 ? `"${nodes[0].label}"` : `${nodes.length} items`;
		lastDrop = `${copy ? 'Copied' : 'Moved'} ${what} ${position} "${target.label}"`;
	}
</script>

<Tree
	{data}
	bind:expanded
	selectable
	multi_select
	draggable
	drag_copies
	ondrop={handleDrop} />

{#if lastDrop}
	<p style="margin-top: 0.5rem; font-size: 0.875rem; opacity: 0.7;">
		{lastDrop}
	</p>
{/if}

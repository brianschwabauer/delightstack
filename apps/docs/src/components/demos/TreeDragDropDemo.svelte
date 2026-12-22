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

	/** `nodes` without the node `id`, and that node */
	function take(nodes, id) {
		let taken;
		const rest = nodes.flatMap((n) => {
			if (n.id === id) {
				taken = n;
				return [];
			}
			if (!n.children) return [n];
			const [children, found] = take(n.children, id);
			taken ??= found;
			return [{ ...n, children }];
		});
		return [rest, taken];
	}

	/** `nodes` with `node` put before, after or inside the node `target_id` */
	function put(nodes, node, target_id, position) {
		return nodes.flatMap((n) => {
			if (n.id === target_id) {
				if (position === 'before') return [node, n];
				if (position === 'after') return [n, node];
				return [{ ...n, children: [...(n.children ?? []), node] }];
			}
			return n.children
				? [{ ...n, children: put(n.children, node, target_id, position) }]
				: [n];
		});
	}

	// The tree reports the drop; the app moves the node in its data.
	function handleDrop({ node, target, position }) {
		const [rest, moved] = take(data, node.id);
		if (!moved) return;
		data = put(rest, moved, target.id, position);
		if (position === 'inside' && !expanded.includes(target.id)) {
			expanded = [...expanded, target.id];
		}
		lastDrop = `Moved "${node.label}" ${position} "${target.label}"`;
	}
</script>

<Tree {data} bind:expanded draggable ondrop={handleDrop} />

{#if lastDrop}
	<p style="margin-top: 0.5rem; font-size: 0.875rem; opacity: 0.7;">
		{lastDrop}
	</p>
{/if}

<script lang="ts">
	import { Badge } from '@delightstack/components/display';

	let tags = $state(['Wholesale', 'Portland', 'Net 30']);
</script>

<div>
	{#each tags as tag (tag)}
		<Badge
			remove_label="Remove {tag}"
			onremove={() => (tags = tags.filter((other) => other !== tag))}>
			{tag}
		</Badge>
	{:else}
		<Badge outline>No tags</Badge>
	{/each}
</div>

<style>
	div {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
</style>

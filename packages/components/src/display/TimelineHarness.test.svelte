<!-- Test fixture: a Timeline with one item per title (excluded from the package) -->
<script lang="ts">
	import Timeline, { TimelineItem } from './Timeline.svelte';

	let { titles = [] as string[] } = $props();
</script>

<Timeline>
	{#each titles as title (title)}
		<TimelineItem {title} />
	{/each}
</Timeline>

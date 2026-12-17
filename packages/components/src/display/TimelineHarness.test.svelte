<!-- Test fixture: a Timeline with one item per title (excluded from the package) -->
<script lang="ts">
	import Timeline, { TimelineItem } from './Timeline.svelte';

	let { titles = [] as string[], dates = [] as string[], horizontal = false } = $props();
</script>

<Timeline {horizontal}>
	{#each titles as title, i (title)}
		<TimelineItem {title} date={dates[i]} />
	{/each}
</Timeline>

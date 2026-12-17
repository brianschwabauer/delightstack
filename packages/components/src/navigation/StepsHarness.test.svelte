<script lang="ts">
	import Steps, { Step } from './Steps.svelte';

	let { current = $bindable(2) }: { current?: number } = $props();
</script>

<Steps bind:current clickable linear={false}>
	<Step title="One" />
	<Step title="Two" />
	<Step title="Three" />
</Steps>

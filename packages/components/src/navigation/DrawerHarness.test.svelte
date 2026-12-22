<!-- Test fixture: a Drawer over a page with a search field (excluded from the package) -->
<script lang="ts">
	import Drawer from './Drawer.svelte';

	let { onclose = undefined as undefined | (() => void) } = $props();
	let open = $state(false);
</script>

<button id="opener" onclick={() => (open = true)}>Open</button>
<input id="search" />
<Drawer bind:open title="Order 1042" {onclose}>Details</Drawer>

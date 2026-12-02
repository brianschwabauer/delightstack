<!-- Test fixture: a List of buttons, a link and a disabled row, plus a text field in a row (excluded from the package) -->
<script lang="ts">
	import List from './List.svelte';
	import ListItem from './ListItem.svelte';

	let { type = 'button' as 'button' | 'text' | 'checkbox' } = $props();
</script>

<List {type}>
	<ListItem>One</ListItem>
	<ListItem disabled>Two</ListItem>
	<ListItem href="/three">Three</ListItem>
	<ListItem>Four</ListItem>
</List>
<input aria-label="Outside" />

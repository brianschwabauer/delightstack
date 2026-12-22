<script lang="ts">
	import { List, ListItem } from '@delightstack/components/display';

	let selected: string[] = $state([]);
</script>

<List type="radio" bind:value={selected}>
	<ListItem value="small">Small</ListItem>
	<ListItem value="medium">Medium</ListItem>
	<ListItem value="large">Large</ListItem>
</List>

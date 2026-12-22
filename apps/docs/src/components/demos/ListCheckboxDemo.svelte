<script lang="ts">
	import { List, ListItem } from '@delightstack/components/display';

	let selected: string[] = $state([]);
</script>

<List type="checkbox" bind:value={selected}>
	<ListItem value="notifications">Notifications</ListItem>
	<ListItem value="email">Email updates</ListItem>
	<ListItem value="sms">SMS Alerts</ListItem>
</List>

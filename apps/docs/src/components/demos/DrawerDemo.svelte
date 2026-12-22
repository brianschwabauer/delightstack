<script lang="ts">
	import { Button } from '@delightstack/components/actions';
	import { Badge, List, ListItem } from '@delightstack/components/display';
	import { Input } from '@delightstack/components/form';
	import { Drawer } from '@delightstack/components/navigation';

	const orders = [
		{ id: '1042', name: 'Hollis Bakery', total: '$96' },
		{ id: '1041', name: 'Quay Street Gym', total: '$140' },
		{ id: '1040', name: 'Juniper & Jay', total: '$320' },
	];
	let open = $state(false);
	let order = $state(orders[0]);
</script>

<List outline style="width: min(100%, 24rem)">
	{#each orders as row (row.id)}
		<ListItem
			description={row.name}
			active={open && order.id === row.id}
			onclick={() => {
				order = row;
				open = true;
			}}>
			Order {row.id}
			{#snippet end()}{row.total}{/snippet}
		</ListItem>
	{/each}
</List>

<Drawer bind:open title="Order {order.id}">
	{#snippet header_end()}<Badge warning>Unpaid</Badge>{/snippet}
	<div>
		<Input label="Customer" value={order.name} />
		<Input label="Total" value={order.total} />
		<Button>Mark as paid</Button>
	</div>
</Drawer>

<style>
	div {
		display: grid;
		justify-items: start;
		gap: 1rem;
	}
</style>

<script>
	import { Checkbox } from '@delightstack/components/form';

	let items = $state([
		{ label: 'Read', checked: true },
		{ label: 'Write', checked: false },
		{ label: 'Execute', checked: false },
	]);

	let allChecked = $derived(items.every((i) => i.checked));
	let someChecked = $derived(items.some((i) => i.checked));

	function handleParentToggle() {
		const newState = !allChecked;
		items = items.map((i) => ({ ...i, checked: newState }));
	}
</script>

<div style="display: flex; flex-direction: column; gap: 0.25rem;">
	<!-- Checked only when every child is: a mixed set shows as indeterminate. (Checked
	     while mixed, a click from mixed checked everything but the app's value stayed
	     true, so Svelte kept the click's local `false` and the box drew unchecked.) -->
	<Checkbox
		checked={allChecked}
		indeterminate={someChecked && !allChecked}
		onchange={handleParentToggle}
		label="Select all permissions" />
	<div style="margin-left: 1.5rem; display: flex; flex-direction: column; gap: 0.25rem;">
		{#each items as item}
			<Checkbox bind:checked={item.checked} label={item.label} />
		{/each}
	</div>
</div>

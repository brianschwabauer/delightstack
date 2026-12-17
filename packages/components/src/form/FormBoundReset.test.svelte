<script lang="ts">
	import Form from './Form.svelte';
	import Input from './Input.svelte';
	import Checkbox from './Checkbox.svelte';

	let { reset_on_submit = false }: { reset_on_submit?: boolean } = $props();
	let email = $state('a@b.co');
	let agree = $state(false);
	let data = $state({ city: 'Paris' });
	export const read = () => ({ email, agree, data: $state.snapshot(data) });
</script>

<Form bind:data {reset_on_submit} onsubmit={() => {}}>
	<Input name="email" label="Email" bind:value={email} />
	<Checkbox name="agree" label="Agree" bind:checked={agree} />
	<Input name="city" label="City" />
	<button type="submit">Save</button>
	<button type="reset">Reset</button>
</Form>

<!-- Test fixture: a RadioGroup with three radios (excluded from the package) -->
<script lang="ts">
	import Radio, { RadioGroup } from './Radio.svelte';

	let {
		value = undefined as string | undefined,
		name = 'choice',
		first_disabled = false,
	} = $props();
</script>

<RadioGroup {name} {value} label="Choice">
	<Radio value="a" label="A" disabled={first_disabled} />
	<Radio value="b" label="B" />
	<Radio value="c" label="C" />
</RadioGroup>

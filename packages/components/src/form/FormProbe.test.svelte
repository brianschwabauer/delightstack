<script lang="ts">
	import { getContext } from 'svelte';
	import type { FormContext } from './Form.svelte';

	const form = getContext<FormContext>('form');
</script>

<output data-dirty={form.is_dirty} data-submitting={form.is_submitting}>
	{String(form.getValue('email') ?? '')}
</output>
<button type="button" onclick={() => form.setValue('email', 'a@b.co')}>Fill</button>

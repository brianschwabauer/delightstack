<!-- Test fixture: raises a toast from an effect (excluded from the package) -->
<script lang="ts">
	import Toaster, { toast } from './Toast.svelte';

	let { message = 'Saved', onrun }: { message?: string; onrun: () => void } = $props();

	$effect(() => {
		onrun();
		toast(message);
	});
</script>

<Toaster duration={60_000} />

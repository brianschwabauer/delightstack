<script lang="ts">
	import BottomSheet from './BottomSheet.svelte';

	let a = $state(false);
	let b = $state(false);
	export function set(next_a: boolean, next_b: boolean) {
		a = next_a;
		b = next_b;
	}
</script>

<BottomSheet bind:open={b}>B</BottomSheet>
<BottomSheet bind:open={a}>A</BottomSheet>

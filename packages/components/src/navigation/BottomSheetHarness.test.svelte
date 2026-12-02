<!-- Test fixture: an opener button and a BottomSheet with a field and a button (excluded from the package) -->
<script lang="ts">
	import type { FocusTrapOptions } from '@delightstack/utilities';
	import BottomSheet from './BottomSheet.svelte';

	let {
		autofocus = false,
		focus_inside = false,
		initial_focus = undefined as FocusTrapOptions['initialFocus'],
	} = $props();
	let open = $state(false);
	let action_el = $state<HTMLButtonElement>();

	// Content that focuses itself as it mounts, the way a search sheet focuses its field
	$effect(() => {
		if (focus_inside && action_el) action_el.focus();
	});
</script>

<button class="opener" onclick={() => (open = true)}>Open</button>
<BottomSheet bind:open aria_label="Sheet" {initial_focus}>
	<!-- svelte-ignore a11y_autofocus -->
	<input class="field" aria-label="Field" {autofocus} />
	<button class="action" bind:this={action_el}>Go</button>
</BottomSheet>

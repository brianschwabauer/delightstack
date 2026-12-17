<script>
	import { tick } from 'svelte';
	import { Callout } from '@delightstack/components/feedback';

	let visible = $state(true);

	let demo_el = $state();

	/** The button goes with the click that brings the callout back: focus moves into it */
	async function reset(e) {
		visible = true;
		await tick();
		demo_el
			?.querySelector('.callout button')
			?.focus(e.detail > 0 ? { focusVisible: false } : {});
	}
</script>

<div style="display: contents" bind:this={demo_el}>
	{#if visible}
		<Callout tip title="Pro tip" dismissible ondismiss={() => (visible = false)}>
			You can use keyboard shortcuts to speed up your workflow.
		</Callout>
	{:else}
		<button
			onclick={reset}
			style="padding: 0.5rem 1rem; border: 1px solid #ccc; border-radius: 6px; background: transparent; cursor: pointer;">
			Show callout again
		</button>
	{/if}
</div>

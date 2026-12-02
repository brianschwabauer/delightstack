<script>
	import { Button, Portal } from '@delightstack/components/actions';

	let open = $state(false);
</script>

<Button onclick={() => (open = !open)}>{open ? 'Hide' : 'Show'} portaled box</Button>

{#if open}
	<Portal>
		<div class="box">I live at the end of &lt;body&gt;</div>
	</Portal>
{/if}

<style>
	.box {
		--radius: var(--radius-lg);
		position: fixed;
		z-index: 100;
		right: var(--space-3);
		bottom: var(--space-3);
		padding: var(--space-2-5) var(--space-3);
		border-radius: var(--radius);
		background: var(--color-surface);
		color: var(--color-text);
		border: 1px solid light-dark(transparent, var(--color-border));
		box-shadow: var(--shadow-md);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius) * var(--squircle-ratio, 2));
		}
	}
</style>

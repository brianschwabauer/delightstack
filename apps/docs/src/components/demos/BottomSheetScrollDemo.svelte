<script lang="ts">
	import { BottomSheet, Button, Input, Toggle } from '@delightstack/components';

	let open = $state(false);
	const SWATCHES = Array.from({ length: 16 }, (_, i) => `oklch(0.72 0.13 ${i * 22})`);
	const FIELDS = ['Width', 'Height', 'Radius', 'Line height', 'Letter spacing', 'Margin'];
</script>

<Button onclick={() => (open = true)}>Open inspector</Button>

<BottomSheet
	bind:open
	title="Shape"
	scroll_in_place
	backdrop={false}
	snap_points={[0.45, 0.92]}
	default_snap={0}>
	<div class="fields">
		<div class="swatches">
			{#each SWATCHES as color (color)}
				<span style:background-color={color}></span>
			{/each}
		</div>
		{#each FIELDS as label (label)}
			<Input {label} value="12" />
		{/each}
		<Toggle label="Keep proportions" />
		<Toggle label="Snap to grid" />
		<Toggle label="Show on every page" />
		<Input label="Name" value="Rounded rectangle" />
		<Button full_width onclick={() => (open = false)}>Done</Button>
	</div>
</BottomSheet>

<style>
	.fields {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 0.25rem 1.25rem 1.25rem;
	}
	.swatches {
		display: flex;
		gap: 0.5rem;
		margin-inline: -1.25rem;
		padding-inline: 1.25rem;
		overflow-x: auto;
		scrollbar-width: none;
		> span {
			flex: none;
			width: 44px;
			height: 44px;
			border-radius: 50%;
		}
	}
</style>

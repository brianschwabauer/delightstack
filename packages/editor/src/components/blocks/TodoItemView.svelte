<script lang="ts">
	import { Checkbox } from '@delightstack/components';
	import type { BlockProps } from '../../types/index.js';

	type TodoAttrs = { checked: boolean; block_id: string | null };

	let { attrs, editable, update_attrs, content }: BlockProps<TodoAttrs> = $props();
</script>

<div class="todo" class:checked={attrs.checked}>
	<span class="box" contenteditable="false">
		<Checkbox
			size="0"
			checked={attrs.checked}
			disabled={!editable}
			onchange={({ checked }) => update_attrs({ checked: Boolean(checked) })} />
	</span>
	<div class="body" {@attach content}></div>
</div>

<style>
	.todo {
		display: flex;
		align-items: flex-start;
	}

	.box {
		flex: 0 0 auto;
		display: grid;
		align-items: center;
		/* As wide as a list's indent, so a to-do's text starts where a bullet's
		   does. */
		inline-size: var(--editor-list-indent, 1.625em);
		/* Center the checkbox on the first line of text */
		block-size: calc(1em * var(--editor-line-height, 1.7));
		user-select: none;
	}

	/* The checkbox is drawn in the middle of its hover circle. The box is what
	   lines up with the text above, not the circle. */
	.box > :global(.checkbox) {
		margin-inline-start: -11px;
	}

	.body {
		flex: 1;
		min-width: 0;

		:global(p) {
			margin: 0;
			transition: color 300ms ease;
		}
	}

	/* The item's own words. A to-do nested in a finished one has its own box
	   to say whether it is done. */
	.checked > .body > :global([data-editor-content] > p) {
		color: var(--color-text-muted, inherit);
		text-decoration: line-through;
		text-decoration-color: color-mix(in oklab, currentColor 50%, transparent);
	}
</style>

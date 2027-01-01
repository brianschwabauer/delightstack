<script lang="ts" generics="O extends DropOutcome">
	/**
	 * What a row drag shows (`RowDrag`): the gap the row would land in, and the row itself, out of
	 * the list and over everything. It springs up from its press, a little larger than the rows
	 * under it, and shrinks back as it lands. Put it in the list, which is its positioned parent.
	 */
	import { SETTLE_MS, type DropOutcome, type RowDrag } from './row-drag.svelte.js';

	let {
		/** The drag it shows */
		drag,

		/** How far each level is in, a CSS length */
		indent = '0px',
	}: {
		drag: RowDrag<O>;
		indent?: string;
	} = $props();

	const row = $derived(drag.state);
	const copy = $derived(row?.copy);
	const refused = $derived(!!row?.outcome?.problem);
	/** How much a press squashes a row this wide, which is where the lift starts */
	const pressed = $derived(row ? Math.max(0.9, 1 - 20 / row.box.width) : 1);

	/** The cursor for the whole page while a row is out (`<svelte:body>` takes no classes) */
	function bodyClass(name: string, on: boolean) {
		if (!on) return;
		document.body.classList.add(name);
		return () => document.body.classList.remove(name);
	}
	$effect(() => bodyClass('delight-row-dragging', drag.active));
	$effect(() => bodyClass('delight-row-copying', drag.active && !!row?.copying));
	$effect(() => bodyClass('delight-row-refused', drag.active && refused));
</script>

{#if row}
	{#if !row.landing}
		<span
			class={['slot', { refused, elsewhere: !!row.over || (row.copying && !row.spot) }]}
			aria-hidden="true"
			style:translate="0 {row.slot.top}px"
			style:height="{row.box.height}px"
			style:margin-left="calc({row.slot.depth} * {indent})">
		</span>
	{/if}
	<div
		class={['ghost', { landing: row.landing, away: row.landing?.away }]}
		popover="manual"
		aria-hidden="true"
		{@attach (el) => (el as HTMLElement).showPopover()}
		style:--settle="{SETTLE_MS}ms"
		style:left="{row.box.left}px"
		style:top="{row.box.top}px"
		style:width="{row.box.width}px"
		style:translate="{row.x}px {row.y}px">
		<div
			class={['lift', { into: !!row.over && !refused, several: row.holds > 0 }]}
			style:--pressed={pressed}>
			<div class="copy" {@attach (el) => copy && el.replaceChildren(copy)}></div>
			<svg class="grip" viewBox="0 0 24 24" width="14" height="14">
				<path
					d="M9 7h.01M15 7h.01M9 12h.01M15 12h.01M9 17h.01M15 17h.01"
					stroke="currentColor"
					stroke-width="2.6"
					stroke-linecap="round" />
			</svg>
			{#if row.holds}
				<span class="holds">+{row.holds}</span>
			{/if}
			{#if row.copying}
				<svg class="plus" viewBox="0 0 18 18" width="18" height="18">
					<path d="M9 5.5v7M5.5 9h7" />
				</svg>
			{/if}
		</div>
	</div>
{/if}

<style>
	/* The gap: where the row lands */
	.slot,
	.ghost {
		--_radius: var(--row-drag-radius, 8px);
		--_face: var(--row-drag-bg, var(--color-surface, light-dark(#fff, #2a2a2a)));
	}

	.slot {
		position: absolute;
		z-index: 0;
		top: 0;
		left: 0;
		right: 0;
		box-sizing: border-box;
		border: 1.5px dashed
			rgb(from var(--color-action-fg, var(--color-action, #1976d2)) r g b / 0.5);
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		background: rgb(
			from var(--color-action-fg, var(--color-action, #1976d2)) r g b / 0.06
		);
		pointer-events: none;
		transition:
			translate 200ms cubic-bezier(0.2, 0.9, 0.25, 1),
			margin-left 200ms cubic-bezier(0.2, 0.9, 0.25, 1),
			opacity 160ms;

		@starting-style {
			opacity: 0;
		}

		/* It goes into a section instead */
		&.elsewhere {
			opacity: 0;
		}

		&.refused {
			border-color: rgb(from var(--color-error, #d32f2f) r g b / 0.55);
			background: none;
		}
	}

	.ghost {
		position: fixed;
		inset: auto;
		box-sizing: border-box;
		margin: 0;
		padding: 0;
		border: none;
		overflow: visible;
		background: none;
		color: inherit;
		font: inherit;
		pointer-events: none;

		&.landing {
			transition:
				translate var(--settle) cubic-bezier(0.2, 0.9, 0.25, 1),
				opacity var(--settle);
		}

		&.away {
			opacity: 0;
		}
	}

	/* It stands over the list by its shadow in light mode, by its edge and a lighter face in dark */
	.lift {
		position: relative;
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		scale: 1.035;
		box-shadow:
			0 0 0 1px light-dark(rgb(0 0 0 / 0.09), rgb(255 255 255 / 0.22)),
			0 2px 5px light-dark(rgb(0 0 0 / 0.1), transparent),
			0 10px 24px light-dark(rgb(0 0 0 / 0.18), transparent);
		transition:
			scale 180ms cubic-bezier(0.2, 0.9, 0.25, 1),
			box-shadow 180ms;
		animation: delight-row-lift 240ms
			var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

		/* Over a section it goes into: it draws in, as if to fit */
		&.into {
			scale: 0.96;
		}

		/* A section brings the rows in it: another card under this one */
		&.several::before {
			content: '';
			position: absolute;
			z-index: -1;
			inset: 5px 6px -4px;
			border-radius: inherit;
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
			}
			background: var(--_face);
			box-shadow: 0 0 0 1px light-dark(rgb(0 0 0 / 0.13), rgb(255 255 255 / 0.22));
			transition: opacity 160ms;
		}
	}

	@keyframes delight-row-lift {
		from {
			scale: var(--pressed) 0.85;
			box-shadow: 0 0 0 1px transparent;
		}
	}

	.landing .lift {
		scale: 1;
		box-shadow: 0 0 0 1px transparent;
		transition:
			scale var(--settle) cubic-bezier(0.2, 0.9, 0.25, 1),
			box-shadow var(--settle);
		animation: none;

		&.several::before {
			opacity: 0;
		}
	}

	/* Its own face, over the card under it */
	.copy {
		border-radius: inherit;
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
		}
		background: var(--_face);

		> :global(*) {
			margin: 0;
			cursor: inherit;
		}

		> :global(* > *) {
			transition: padding-left 200ms cubic-bezier(0.2, 0.9, 0.25, 1) !important;
		}
	}

	.grip {
		position: absolute;
		left: -1px;
		top: 50%;
		translate: 0 -50%;
		color: var(--color-text-muted, light-dark(#666, #aaa));
		transition: opacity 160ms;
	}

	.holds {
		position: absolute;
		right: 8px;
		top: 50%;
		translate: 0 -50%;
		padding: 0.125rem 0.4375rem;
		border-radius: 99px;
		background: var(--color-action, #1976d2);
		color: var(--color-action-text, #fff);
		font-size: 0.6875rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		line-height: 1.3;
		transition: opacity 160ms;
	}

	/* Alt: a copy lands */
	.plus {
		position: absolute;
		left: -7px;
		top: -7px;
		border-radius: 50%;
		background: var(--color-action, #1976d2);
		stroke: var(--color-action-text, #fff);
		stroke-width: 2;
		stroke-linecap: round;
		transition:
			opacity 160ms,
			scale 200ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

		@starting-style {
			opacity: 0;
			scale: 0.4;
		}
	}

	.landing :is(.holds, .grip, .plus) {
		opacity: 0;
	}

	:global(body.delight-row-dragging, body.delight-row-dragging *) {
		cursor: grabbing !important;
		user-select: none;
	}

	:global(body.delight-row-copying, body.delight-row-copying *) {
		cursor: copy !important;
	}

	:global(body.delight-row-refused, body.delight-row-refused *) {
		cursor: no-drop !important;
	}

	@media (prefers-reduced-motion: reduce) {
		.slot,
		.lift,
		.plus,
		.ghost.landing {
			transition: none;
			animation: none;
		}
	}
</style>

<script lang="ts">
	import { untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { Button } from '@delightstack/components';
	import { keymap } from 'prosemirror-keymap';
	import type { Editor } from '../core/editor.svelte.js';
	import { icons } from '../core/icons.js';
	import { portal } from './portal.js';
	import { prefersReducedMotion } from './motion.js';
	import LinkEditor from './LinkEditor.svelte';
	import Toolbar from './Toolbar.svelte';

	interface Props {
		editor: Editor;
	}

	let { editor }: Props = $props();

	// Phones and small tablets — where the floating selection toolbar is
	// fiddly and there's no hover for the gutter affordances
	const small = new MediaQuery('(max-width: 767px)');

	// The bar has to outlive the editor's focus while the user is working in
	// it: pressing a button, or typing in the "+" menu's search field (which
	// takes focus, blurring the editor) — otherwise it unmounts and takes the
	// menu with it.
	let bar_el = $state<HTMLElement | null>(null);
	let focus_inside = $state(false);
	let pressing = $state(false);
	let menu_open = $state(false);

	const visible = $derived(
		small.current &&
			editor.editable &&
			(editor.focused || focus_inside || pressing || menu_open),
	);

	// The selection's own menu is not drawn at this size, so linking lives here
	let link_open = $state(false);
	const can_link = $derived(
		!!editor.schema.marks.link &&
			editor.selection.type === 'text' &&
			!editor.selection.empty,
	);
	$effect(() => {
		if (!can_link || !visible) link_open = false;
	});
	$effect(() => {
		const plugin = keymap({
			'Mod-k': () => {
				if (!small.current || !can_link || !editor.editable) return false;
				link_open = true;
				return true;
			},
		});
		untrack(() => editor.registerPlugins([plugin], { prepend: true }));
		return () => untrack(() => editor.removePlugins([plugin]));
	});

	// Unmounted from outside (viewport grew, editor went read-only) with
	// focus still in it: no focusout arrives, so drop the hold here
	$effect(() => {
		if (!small.current || !editor.editable) {
			focus_inside = false;
			pressing = false;
		}
	});

	function release() {
		if (!pressing) return;
		// After the click that follows this pointerup has opened the menu
		setTimeout(() => (pressing = false));
	}

	// iOS keyboards cover `position: fixed` elements (fixed is laid out
	// against the layout viewport); track the visual viewport and lift the
	// bar to sit on top of the keyboard.
	let keyboard_offset = $state(0);
	$effect(() => {
		const vv = window.visualViewport;
		if (!vv) return;
		const update = () => {
			keyboard_offset = Math.max(
				0,
				Math.round(window.innerHeight - vv.height - vv.offsetTop),
			);
		};
		update();
		vv.addEventListener('resize', update);
		vv.addEventListener('scroll', update);
		return () => {
			vv.removeEventListener('resize', update);
			vv.removeEventListener('scroll', update);
		};
	});

	function slideUp(_node: Element) {
		if (prefersReducedMotion()) return { duration: 0 };
		return {
			duration: 160,
			css: (t: number, u: number) => `opacity: ${t}; translate: 0 ${u * 100}%;`,
		};
	}
</script>

<svelte:window onpointerup={release} onpointercancel={release} />

{#if visible}
	<div
		class="mobile-bar"
		style:transform="translateY(-{keyboard_offset}px)"
		transition:slideUp
		bind:this={bar_el}
		role="presentation"
		onpointerdown={() => (pressing = true)}
		onfocusin={() => (focus_inside = true)}
		onfocusout={(event) => {
			if (
				!(event.relatedTarget instanceof Node) ||
				!bar_el?.contains(event.relatedTarget)
			)
				focus_inside = false;
		}}
		use:portal>
		{#if link_open}
			<LinkEditor {editor} onclose={() => (link_open = false)} />
		{:else}
			{#if can_link}
				<span class="link">
					<Button
						icon
						transparent
						dense
						size="0"
						active={'link' in editor.active_marks}
						aria-label="Link"
						onpointerdown={(event: PointerEvent) => {
							if (event.button !== 0) return;
							event.preventDefault();
							link_open = true;
						}}
						onclick={(event: MouseEvent) => {
							if (event.detail === 0) link_open = true;
						}}>
						{@html icons.link}
					</Button>
				</span>
			{/if}
			<Toolbar
				{editor}
				class="mobile-toolbar"
				onmenutoggle={(open) => (menu_open = open)} />
		{/if}
	</div>
{/if}

<style>
	.mobile-bar {
		position: fixed;
		inset-inline: 0;
		bottom: 0;
		z-index: 40;
		display: flex;
		align-items: center;
		min-block-size: 44px;
		padding-inline: 8px;
		padding-block-end: env(safe-area-inset-bottom, 0px);
		background: var(--color-surface, Canvas);
		border-block-start: 1px solid
			var(--color-border, color-mix(in oklab, currentColor 15%, transparent));

		/* One scrollable row — the toolbar's own chrome is dropped since the
		   bar provides the surface */
		:global(.mobile-toolbar) {
			flex: 1;
			min-inline-size: 0;
			flex-wrap: nowrap;
			overflow-x: auto;
			border: none;
			border-radius: 0;
			background: none;
			padding: 6px 0;

			&::-webkit-scrollbar {
				display: none;
			}
		}

		/* As wide as the toolbar's own buttons are in a full row */
		.link {
			display: flex;
			flex: none;
			inline-size: 1.75rem;
		}

		:global(.link-editor) {
			flex: 1;

			:global(input) {
				flex: 1;
				/* Under 16px iOS zooms the page to the field */
				font-size: 1rem;
			}
		}
	}
</style>

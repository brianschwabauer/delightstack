<script lang="ts">
	import { untrack } from 'svelte';
	import { Button } from '@delightstack/components';
	import type { Editor } from '../core/editor.svelte.js';
	import { icons } from '../core/icons.js';

	interface Props {
		editor: Editor;
		onclose: () => void;
	}

	let { editor, onclose }: Props = $props();

	const error_id = $props.id();

	const existing = $derived.by(() => {
		const link = editor.active_marks.link;
		return link && link !== true && typeof link.href === 'string' ? link.href : '';
	});

	// Seeded once on open — a reactive copy would clobber what the user is
	// typing whenever an unrelated transaction recomputes the active marks
	let href = $state(untrack(() => existing));
	let input = $state<HTMLInputElement | null>(null);
	// Set when the typed URL was refused; cleared as soon as it is edited
	let invalid = $state(false);

	$effect(() => {
		input?.focus();
	});

	function apply() {
		const normalized = normalize(href);
		const link = editor.schema.marks.link;
		const { from, to } = editor.selection;
		if (!link || from === to) return onclose();
		const value = normalized ? editor.validateLink(normalized) : null;
		if (normalized && !value) {
			invalid = true;
			input?.focus();
			return;
		}
		if (value) {
			editor.dispatch(
				editor.state.tr
					.removeMark(from, to, link)
					.addMark(from, to, link.create({ href: value })),
			);
		} else if (existing) {
			// Clearing the field and submitting on an existing link unlinks it
			return remove();
		}
		editor.focus();
		onclose();
	}

	function remove() {
		const link = editor.schema.marks.link;
		const { from, to } = editor.selection;
		if (link) editor.dispatch(editor.state.tr.removeMark(from, to, link));
		editor.focus();
		onclose();
	}

	function normalize(value: string): string | null {
		const trimmed = value.trim();
		if (!trimmed) return null;
		// Add https:// to bare domains, keep relative/anchor/mailto links as-is
		if (/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(trimmed)) return trimmed;
		if (/^[\w-]+(\.[\w-]+)+/.test(trimmed)) return `https://${trimmed}`;
		return trimmed;
	}
</script>

<form
	class="link-editor"
	onsubmit={(event) => {
		event.preventDefault();
		apply();
	}}>
	<input
		type="text"
		placeholder="Paste or type a link…"
		bind:value={href}
		bind:this={input}
		aria-label="Link URL"
		aria-invalid={invalid || undefined}
		aria-errormessage={invalid ? error_id : undefined}
		oninput={() => (invalid = false)}
		onkeydown={(event) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				onclose();
				editor.focus();
			}
		}} />
	<Button
		icon
		transparent
		dense
		size="0"
		type="submit"
		aria-label="Apply link"
		tooltip="Apply">
		{@html icons.check}
	</Button>
	{#if invalid}
		<span class="sr-only" id={error_id} role="alert">This link can’t be used</span>
	{/if}
	{#if existing}
		<Button
			icon
			transparent
			dense
			size="0"
			aria-label="Remove link"
			tooltip="Remove link"
			onpointerdown={(event: PointerEvent) => {
				if (event.button !== 0) return;
				event.preventDefault();
				remove();
			}}
			onclick={(event: MouseEvent) => {
				// Keyboard activation; a pointer press already ran on pointerdown
				if (event.detail === 0) remove();
			}}>
			{@html icons.unlink}
		</Button>
	{/if}
</form>

<style>
	.link-editor {
		display: flex;
		align-items: center;
		gap: 2px;
		color: var(--color-text-muted);
	}

	input {
		inline-size: 14rem;
		padding: 0.375rem 0.5rem;
		border: none;
		background: none;
		color: inherit;
		font: inherit;
		font-size: 0.875rem;
		outline: none;
		border-radius: calc(var(--radius, 8px) / 2);

		/* outline: none needs a replacement for keyboard focus */
		&:focus-visible {
			box-shadow: inset 0 -2px 0 var(--action, var(--color-primary));
		}

		&[aria-invalid='true'] {
			box-shadow: inset 0 -2px 0 var(--color-error, oklch(0.58 0.2 25));
		}

		&::placeholder {
			color: var(
				--color-text-disabled,
				color-mix(in oklab, currentColor 35%, transparent)
			);
		}
	}

	.sr-only {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>

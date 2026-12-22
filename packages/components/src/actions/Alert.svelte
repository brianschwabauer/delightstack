<script lang="ts" module>
	import type { Component } from 'svelte';

	export interface AlertOptions {
		/** The title text shown at the top of the dialog */
		title?: string;
		/** The main message text of the dialog */
		message: string;
		/** Label for the cancel button */
		cancel_text?: string;
		/** Label for the confirm button */
		continue_text?: string;
		/** Whether the confirm action is destructive (styles the confirm button as an error/danger action) */
		destructive?: boolean;
		/** Icon component shown alongside the message */
		icon?: Component<Record<string, never>>;
	}

	/**
	 * Programmatic API: creates an Alert dialog imperatively and returns a Promise
	 * resolving to `true` (confirmed) or `false` (cancelled).
	 */
	export async function alert(options: AlertOptions): Promise<boolean> {
		const { mount, unmount } = await import('svelte');
		const mod = await import('./Alert.svelte');
		const AlertComponent = mod.default;

		return new Promise((resolve) => {
			let container = document.querySelector('.portals');
			if (!container) {
				container = document.createElement('div');
				container.classList.add('portals');
				document.body.appendChild(container);
			}
			const wrapper = document.createElement('div');
			container.appendChild(wrapper);

			let instance: Record<string, unknown>;

			const props = $state({
				open: false,
				title: options.title || 'Confirm',
				message: options.message,
				cancel_text: options.cancel_text || 'Cancel',
				continue_text: options.continue_text || 'Continue',
				destructive: options.destructive || false,
				icon: options.icon,
				oncancel: () => cleanup(false),
				oncontinue: () => cleanup(true),
			});

			function cleanup(result: boolean) {
				resolve(result);
				try {
					unmount(instance);
				} catch {
					// already unmounted
				}
				wrapper.remove();
			}

			instance = mount(AlertComponent, {
				target: wrapper,
				props,
			});

			// Flip open on next frame so the Modal sees the false→true transition and animates in
			requestAnimationFrame(() => {
				props.open = true;
			});
		});
	}
</script>

<script lang="ts">
	import Modal from './Modal.svelte';
	import Button from './Button.svelte';

	const propId = $props.id();
	let {
		/** Controls visibility */
		open = $bindable(false) as boolean,

		/** Alert title */
		title = 'Confirm',

		/** Alert message / question */
		message = '',

		/** Cancel button label */
		cancel_text = 'Cancel',

		/** Confirm button label */
		continue_text = 'Continue',

		/** Style confirm button with error color */
		destructive = false,

		/** Optional icon displayed above the title */
		icon: Icon = undefined as Component<Record<string, never>> | undefined,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Called when Cancel is clicked */
		oncancel = undefined as (() => void) | undefined,

		/** Called when Continue is clicked. The alert closes afterwards; a returned promise
		 * holds it open (Cancel, Escape and the backdrop wait) until it resolves */
		oncontinue = undefined as (() => void | Promise<void>) | undefined,
	} = $props();

	/** The cancel button: the least destructive action, which takes focus as the alert opens
	 * (the ARIA alertdialog pattern) — keyboard focus never stays on the trigger behind it */
	let cancel_button = $state(undefined as HTMLElement | undefined);

	/** Continue's promise is still running: the alert waits for it */
	let pending = $state(false);

	function handleCancel() {
		if (pending) return;
		open = false;
		oncancel?.();
	}

	function handleContinue() {
		const result = oncontinue?.();
		if (!(result instanceof Promise)) {
			open = false;
			return;
		}
		pending = true;
		return result.then(
			() => {
				pending = false;
				open = false;
			},
			(error: unknown) => {
				pending = false;
				throw error;
			},
		);
	}

	/**
	 * Escape and the backdrop close the Modal through here. The Modal also reports
	 * a close once the dialog has gone, which Cancel or the app closing it already
	 * answered, so only an alert that is still open counts as cancelled.
	 */
	function handleClose() {
		if (pending) return false;
		if (open) handleCancel();
		return true;
	}
</script>

<Modal
	bind:open
	title=""
	closable
	disable_close_icon
	width="400px"
	max_width="calc(100vw - 2rem)"
	onclose={handleClose}
	initial_focus={() => cancel_button}
	{id}
	role="alertdialog"
	aria-labelledby={title ? `${id}-title` : undefined}
	aria-describedby={message ? `${id}-message` : undefined}
	class="alert-modal {class_name}">
	<div class="alert">
		{#if Icon}
			<div class="icon" class:destructive>
				<Icon />
			</div>
		{/if}
		{#if title}
			<h3 id="{id}-title">{title}</h3>
		{/if}
		{#if message}
			<p id="{id}-message">{message}</p>
		{/if}
		<div class="actions">
			<Button error={destructive} full_width onclick={handleContinue}>
				{continue_text}
			</Button>
			<Button
				translucent
				full_width
				disabled={pending}
				onclick={handleCancel}
				bind:button_element={cancel_button}>
				{cancel_text}
			</Button>
		</div>
	</div>
</Modal>

<style>
	.alert {
		text-align: center;
		/* None below: the buttons keep the same space under them as beside them */
		padding-top: 0.5rem;
	}

	.icon {
		display: flex;
		justify-content: center;
		margin-bottom: 0.75rem;
		color: var(--color-text-muted);
		font-size: 2rem;

		&.destructive {
			color: var(--color-error-fg, var(--color-error));
		}
	}

	/* One step under the Modal title (1.5rem) — a compact dialog, but still
	   clearly a dialog title rather than a bold line of body copy. */
	h3 {
		font-size: var(--text-xl, 1.25rem);
		letter-spacing: var(--tracking-tight, -0.02em);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text);
		margin: 0 0 0.5rem;
	}

	p {
		font-size: var(--text-base, 1rem);
		color: var(--color-text-muted);
		line-height: var(--leading-relaxed, 1.75);
		margin: 0;
	}

	.actions {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding-top: 1.5rem;
	}
</style>

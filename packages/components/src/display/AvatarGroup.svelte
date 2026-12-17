<script lang="ts" module>
	export interface AvatarData {
		/** Image URL for the avatar (falls back to initials from `name` if omitted) */
		src?: string;
		/** The person's name — used for initials, tooltip, and alt text */
		name: string;
		/** Optional link — makes the avatar clickable */
		href?: string;
	}
</script>

<script lang="ts">
	import { flushSync } from 'svelte';
	import Avatar from './Avatar.svelte';
	import { ripple, tooltip } from '@delightstack/utilities';
	import { scale } from 'svelte/transition';
	import { backOut, cubicOut } from 'svelte/easing';

	const propId = $props.id();

	let {
		/** Array of avatar data */
		avatars = [] as AvatarData[],

		/** Maximum visible avatars */
		max = 5,

		/** Avatar size preset */
		size = '1' as '0' | '1' | '2' | '3' | '4' | '5',

		/** Overlap ratio (0-1) */
		overlap = 0.25,

		/** Stack direction */
		direction = 'right' as 'left' | 'right',

		/** Ring color around each avatar */
		ring_color = 'var(--color-bg)' as string,

		/** Click overflow to reveal all */
		expandable = false,

		/** Show loading skeleton */
		skeleton = false,

		/** Number of skeleton circles */
		skeleton_count = 4,

		/** Individual avatar clicked */
		onclick = undefined as
			| ((payload: { avatar: AvatarData; index: number }) => void)
			| undefined,

		/** Overflow indicator clicked */
		onoverflowclick = undefined as
			| ((payload: { remaining: AvatarData[] }) => void)
			| undefined,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',
	} = $props();

	const size_map: Record<string, number> = {
		'0': 24,
		'1': 32,
		'2': 40,
		'3': 56,
		'4': 80,
		'5': 120,
	};

	const font_map: Record<string, string> = {
		// "+3" stays legible: 10/11/12px floors at the small sizes (was 8/10px).
		'0': '0.625rem',
		'1': '0.6875rem',
		'2': '0.75rem',
		'3': '0.875rem',
		'4': '1.125rem',
		'5': '1.5rem',
	};

	let is_expanded = $state(false);
	let group_el = $state<HTMLDivElement | undefined>(undefined);

	const avatar_size = $derived(size_map[size] || 32);
	const overlap_px = $derived(Math.round(avatar_size * overlap));
	const effective_max = $derived(is_expanded ? avatars.length : max);
	const visible_avatars = $derived(avatars.slice(0, effective_max));
	const remaining_avatars = $derived(avatars.slice(effective_max));
	const overflow_count = $derived(remaining_avatars.length);
	const has_overflow = $derived(overflow_count > 0);

	function handleAvatarClick(avatar: AvatarData, index: number) {
		onclick?.({ avatar, index });
	}

	function handleOverflowClick(e: Event) {
		const overflow_el = e.currentTarget as HTMLElement;
		const shown = visible_avatars.length;
		const had_focus = overflow_el === document.activeElement;
		if (expandable) {
			is_expanded = !is_expanded;
		}
		onoverflowclick?.({ remaining: remaining_avatars });
		if (had_focus) keepFocus(overflow_el, shown);
	}

	/**
	 * Revealing every avatar removes the "+N" button, and with it the focus, which
	 * dropped on the page. Focus goes to the first revealed avatar when it can take
	 * focus (a link or a button), else to the group itself.
	 */
	function keepFocus(overflow_el: HTMLElement, shown: number) {
		flushSync();
		if (!group_el || overflow_el.isConnected) return;
		const active = document.activeElement;
		if (active && active !== document.body) return;
		const revealed = group_el.querySelectorAll(
			':scope > .wrapper:not(.overflow-wrapper)',
		)[shown];
		const target = revealed?.querySelector<HTMLElement>('a[href], [tabindex="0"]');
		if (target) return target.focus();
		group_el.tabIndex = -1;
		group_el.focus();
	}

	function handleOverflowKeyDown(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			handleOverflowClick(e);
		}
	}
</script>

<div
	{id}
	class={['avatar-group', `direction-${direction}`, class_name].filter(Boolean).join(' ')}
	style:--avatar-size="{avatar_size}px"
	style:--overlap="{overlap_px}px"
	style:--ring-color={ring_color}
	style:--overflow-font={font_map[size] || '0.625rem'}
	role="group"
	aria-label="Avatar group"
	bind:this={group_el}>
	{#if skeleton}
		{#each { length: skeleton_count } as _, i}
			<!-- --shimmer-delay inherits down to the Avatar skeleton's animating
			     ::after, staggering the shimmer into a wave across the stack. -->
			<div
				class="wrapper"
				style:z-index={direction === 'right' ? skeleton_count - i : i + 1}
				style:--shimmer-delay="{i * 120}ms">
				<Avatar {size} skeleton ring {ring_color} />
			</div>
		{/each}
	{:else}
		{#each visible_avatars as avatar, i}
			<div
				class="wrapper"
				class:interactive={!!onclick}
				style:z-index={direction === 'right' ? avatars.length - i : i + 1}
				{@attach tooltip(avatar.name)}
				in:scale|local={{
					start: 0.3,
					opacity: 0,
					duration: 300,
					delay: Math.max(0, Math.min(i - max, 20) * 30),
					easing: backOut,
				}}
				out:scale|local={{
					start: 0.4,
					opacity: 0,
					duration: 200,
					delay: Math.max(0, visible_avatars.length - 1 - i) * 30,
					easing: cubicOut,
				}}>
				{#if avatar.href}
					<a href={avatar.href} aria-label={avatar.name} {@attach ripple({ zIndex: 1 })}>
						<Avatar
							src={avatar.src}
							name={avatar.name}
							{size}
							ring
							{ring_color}
							onclick={onclick ? () => handleAvatarClick(avatar, i) : undefined} />
					</a>
				{:else}
					<Avatar
						src={avatar.src}
						name={avatar.name}
						{size}
						ring
						{ring_color}
						onclick={onclick ? () => handleAvatarClick(avatar, i) : undefined} />
				{/if}
			</div>
		{/each}

		{#if has_overflow}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div
				class="wrapper overflow-wrapper"
				class:interactive={expandable || !!onoverflowclick}
				style:z-index={direction === 'right' ? 0 : visible_avatars.length + 1}
				{@attach tooltip(`${overflow_count} more`)}>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="overflow"
					role={expandable || onoverflowclick ? 'button' : undefined}
					tabindex={expandable || onoverflowclick ? 0 : undefined}
					aria-label={`${overflow_count} more avatars`}
					onclick={expandable || onoverflowclick ? handleOverflowClick : undefined}
					onkeydown={expandable || onoverflowclick ? handleOverflowKeyDown : undefined}
					{@attach ripple({ enabled: expandable || !!onoverflowclick, zIndex: 1 })}>
					<span class="count">+{overflow_count}</span>
				</div>
			</div>
		{/if}
	{/if}
</div>

<style>
	.avatar-group {
		display: inline-flex;
		align-items: center;
		flex-wrap: nowrap;

		&.direction-left {
			flex-direction: row-reverse;
			justify-content: flex-end;

			.wrapper:not(:first-child) {
				margin-inline-start: 0;
				margin-inline-end: calc(-1 * var(--overlap));
			}
		}
	}

	.wrapper {
		position: relative;
		/* Animate the lift smoothly. z-index can't be transitioned, but the
		 * `transition-delay: 200ms` on the way out keeps the avatar on top
		 * until its lift animation has finished returning to rest, hiding the
		 * abrupt re-stack. */
		transform-origin: center;
		transition:
			transform 250ms var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1)),
			filter 250ms ease,
			z-index 0s 200ms;

		&:not(:first-child) {
			margin-inline-start: calc(-1 * var(--overlap));
		}

		/* A covered avatar loses its left side (overlap + ring) to the one on
		   top of it, which clipped two-letter initials ("BS" read as "S").
		   Shift its label right by half that, centering it in the part that
		   shows. The disc itself stays put. */
		.avatar-group.direction-right &:not(:first-child),
		.avatar-group.direction-left &:not(:last-child) {
			--avatar-content-shift: calc(var(--overlap) / 2 + 1px);

			/* Lifted on top: re-center in the full circle. */
			@media (hover: hover) {
				&:hover {
					--avatar-content-shift: 0px;
				}
			}
		}

		@media (hover: hover) {
			&:hover {
				z-index: 100;
				transform: translateY(-4px) scale(1.06);
				filter: drop-shadow(0 6px 14px light-dark(rgb(0 0 0 / 0.18), transparent));
				transition:
					transform 250ms var(--ease-out-strong, cubic-bezier(0.22, 1, 0.36, 1)),
					filter 250ms ease,
					z-index 0s 0s;
			}
		}

		&.interactive {
			cursor: pointer;
		}
	}

	a {
		display: inline-flex;
		text-decoration: none;
		border-radius: var(--radius-full, 9999px);
		outline: none;
		/* Holds the ripple */
		position: relative;
		transition: transform 150ms ease;

		&:active {
			transform: scale(0.97);
		}

		&:focus-visible {
			box-shadow:
				0 0 0 2px var(--color-bg, #fff),
				0 0 0 4px var(--focus-ring-color, var(--color-action, currentColor));
			border-radius: var(--radius-full, 9999px);
		}
	}

	.overflow {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--avatar-size);
		height: var(--avatar-size);
		border-radius: var(--radius-full, 9999px);
		background: var(--color-bg-4, light-dark(#d1d5db, #4b5563));
		color: var(--color-text, light-dark(#374151, #e5e7eb));
		font-size: var(--overflow-font);
		font-weight: 600;
		line-height: 1;
		user-select: none;
		flex-shrink: 0;
		box-shadow: 0 0 0 2px var(--ring-color);
		letter-spacing: -0.02em;

		.count {
			translate: var(--avatar-content-shift, 0px) 0;
		}
		outline: none;
		/* Holds the ripple */
		position: relative;
		transition:
			background 150ms ease,
			transform 150ms ease;

		&[role='button'] {
			cursor: pointer;

			&:active {
				transform: scale(0.95);
			}

			@media (hover: hover) {
				&:hover {
					background: light-dark(
						var(--color-border, #c4c9d0),
						var(--color-border, #5b6577)
					);
					/* Snap the tint in on hover; the base rule eases it back out on leave.
					   The press keeps its ease. */
					transition: transform 150ms ease;
				}
			}

			&:focus-visible {
				box-shadow:
					0 0 0 2px var(--ring-color),
					0 0 0 4px var(--focus-ring-color, var(--color-action, currentColor));
			}
		}
	}
	/* Reduced motion: state still changes, but nothing travels — transitions
	   keep only color/opacity, and presses and hover lifts stay put. Loading
	   spinners keep spinning (a frozen ring stops reading as "busy"). */
	@media (prefers-reduced-motion: reduce) {
		.avatar-group,
		.avatar-group * {
			transition-property:
				color, background-color, border-color, opacity, fill, stroke, box-shadow !important;
		}
		.avatar-group:active,
		.avatar-group *:active,
		.avatar-group *:hover {
			translate: none !important;
			scale: none !important;
		}
	}
</style>

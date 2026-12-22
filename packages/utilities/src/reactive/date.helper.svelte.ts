import { SvelteDate } from 'svelte/reactivity';

/**
 * The current time as a reactive date that updates every `update_interval` ms. Pass it to
 * `relativeTime` to keep a "5 minutes ago" fresh.
 * @example
 * ```svelte
 * <script>
 *   const now = nowDate();
 * </script>
 * {relativeTime(comment.created_at, { now })}
 * ```
 */
export function nowDate(update_interval = 10000) {
	const date = new SvelteDate(Date.now());
	if (update_interval <= 0) return date;
	$effect(() => {
		const interval = setInterval(() => date.setTime(Date.now()), update_interval);
		return () => clearInterval(interval);
	});
	return date;
}

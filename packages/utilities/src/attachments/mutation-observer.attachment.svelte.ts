import type { Attachment } from 'svelte/attachments';

const DEFAULT_OPTIONS: MutationObserverInit = {
	childList: true,
	subtree: true,
	attributes: true,
	characterData: true,
};

/**
 * Observers when an element's content changes and calls the callback function on every mutation
 * @example
 * ```svelte
 * {@attach mutationObserver({
 * 		onmutate: (records: MutationRecord[]) => console.log(`Element's children mutated:`, records),
 * })}
 */
export function mutationObserver({
	onmutate,
	debounce,
	options,
}: {
	onmutate: (records: MutationRecord[]) => void;
	/** Milliseconds to wait after the last mutation before calling `onmutate` with every record since the previous call */
	debounce?: number;
	/** What to observe. @default { childList: true, subtree: true, attributes: true, characterData: true } */
	options?: MutationObserverInit;
}): Attachment<HTMLElement> {
	return (el: HTMLElement) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let pending: MutationRecord[] = [];
		const observer = new MutationObserver((records) => {
			if (!onmutate) return;
			if (!debounce) {
				onmutate(records);
				return;
			}
			pending.push(...records);
			clearTimeout(timer);
			timer = setTimeout(() => {
				const batch = pending;
				pending = [];
				timer = undefined;
				onmutate(batch);
			}, debounce);
		});
		observer.observe(el, options ?? DEFAULT_OPTIONS);
		return () => {
			clearTimeout(timer);
			observer.disconnect();
		};
	};
}

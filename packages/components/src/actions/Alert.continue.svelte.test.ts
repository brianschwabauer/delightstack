// @vitest-environment happy-dom

/**
 * Continue closes the alert. While Continue's promise runs the alert waits for it:
 * Escape, the backdrop and Cancel do nothing, and it closes once the promise
 * resolves (or stays open when it rejects).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Alert from './Alert.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive. These
// animations finish on the next task, so a closed dialog really unmounts.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => {
			const animation = {
				cancel() {},
				commitStyles() {},
				finish() {},
				pause() {},
				play() {},
				currentTime: 0,
				playState: 'finished',
				finished: Promise.resolve(),
				onfinish: null as null | (() => void),
			};
			setTimeout(() => animation.onfinish?.());
			return animation;
		};
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

function render(oncontinue: () => void | Promise<void>) {
	const oncancel = vi.fn();
	const props = $state({
		open: false,
		message: 'Delete this list?',
		oncancel,
		oncontinue,
	});
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Alert, { target, props });
	flushSync();
	props.open = true;
	flushSync();
	return { props, oncancel };
}

/** Lets the closing transitions finish and the dialog unmount */
async function settle() {
	for (let i = 0; i < 3; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
}

const button = (name: string) =>
	Array.from(document.querySelectorAll<HTMLButtonElement>('.alert button')).find(
		(el) => el.textContent?.trim() === name,
	)!;

describe('Alert Continue', () => {
	it('closes the alert', async () => {
		const { props, oncancel } = render(() => {});
		button('Continue').click();
		await settle();
		expect(props.open).toBe(false);
		expect(document.querySelector('.alert')).toBeNull();
		expect(oncancel).not.toHaveBeenCalled();
	});

	it('waits for its promise, then closes', async () => {
		let finish!: () => void;
		const { props, oncancel } = render(
			() => new Promise<void>((resolve) => (finish = resolve)),
		);
		button('Continue').click();
		await settle();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		document.querySelector<HTMLElement>('.modal-bg')!.click();
		await settle();
		expect(button('Cancel').disabled).toBe(true);
		button('Cancel').click();
		await settle();
		expect(oncancel).not.toHaveBeenCalled();
		expect(props.open).toBe(true);
		expect(document.querySelector('.alert')).not.toBeNull();
		finish();
		await settle();
		expect(props.open).toBe(false);
		expect(oncancel).not.toHaveBeenCalled();
	});

	it('stays open when its promise rejects', async () => {
		const { props, oncancel } = render(() => Promise.reject(new Error('offline')));
		button('Continue').click();
		await settle();
		expect(props.open).toBe(true);
		expect(button('Cancel').disabled).toBe(false);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		await settle();
		expect(props.open).toBe(false);
		expect(oncancel).toHaveBeenCalledTimes(1);
	});
});

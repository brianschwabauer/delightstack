// @vitest-environment happy-dom

/** Android's Back closes a dialog the way its close button does, so `onclose` can refuse */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Modal from './Modal.svelte';

/** The page's close watchers, newest last. Back goes to the newest. */
let watchers: FakeCloseWatcher[] = [];
class FakeCloseWatcher {
	onclose: (() => void) | null = null;
	constructor() {
		watchers.push(this);
	}
	destroy() {
		watchers = watchers.filter((watcher) => watcher !== this);
	}
}
function pressBack() {
	const watcher = watchers.at(-1);
	watcher?.destroy();
	watcher?.onclose?.();
	flushSync();
}

let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	watchers = [];
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations ??= () => [];
	proto.animate ??= () => ({ cancel() {}, finished: Promise.resolve() });
	vi.stubGlobal('CloseWatcher', FakeCloseWatcher);
});
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

function render(options: { closable?: boolean; onclose?: () => boolean | void } = {}) {
	const props = $state({
		open: true,
		title: 'Dialog',
		children: createRawSnippet(() => ({ render: () => '<p>Text</p>' })),
		...options,
	});
	component = mount(Modal, { target: document.body, props });
	flushSync();
	return props;
}

describe('Modal under Back', () => {
	it('closes', () => {
		const props = render();
		pressBack();
		expect(props.open).toBe(false);
		expect(watchers).toHaveLength(0);
	});

	it('stays open when onclose refuses, and hears the next Back too', () => {
		let allowed = false;
		const onclose = vi.fn(() => allowed);
		const props = render({ onclose });
		pressBack();
		expect(props.open).toBe(true);
		allowed = true;
		pressBack();
		expect(props.open).toBe(false);
		expect(onclose).toHaveBeenCalledTimes(2);
	});

	it('leaves Back to the page when it is not closable', () => {
		render({ closable: false });
		expect(watchers).toHaveLength(0);
	});
});

// @vitest-environment happy-dom

/**
 * Android's Back closes an open popover through a CloseWatcher, innermost first. The
 * browser ties watchers made without a recent click together, so one Back would close
 * them all: such a popover gets a watcher only when nothing else is open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Harness from './PopoverNestedHarness.test.svelte';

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

let has_activation = true;
beforeEach(() => {
	watchers = [];
	has_activation = true;
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations ??= () => [];
	proto.animate ??= () => ({ cancel() {}, finished: Promise.resolve() });
	vi.stubGlobal('CloseWatcher', FakeCloseWatcher);
	Object.defineProperty(navigator, 'userActivation', {
		configurable: true,
		get: () => ({ isActive: has_activation, hasBeenActive: true }),
	});
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

function render(initial: { close_on_escape_key?: boolean } = {}) {
	const props = $state({ outer: false, inner: false, ...initial });
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Harness, { target, props });
	flushSync();
	return props;
}

async function open(props: { outer: boolean; inner: boolean }, which: 'outer' | 'inner') {
	props[which] = true;
	flushSync();
	await tick();
	await tick();
	flushSync();
}

describe('Popover under Back', () => {
	it('closes the innermost one first', async () => {
		const props = render();
		await open(props, 'outer');
		await open(props, 'inner');
		pressBack();
		expect(props).toMatchObject({ outer: true, inner: false });
		pressBack();
		expect(props).toMatchObject({ outer: false, inner: false });
		expect(watchers).toHaveLength(0);
	});

	it('leaves Back to the page once it has closed another way', async () => {
		const props = render();
		await open(props, 'outer');
		expect(watchers).toHaveLength(1);
		props.outer = false;
		flushSync();
		expect(watchers).toHaveLength(0);
	});

	it('shares no watcher with one below it when it opens without a click', async () => {
		const props = render();
		has_activation = false;
		await open(props, 'outer');
		expect(watchers).toHaveLength(1);
		await open(props, 'inner');
		expect(watchers).toHaveLength(1);
	});

	it('leaves Back alone when it ignores Escape', async () => {
		const props = render({ close_on_escape_key: false });
		await open(props, 'outer');
		expect(watchers).toHaveLength(0);
	});
});

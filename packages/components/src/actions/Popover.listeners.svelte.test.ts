// @vitest-environment happy-dom

/**
 * Popover's trigger listeners and its open/close timing: Escape follows
 * `close_on_escape_key` wherever focus is, a replaced trigger lets go of the
 * old one, and closing before the intro's tick leaves nothing on screen.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Harness from './PopoverHarness.test.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({
			cancel() {},
			commitStyles() {},
			finish() {},
			pause() {},
			play() {},
			currentTime: 0,
			playState: 'finished',
			finished: Promise.resolve(),
			onfinish: null,
		});
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

interface HarnessProps {
	opened: boolean;
	close_on_escape_key?: boolean;
	open_on_focus?: boolean;
	trigger?: 'first' | 'second';
}

function render(initial: Partial<HarnessProps>) {
	const props = $state<HarnessProps>({ opened: false, ...initial });
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Harness, { target, props });
	flushSync();
	return { props, target };
}

/** Lets the intro's tick run */
async function settle() {
	await tick();
	await tick();
	flushSync();
}

const panel = () => document.querySelector('.popover');

describe('Popover', () => {
	it('stays open on Escape inside the panel when close_on_escape_key is off', async () => {
		const { props } = render({ opened: true, close_on_escape_key: false });
		await settle();
		const inside = document.querySelector<HTMLButtonElement>('.inside')!;
		inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		flushSync();
		expect(props.opened).toBe(true);
	});

	it('closes on Escape inside the panel by default', async () => {
		const { props } = render({ opened: true });
		await settle();
		const inside = document.querySelector<HTMLButtonElement>('.inside')!;
		inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		flushSync();
		expect(props.opened).toBe(false);
	});

	it('lets go of a trigger it no longer uses', async () => {
		const { props, target } = render({});
		props.trigger = 'second';
		flushSync();
		target.querySelector<HTMLButtonElement>('.first')!.click();
		flushSync();
		await settle();
		expect(props.opened).toBe(false);
		target.querySelector<HTMLButtonElement>('.second')!.click();
		flushSync();
		await settle();
		expect(props.opened).toBe(true);
	});

	it('takes away the tabindex it gave a trigger it no longer uses', () => {
		const { props, target } = render({ open_on_focus: true });
		const first = target.querySelector<HTMLButtonElement>('.first')!;
		props.trigger = 'second';
		flushSync();
		expect(first.hasAttribute('tabindex')).toBe(false);
	});

	it('shows nothing when closed before the intro tick', async () => {
		const { props } = render({});
		props.opened = true;
		flushSync();
		props.opened = false;
		flushSync();
		await settle();
		expect(panel()).toBeNull();
	});

	it('does not open for a focus that left before the tick', async () => {
		const { props, target } = render({ open_on_focus: true });
		const first = target.querySelector<HTMLButtonElement>('.first')!;
		first.focus();
		first.blur();
		await settle();
		expect(props.opened).toBe(false);
	});
});

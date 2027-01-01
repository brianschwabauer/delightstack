// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	focusTrap,
	type FocusTrapHandle,
	type FocusTrapOptions,
} from './focus-trap.attachment.svelte.js';

/** Teardowns of the traps a test attached, run after it so none leaks into the next */
const cleanups: (() => void)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	// Let the traps' deferred focus return run before the page goes
	await tick();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

/** Initial focus and focus return both wait a macrotask */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function container(html = '<button>One</button><button>Two</button>') {
	const el = document.createElement('div');
	el.innerHTML = html;
	document.body.appendChild(el);
	return el;
}

/** Options that hand back the created trap */
function trapOptions(extra?: FocusTrapOptions) {
	const created: FocusTrapHandle[] = [];
	const options: FocusTrapOptions = {
		oninit: (trap) => created.push(trap),
		...extra,
	};
	return { options, created };
}

/** Attaches a trap to `el`, torn down after the test if the test doesn't */
function attach(el: HTMLElement, extra?: FocusTrapOptions) {
	const { options, created } = trapOptions(extra);
	let cleanup = focusTrap(options)(el);
	const detach = () => {
		cleanup?.();
		cleanup = undefined;
	};
	cleanups.push(detach);
	return { trap: created[0], detach };
}

/** Presses Tab (or Shift+Tab) where focus is, as the browser would dispatch it */
function pressTab(shift = false) {
	const event = new KeyboardEvent('keydown', {
		key: 'Tab',
		shiftKey: shift,
		bubbles: true,
		cancelable: true,
	});
	(document.activeElement ?? document.body).dispatchEvent(event);
	return event;
}

function pressEscape() {
	const event = new KeyboardEvent('keydown', {
		key: 'Escape',
		bubbles: true,
		cancelable: true,
	});
	(document.activeElement ?? document.body).dispatchEvent(event);
	return event;
}

const focused = () => document.activeElement as HTMLElement | null;

describe('focusTrap', () => {
	it('activates in the attach and deactivates on teardown, owning the tabindex it adds', () => {
		const el = container();
		const { options, created } = trapOptions();
		const cleanup = focusTrap(options)(el);
		expect(created).toHaveLength(1);
		expect(created[0].active).toBe(true);
		expect(el.getAttribute('tabindex')).toBe('-1');
		cleanup?.();
		expect(created[0].active).toBe(false);
		expect(el.hasAttribute('tabindex')).toBe(false);
	});

	it('leaves a tabindex the container already had', () => {
		const el = container();
		el.setAttribute('tabindex', '0');
		const { detach } = attach(el);
		detach();
		expect(el.getAttribute('tabindex')).toBe('0');
	});

	it('follows enabled on each run', () => {
		const el = container();
		let enabled = false;
		const { options, created } = trapOptions();
		Object.defineProperty(options, 'enabled', { get: () => enabled });
		const run = focusTrap(options);
		const first_cleanup = run(el);
		expect(created).toHaveLength(1);
		expect(created[0].active).toBe(false);
		first_cleanup?.();
		enabled = true;
		const cleanup = run(el);
		// One trap for the attachment's whole life
		expect(created).toHaveLength(1);
		expect(created[0].active).toBe(true);
		cleanup?.();
		expect(created[0].active).toBe(false);
	});

	it('focuses the first tabbable element a tick after it comes up', async () => {
		const el = container('<p>Text</p><button id="one">One</button><button>Two</button>');
		attach(el);
		await tick();
		expect(focused()?.id).toBe('one');
	});

	it('focuses what initialFocus names, and nothing for false', async () => {
		const el = container('<button>One</button><button id="two">Two</button>');
		const { detach } = attach(el, { initialFocus: '#two' });
		await tick();
		expect(focused()?.id).toBe('two');
		detach();
		await tick();

		const opener = document.createElement('button');
		document.body.appendChild(opener);
		opener.focus();
		const other = container();
		attach(other, { initialFocus: false });
		await tick();
		expect(focused()).toBe(opener);
	});

	it('keeps focus on an element inside that already has it', async () => {
		const el = container('<button>One</button><button id="two">Two</button>');
		el.querySelector<HTMLElement>('#two')!.focus();
		attach(el, { initialFocus: () => undefined });
		await tick();
		expect(focused()?.id).toBe('two');
	});

	it('holds focus on the container while nothing inside is tabbable, and finds late children on Tab', async () => {
		const el = container(
			'<p>Text</p><button id="late" disabled tabindex="-1">Late</button>',
		);
		attach(el);
		await tick();
		expect(focused()).toBe(el);
		// Tab has nowhere to go but the container
		expect(pressTab().defaultPrevented).toBe(true);
		expect(focused()).toBe(el);
		// The button turns tabbable after its own mount, as a delightstack Button does
		const late = el.querySelector<HTMLButtonElement>('#late')!;
		late.disabled = false;
		late.removeAttribute('tabindex');
		pressTab();
		expect(focused()).toBe(late);
	});

	it('wraps Tab from the last element to the first, and Shift+Tab back', async () => {
		const el = container(
			'<button id="first">First</button><a id="middle" href="#">Middle</a><input id="last" />',
		);
		attach(el);
		await tick();
		expect(focused()?.id).toBe('first');
		// In between, the browser moves focus
		expect(pressTab().defaultPrevented).toBe(false);
		el.querySelector<HTMLElement>('#last')!.focus();
		expect(pressTab().defaultPrevented).toBe(true);
		expect(focused()?.id).toBe('first');
		expect(pressTab(true).defaultPrevented).toBe(true);
		expect(focused()?.id).toBe('last');
	});

	it('skips negative tabindex, disabled, inert and hidden elements', async () => {
		const el = container(
			'<button tabindex="-1">Skipped</button>' +
				'<button id="first">First</button>' +
				'<button disabled>Disabled</button>' +
				'<div inert><button>Inert</button></div>' +
				'<input type="hidden" />' +
				'<button id="last">Last</button>' +
				'<span tabindex="-1">Skipped</span>',
		);
		attach(el);
		await tick();
		expect(focused()?.id).toBe('first');
		el.querySelector<HTMLElement>('#last')!.focus();
		pressTab();
		expect(focused()?.id).toBe('first');
		pressTab(true);
		expect(focused()?.id).toBe('last');
	});

	it('counts a radio group as one stop: its checked radio, or every radio when none is', async () => {
		const el = container(
			'<input type="radio" name="size" value="s" />' +
				'<input type="radio" name="size" value="m" id="checked" checked />' +
				'<input type="radio" name="size" value="l" />' +
				'<button id="last">Last</button>',
		);
		attach(el);
		await tick();
		expect(focused()?.id).toBe('checked');
		el.querySelector<HTMLElement>('#last')!.focus();
		pressTab();
		expect(focused()?.id).toBe('checked');
		pressTab(true);
		expect(focused()?.id).toBe('last');
		detachAll();
		await tick();

		const none = container(
			'<input type="radio" name="pick" id="a" /><input type="radio" name="pick" id="b" />',
		);
		attach(none);
		await tick();
		expect(focused()?.id).toBe('a');
		pressTab(true);
		expect(focused()?.id).toBe('b');
	});

	it('puts positive tabindex first and moves every Tab itself while there is one', async () => {
		const el = container(
			'<button id="zero">Zero</button><button id="two" tabindex="2">Two</button><button id="one" tabindex="1">One</button>',
		);
		attach(el);
		await tick();
		expect(focused()?.id).toBe('one');
		const steps = [pressTab(), pressTab(), pressTab()];
		expect(steps.every((event) => event.defaultPrevented)).toBe(true);
		expect(focused()?.id).toBe('one');
		pressTab(true);
		expect(focused()?.id).toBe('zero');
	});

	it('wraps Tab from the container itself and from outside', async () => {
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		const el = container(
			'<button id="first">First</button><button id="last">Last</button>',
		);
		attach(el, { initialFocus: () => el });
		await tick();
		expect(focused()).toBe(el);
		pressTab(true);
		expect(focused()?.id).toBe('last');
		el.focus();
		pressTab();
		expect(focused()?.id).toBe('first');
	});

	it('brings focus back when it lands outside', async () => {
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		const el = container('<button>One</button><button id="two">Two</button>');
		attach(el);
		await tick();
		el.querySelector<HTMLElement>('#two')!.focus();
		outside.focus();
		expect(focused()?.id).toBe('two');
	});

	it('lets an element outside that allowOutsideFocus names hold focus', async () => {
		const bank = document.createElement('iframe');
		const other = document.createElement('button');
		document.body.append(bank, other);
		const el = container('<button>One</button><button id="two">Two</button>');
		attach(el, { allowOutsideFocus: (target) => target === bank });
		await tick();
		el.querySelector<HTMLElement>('#two')!.focus();
		bank.tabIndex = 0;
		bank.focus();
		expect(document.activeElement).toBe(bank);
		other.focus();
		expect(focused()?.id).toBe('two');
	});

	it('brings focus back in when the focused element is removed', async () => {
		const el = container('<button id="one">One</button><button id="two">Two</button>');
		attach(el);
		await tick();
		const two = el.querySelector<HTMLElement>('#two')!;
		two.focus();
		two.remove();
		// The observer reports in a microtask
		await Promise.resolve();
		await Promise.resolve();
		expect(focused()?.id).toBe('one');
	});

	it('comes down on Escape by default', async () => {
		const ondeactivate = vi.fn();
		const { trap } = attach(container(), { onDeactivate: ondeactivate });
		await tick();
		expect(pressEscape().defaultPrevented).toBe(true);
		expect(trap.active).toBe(false);
		expect(ondeactivate).toHaveBeenCalledTimes(1);
	});

	it('stays up on Escape when escapeDeactivates says no', async () => {
		const { trap: off } = attach(container(), { escapeDeactivates: false });
		await tick();
		expect(pressEscape().defaultPrevented).toBe(false);
		expect(off.active).toBe(true);
		detachAll();

		const decide = vi.fn((event: KeyboardEvent) => event.key !== 'Escape');
		const { trap } = attach(container(), { escapeDeactivates: decide });
		await tick();
		pressEscape();
		expect(decide).toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
		expect(trap.active).toBe(true);
	});

	it('comes down on a press outside when clickOutsideDeactivates says so', async () => {
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		const decide = vi.fn(() => true);
		const el = container();
		const { trap } = attach(el, {
			clickOutsideDeactivates: decide,
			allowOutsideClick: true,
		});
		await tick();
		el.querySelector('button')!.dispatchEvent(
			new MouseEvent('mousedown', { bubbles: true }),
		);
		expect(trap.active).toBe(true);
		outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		expect(decide).toHaveBeenCalledTimes(1);
		expect(trap.active).toBe(false);
	});

	it('cancels a click outside unless allowOutsideClick', async () => {
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		const { detach } = attach(container());
		await tick();
		const blocked = new MouseEvent('click', {
			bubbles: true,
			cancelable: true,
		});
		outside.dispatchEvent(blocked);
		expect(blocked.defaultPrevented).toBe(true);
		detach();

		attach(container(), { allowOutsideClick: true });
		await tick();
		const allowed = new MouseEvent('click', {
			bubbles: true,
			cancelable: true,
		});
		outside.dispatchEvent(allowed);
		expect(allowed.defaultPrevented).toBe(false);
	});

	it('stacks: a trap opened inside another takes over and hands back when it closes', async () => {
		const outer = container(
			'<button id="outer-first">First</button><button id="opener">Open</button>',
		);
		const outer_trap = attach(outer, { escapeDeactivates: false }).trap;
		await tick();
		const opener = outer.querySelector<HTMLElement>('#opener')!;
		opener.focus();

		// Portaled, as a Popover is: outside the outer container
		const inner = container('<button id="inner-first">Inner</button>');
		const { trap: inner_trap, detach } = attach(inner);
		await tick();
		expect(focused()?.id).toBe('inner-first');
		// The outer trap is paused: focus that lands in it is pulled into the inner one
		outer.querySelector<HTMLElement>('#outer-first')!.focus();
		expect(focused()?.id).toBe('inner-first');
		// And Escape reaches the inner trap only
		pressEscape();
		expect(inner_trap.active).toBe(false);
		expect(outer_trap.active).toBe(true);
		await tick();
		await tick();
		expect(focused()).toBe(opener);
		detach();

		// The outer one listens again
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		outside.focus();
		expect(focused()).toBe(opener);
		expectTabWraps(outer);
	});
});

/** Tears down every trap the test attached so far */
function detachAll() {
	for (const cleanup of cleanups.splice(0)) cleanup();
}

/** Tab from the last element of `el` lands on its first */
function expectTabWraps(el: HTMLElement) {
	const nodes = el.querySelectorAll<HTMLElement>('button');
	nodes[nodes.length - 1].focus();
	pressTab();
	expect(focused()).toBe(nodes[0]);
}

describe('focusTrap focus return', () => {
	async function openFrom(page: string) {
		document.body.innerHTML = page;
		document.getElementById('opener')!.focus();
		const el = container();
		const { options } = trapOptions();
		const cleanup = focusTrap(options)(el);
		await tick();
		expect(el.contains(document.activeElement)).toBe(true);
		return cleanup;
	}

	it('goes back to the opener', async () => {
		const cleanup = await openFrom(
			'<button id="opener">Open</button><button id="next">Next</button>',
		);
		cleanup?.();
		await tick();
		expect(document.activeElement?.id).toBe('opener');
	});

	// The opener's row went with the dialog (an Alert that deleted it), and focus
	// fell to <body>.
	it('goes after the opener’s place when the opener is gone', async () => {
		const cleanup = await openFrom(
			'<button id="first">First</button><div id="row"><button id="opener">Delete</button></div><button id="next">Next</button>',
		);
		document.getElementById('row')!.remove();
		cleanup?.();
		await tick();
		expect(document.activeElement?.id).toBe('next');
	});

	// Chrome shows a ring for a script focus whenever a key was pressed earlier,
	// so focus returned after a click showed one.
	it('returns focus without a ring after a pointer closed it, with one after a key', async () => {
		const focus = vi.spyOn(HTMLElement.prototype, 'focus');
		let cleanup = await openFrom('<button id="opener">Open</button>');
		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'a', bubbles: true }),
		);
		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		focus.mockClear();
		cleanup?.();
		await tick();
		expect(focus).toHaveBeenCalledWith({
			preventScroll: true,
			focusVisible: false,
		});

		document.getElementById('opener')!.focus();
		cleanup = await openFrom('<button id="opener">Open</button>');
		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
		);
		focus.mockClear();
		cleanup?.();
		await tick();
		expect(focus).toHaveBeenCalledWith({ preventScroll: true });
	});

	it('goes where setReturnFocus picks, and nowhere for false', async () => {
		document.body.innerHTML =
			'<button id="opener">Open</button><button id="elsewhere">Elsewhere</button>';
		const opener = document.getElementById('opener')!;
		opener.focus();
		const pick = vi.fn(() => '#elsewhere');
		const { detach } = attach(container(), { setReturnFocus: pick });
		await tick();
		detach();
		await tick();
		expect(pick).toHaveBeenCalledWith(opener);
		expect(focused()?.id).toBe('elsewhere');

		opener.focus();
		const stay = container();
		const kept = attach(stay, { setReturnFocus: false });
		await tick();
		expect(stay.contains(focused())).toBe(true);
		kept.detach();
		await tick();
		expect(stay.contains(focused())).toBe(true);
	});

	it('leaves focus alone when returnFocusOnDeactivate is false', async () => {
		document.body.innerHTML = '<button id="opener">Open</button>';
		document.getElementById('opener')!.focus();
		const el = container();
		const onpostdeactivate = vi.fn();
		const { detach } = attach(el, {
			returnFocusOnDeactivate: false,
			onPostDeactivate: onpostdeactivate,
		});
		await tick();
		expect(el.contains(focused())).toBe(true);
		detach();
		await tick();
		expect(el.contains(focused())).toBe(true);
		expect(onpostdeactivate).toHaveBeenCalledTimes(1);
	});
});

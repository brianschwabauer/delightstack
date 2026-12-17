// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FocusTrap } from 'focus-trap';
import type { FocusTrapOptions } from './focus-trap.attachment.svelte.js';

type FocusTrapModule = typeof import('focus-trap');

afterEach(() => {
	vi.doUnmock('focus-trap');
	vi.resetModules();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

/**
 * A fresh copy of the attachment module (so its memoized load starts empty),
 * with focus-trap held back until `release()` and every `createFocusTrap` call
 * counted.
 */
async function loadAttachment() {
	vi.resetModules();
	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	const create_spy = vi.fn();
	vi.doMock('focus-trap', async (importOriginal) => {
		const actual = await importOriginal<FocusTrapModule>();
		await gate;
		return {
			...actual,
			createFocusTrap: (...args: Parameters<FocusTrapModule['createFocusTrap']>) => {
				create_spy();
				return actual.createFocusTrap(...args);
			},
		};
	});
	const module = await import('./focus-trap.attachment.svelte.js');
	return { ...module, release, create_spy };
}

function container() {
	const el = document.createElement('div');
	el.innerHTML = '<button>One</button><button>Two</button>';
	document.body.appendChild(el);
	return el;
}

/** Options that hand back the created trap, with tabbable's layout check off for happy-dom */
function trapOptions(extra?: FocusTrapOptions) {
	const created: FocusTrap[] = [];
	const options: FocusTrapOptions = {
		tabbableOptions: { displayCheck: 'none' },
		oninit: (trap) => created.push(trap),
		...extra,
	};
	return { options, created };
}

describe('focusTrap', () => {
	it('activates the trap once the first attach has loaded focus-trap', async () => {
		const { focusTrap, preloadFocusTrap, release, create_spy } = await loadAttachment();
		const el = container();
		const { options, created } = trapOptions();
		const cleanup = focusTrap(options)(el);
		// Nothing to create a trap with yet, but the container is already a
		// focus target, so focus can land on it during the load
		expect(create_spy).not.toHaveBeenCalled();
		expect(created).toHaveLength(0);
		expect(el.getAttribute('tabindex')).toBe('-1');
		release();
		await preloadFocusTrap();
		expect(create_spy).toHaveBeenCalledTimes(1);
		expect(created).toHaveLength(1);
		expect(created[0].active).toBe(true);
		cleanup?.();
		expect(created[0].active).toBe(false);
		expect(el.hasAttribute('tabindex')).toBe(false);
	});

	it('never creates a trap when torn down before the load lands', async () => {
		const { focusTrap, preloadFocusTrap, release, create_spy } = await loadAttachment();
		const el = container();
		const { options, created } = trapOptions();
		const cleanup = focusTrap(options)(el);
		cleanup?.();
		expect(el.hasAttribute('tabindex')).toBe(false);
		release();
		await preloadFocusTrap();
		expect(create_spy).not.toHaveBeenCalled();
		expect(created).toHaveLength(0);
	});

	it('uses the enabled value current when the load lands, not the one it started with', async () => {
		const { focusTrap, preloadFocusTrap, release } = await loadAttachment();
		let off_enabled = true;
		const off_el = container();
		const off = trapOptions();
		Object.defineProperty(off.options, 'enabled', { get: () => off_enabled });
		const cleanup_off = focusTrap(off.options)(off_el);
		off_enabled = false;

		let turned_on = false;
		const on_el = container();
		const on = trapOptions();
		Object.defineProperty(on.options, 'enabled', { get: () => turned_on });
		const cleanup_on = focusTrap(on.options)(on_el);
		turned_on = true;

		release();
		await preloadFocusTrap();
		expect(off.created).toHaveLength(1);
		expect(off.created[0].active).toBe(false);
		expect(on.created).toHaveLength(1);
		expect(on.created[0].active).toBe(true);
		cleanup_on?.();
		cleanup_off?.();
	});

	it('creates one trap when the attachment re-runs during the load', async () => {
		const { focusTrap, preloadFocusTrap, release, create_spy } = await loadAttachment();
		const el = container();
		const { options, created } = trapOptions();
		const attach = focusTrap(options);
		const first_cleanup = attach(el);
		first_cleanup?.();
		const cleanup = attach(el);
		release();
		await preloadFocusTrap();
		expect(create_spy).toHaveBeenCalledTimes(1);
		expect(created).toHaveLength(1);
		expect(created[0].active).toBe(true);
		cleanup?.();
		expect(created[0].active).toBe(false);
	});

	it('creates and activates in the same run once focus-trap has loaded', async () => {
		const { focusTrap, preloadFocusTrap, release } = await loadAttachment();
		release();
		await preloadFocusTrap();
		const el = container();
		const { options, created } = trapOptions();
		const cleanup = focusTrap(options)(el);
		expect(created).toHaveLength(1);
		expect(created[0].active).toBe(true);
		cleanup?.();
		expect(created[0].active).toBe(false);
	});
});

describe('focusTrap focus return', () => {
	const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

	async function openFrom(page: string) {
		const { focusTrap, preloadFocusTrap, release } = await loadAttachment();
		release();
		await preloadFocusTrap();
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
		expect(focus).toHaveBeenCalledWith({ preventScroll: false, focusVisible: false });

		document.getElementById('opener')!.focus();
		cleanup = await openFrom('<button id="opener">Open</button>');
		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
		);
		focus.mockClear();
		cleanup?.();
		await tick();
		expect(focus).toHaveBeenCalledWith({ preventScroll: false });
	});
});

describe('preloadFocusTrap', () => {
	it('shares one load across every call', async () => {
		const { preloadFocusTrap, release } = await loadAttachment();
		const first = preloadFocusTrap();
		expect(preloadFocusTrap()).toBe(first);
		release();
		await first;
		expect(preloadFocusTrap()).toBe(first);
	});
});

// @vitest-environment happy-dom

/**
 * A dialog has to be named (and an alert described) for assistive tech, and one Escape
 * press closes one layer: the top dialog, never the one underneath it as well.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Modal from './Modal.svelte';
import Alert from './Alert.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive. Nothing here is under
// test — the stubs only keep the modal mountable.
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

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

function open<Props extends Record<string, unknown>>(
	component: typeof Modal | typeof Alert,
	props: Props,
) {
	const target = document.createElement('div');
	document.body.append(target);
	const instance = mount(component as typeof Modal, { target, props });
	mounted.push(instance);
	flushSync();
	return target;
}

/** Press Escape the way a keyboard does: a cancelable keydown that bubbles to the window */
function pressEscape(from: Element = document.body) {
	const event = new KeyboardEvent('keydown', {
		key: 'Escape',
		bubbles: true,
		cancelable: true,
	});
	from.dispatchEvent(event);
	flushSync();
	return event;
}

describe('Modal naming', () => {
	it('is labelled by its title, with a named close button and the given id', () => {
		const target = open(Modal, {
			open: true,
			title: 'Account Settings',
			modal_id: 'settings',
		});
		const dialog = target.querySelector('[role="dialog"]')!;
		expect(dialog.id).toBe('settings');
		const label_id = dialog.getAttribute('aria-labelledby');
		expect(label_id).toBeTruthy();
		expect(document.getElementById(label_id!)?.textContent).toBe('Account Settings');
		expect(dialog.hasAttribute('aria-describedby')).toBe(false);
		const close = dialog.querySelector('header .close button');
		expect(close?.getAttribute('aria-label')).toBe('Close');
	});

	it('points at no label when it has no title', () => {
		const target = open(Modal, { open: true, 'aria-label': 'Preview' });
		const dialog = target.querySelector('[role="dialog"]')!;
		expect(dialog.hasAttribute('aria-labelledby')).toBe(false);
		expect(dialog.getAttribute('aria-label')).toBe('Preview');
	});
});

describe('Alert naming', () => {
	it('is an alertdialog labelled by its heading and described by its message', () => {
		const target = open(Alert, {
			open: true,
			title: 'Delete list',
			message: 'This cannot be undone.',
		});
		const dialog = target.querySelector('[role="alertdialog"]')!;
		expect(dialog).not.toBeNull();
		const title = document.getElementById(dialog.getAttribute('aria-labelledby')!);
		const message = document.getElementById(dialog.getAttribute('aria-describedby')!);
		expect(title?.textContent).toBe('Delete list');
		expect(message?.textContent).toBe('This cannot be undone.');
	});
});

describe('Escape with stacked dialogs', () => {
	it('closes only the top dialog, then the one underneath', () => {
		const close_settings = vi.fn(() => true);
		const close_confirm = vi.fn(() => true);
		open(Modal, {
			open: true,
			title: 'Settings',
			onclose: close_settings,
		});
		open(Modal, {
			open: true,
			title: 'Discard?',
			onclose: close_confirm,
		});

		const first = pressEscape();
		expect(first.defaultPrevented).toBe(true);
		expect(close_confirm).toHaveBeenCalledTimes(1);
		expect(close_settings).not.toHaveBeenCalled();

		pressEscape();
		expect(close_settings).toHaveBeenCalledTimes(1);
	});

	it('leaves an Escape that something inside already handled', () => {
		const onclose = vi.fn(() => true);
		const target = open(Modal, { open: true, title: 'Settings', onclose });
		const field = document.createElement('input');
		target.querySelector('.body')!.append(field);
		field.addEventListener('keydown', (event) => event.preventDefault());

		pressEscape(field);
		expect(onclose).not.toHaveBeenCalled();
	});

	it('ignores keyup, so a dropdown closed on keydown does not close the dialog too', () => {
		const onclose = vi.fn(() => true);
		open(Modal, { open: true, title: 'Settings', onclose });
		window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
		flushSync();
		expect(onclose).not.toHaveBeenCalled();
	});
});

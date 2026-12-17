// @vitest-environment happy-dom

/**
 * CommandPalette keyboard: the arrow keys walk the rows in the order they are drawn
 * (grouped by category), and the page-wide shortcut that opens the palette can be
 * changed or turned off.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import CommandPalette, { type CommandOption } from './CommandPalette.svelte';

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

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

const command = (id: string, category: string): CommandOption => ({
	id,
	title: id,
	category,
	onselect: () => {},
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(CommandPalette, { target, props }));
	flushSync();
}

const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]');

/** The highlighted row's title */
function highlighted() {
	const id = input()?.getAttribute('aria-activedescendant');
	return id
		? document.getElementById(id)?.querySelector('.title')?.textContent
		: undefined;
}

function press(
	key: string,
	init: KeyboardEventInit = {},
	target: EventTarget = input()!,
) {
	target.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
	);
	flushSync();
}

describe('CommandPalette arrow keys', () => {
	it('walk the rows in their drawn (grouped) order', () => {
		// Drawn as File: New, Save · Edit: Copy
		render({
			open: true,
			commands: [
				command('New', 'File'),
				command('Copy', 'Edit'),
				command('Save', 'File'),
			],
		});
		const drawn = Array.from(document.querySelectorAll('[role="option"] .title')).map(
			(title) => title.textContent,
		);
		expect(drawn).toEqual(['New', 'Save', 'Copy']);

		expect(highlighted()).toBe('New');
		press('ArrowDown');
		expect(highlighted()).toBe('Save');
		press('ArrowDown');
		expect(highlighted()).toBe('Copy');
		press('ArrowUp');
		expect(highlighted()).toBe('Save');
	});
});

describe('CommandPalette shortcut', () => {
	const commands = [command('New', 'File')];

	it('opens on Ctrl+K by default', () => {
		render({ commands });
		expect(input()).toBeNull();
		press('k', { ctrlKey: true, code: 'KeyK' }, document);
		expect(input()).not.toBeNull();
	});

	it('opens on the shortcut it is given instead', () => {
		render({ commands, shortcut: 'shift+mod+p' });
		press('k', { ctrlKey: true, code: 'KeyK' }, document);
		expect(input()).toBeNull();
		press('P', { ctrlKey: true, shiftKey: true, code: 'KeyP' }, document);
		expect(input()).not.toBeNull();
	});

	it('has no shortcut when it is false', () => {
		render({ commands, shortcut: false });
		press('k', { ctrlKey: true, code: 'KeyK' }, document);
		press('k', { metaKey: true, code: 'KeyK' }, document);
		expect(input()).toBeNull();
	});

	for (const [label, later] of [
		['another shortcut', 'shift+mod+p'],
		['no shortcut', false],
	] as const) {
		it(`still opens when a palette with ${label} mounts after it`, () => {
			render({ commands, placeholder: 'First' });
			render({ commands, placeholder: 'Second', shortcut: later });
			press('k', { ctrlKey: true, code: 'KeyK' }, document);
			expect(input()?.placeholder).toBe('First');
		});
	}
});

describe('CommandPalette input', () => {
	it('asks the keyboard for a Go key', () => {
		render({ open: true, commands: [command('New', 'File')] });
		expect(input()!.getAttribute('enterkeyhint')).toBe('go');
	});

	it('leaves an Enter that confirms a composition to the IME', () => {
		let ran = 0;
		render({
			open: true,
			commands: [{ id: 'New', title: 'New', onselect: () => void ran++ }],
		});
		press('Enter', { isComposing: true });
		press('Enter', { keyCode: 229 });
		expect(ran).toBe(0);
		expect(input()).not.toBeNull();
		press('Enter');
		expect(ran).toBe(1);
	});
});

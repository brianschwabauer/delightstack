// @vitest-environment happy-dom

/**
 * CommandPalette search: a title matches its letters in any place, keywords from the
 * start of a word or as a whole, a description only as a whole. Letters scattered
 * over a long description used to bring up commands that had nothing to do with it.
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

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

/** The titles found for `query`, in the order they are drawn */
function search(query: string, commands: Array<Partial<CommandOption>>) {
	if (component) unmount(component);
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(CommandPalette, {
		target,
		props: {
			open: true,
			query,
			group_by: 'none',
			commands: commands.map((command) => ({
				id: command.title!,
				title: command.title!,
				onselect: () => {},
				...command,
			})),
		},
	});
	flushSync();
	return Array.from(document.querySelectorAll('[role="option"] .title')).map(
		(title) => title.textContent,
	);
}

describe('CommandPalette search', () => {
	it('finds a title by its letters in order', () => {
		expect(search('cmdp', [{ title: 'Command palette' }])).toHaveLength(1);
	});

	it('finds keywords from the start of a word, or as a whole', () => {
		const commands = [{ title: 'Theme', keywords: ['dark mode', 'keyboard'] }];
		expect(search('dm', commands)).toHaveLength(1);
		expect(search('kbd', commands)).toHaveLength(1);
		expect(search('board', commands)).toHaveLength(1);
		expect(search('bod', commands)).toHaveLength(0);
	});

	it('finds a description only as a whole', () => {
		const commands = [
			{ title: 'Share', description: 'Copies a link that anyone can open and print' },
		];
		expect(search('link', commands)).toHaveLength(1);
		expect(search('clap', commands)).toHaveLength(0);
	});

	it('puts titles before keywords, and keywords before descriptions', () => {
		const commands = [
			{ title: 'One', description: 'Print' },
			{ title: 'Two', keywords: ['print'] },
			{ title: 'Page blueprint' },
		];
		expect(search('print', commands)).toEqual(['Page blueprint', 'Two', 'One']);
	});

	it('puts letters scattered over a title last', () => {
		const commands = [
			{ title: 'Add another rake' },
			{ title: 'Theme', keywords: ['dark'] },
		];
		expect(search('dark', commands)).toEqual(['Theme', 'Add another rake']);
	});
});

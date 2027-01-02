// @vitest-environment happy-dom

/**
 * A menu keeps the side it opened on while it closes, so its closing animation
 * plays where the menu is.
 */
import { expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Button from './Button.svelte';

/** Stands in for the Popover: what Button hands it */
const popover = vi.hoisted(() => ({
	props: undefined as undefined | { opened: boolean; placement: string },
}));
vi.mock('./Popover.svelte', () => ({
	default: (_anchor: unknown, props: NonNullable<typeof popover.props>) => {
		popover.props = props;
	},
}));

it.each(['menu', 'dropdown'])('keeps the side of a closing %s', async (kind) => {
	const target = document.createElement('div');
	document.body.append(target);
	const content = createRawSnippet(() => ({ render: () => `<span>Open</span>` }));
	const button = mount(Button, { target, props: { [kind]: content, children: content } });
	await vi.waitFor(() => expect(popover.props).toBeDefined());

	// happy-dom lays everything out at 0,0: the left half of the window
	popover.props!.opened = true;
	flushSync();
	expect(popover.props!.placement).toBe('bottom-start');
	popover.props!.opened = false;
	flushSync();
	expect(popover.props!.placement).toBe('bottom-start');

	unmount(button);
	target.remove();
	popover.props = undefined;
});
